import Redis from "ioredis";
import { AgentEvent, ArchivedEvent } from "../model/AgentEvent";

const TTL_SECONDS = 7 * 24 * 60 * 60;       // Sliding TTL of a task's keys: reset on every append (F03 §4.1).
const READ_BLOCK_MS = 15000;                // How long a read waits for new entries before giving up, which is the heartbeat interval of the SSE stream.
const READ_COUNT = 100;                     // Most entries returned by one read.

/**
 * Appends a batch of events to a task stream, dropping events already accepted for their run.
 *
 * KEYS[1] = the task stream, KEYS[2] = the hash of the last accepted seq by runId.
 * ARGV[1] = TTL in seconds, then one triplet (runId, seq, event JSON) per event, in order.
 * Returns { appended, duplicates, lastEntryId }, lastEntryId being "" when nothing was appended.
 *
 * Running the whole batch as one script makes it atomic: two batches can't interleave or both pass the duplicate check.
 */
const APPEND_SCRIPT = `
local appended = 0
local duplicates = 0
local lastEntryId = ""
for i = 2, #ARGV, 3 do
    local runId = ARGV[i]
    local seq = tonumber(ARGV[i + 1])
    local lastSeq = redis.call("HGET", KEYS[2], runId)
    if lastSeq and seq <= tonumber(lastSeq) then
        duplicates = duplicates + 1
    else
        lastEntryId = redis.call("XADD", KEYS[1], "*", "e", ARGV[i + 2])
        redis.call("HSET", KEYS[2], runId, seq)
        appended = appended + 1
    end
end
redis.call("EXPIRE", KEYS[1], ARGV[1])
redis.call("EXPIRE", KEYS[2], ARGV[1])
return { appended, duplicates, lastEntryId }
`;

/**
 * All access to the task streams in Valkey (F03 §4.1):
 * - task:{taskId}:events: stream, one entry per event, single field `e` = the event JSON.
 * - task:{taskId}:runs: hash, runId → last accepted seq.
 */
export class TaskEventsStore {

    private redis: Redis;           // Client of the Valkey instance.

    constructor({ redis }: TaskEventsStoreInput) {

        this.redis = redis;
    }

    /**
     * Appends a batch of events, in order, to the task's stream, in one atomic script.
     *
     * Rules:
     * - an event whose seq is ≤ the last accepted seq of its run is a duplicate (a retried batch): it is skipped and counted.
     * - seq gaps are accepted.
     * - the TTL of both keys is reset to 7 days.
     *
     * @param {AppendEventsInput} input - the task and its events, already validated
     *
     * @returns {AppendEventsResult} how many events were appended and dropped, and the id of the last appended entry
     */
    async appendEvents(input: AppendEventsInput): Promise<AppendEventsResult> {

        const args = input.events.flatMap(event => [event.runId, String(event.seq), JSON.stringify(event)]);

        const [appended, duplicates, lastEntryId] = await this.redis.eval(APPEND_SCRIPT, 2, eventsKey(input.taskId), runsKey(input.taskId), String(TTL_SECONDS), ...args) as [number, number, string];

        return { appended, duplicates, lastEntryId: lastEntryId || null };
    }

    /**
     * Reads the whole stream of a task: XRANGE - +.
     *
     * @param {string} taskId - the task
     *
     * @returns {Promise<ArchivedEvent[]>} every event in the stream with its entry id, oldest first. Empty if the stream does not exist.
     */
    async findAllEvents(taskId: string): Promise<ArchivedEvent[]> {

        const entries = await this.redis.xrange(eventsKey(taskId), "-", "+");

        return entries.map(toArchivedEvent);
    }

    /**
     * Reads a page of a task's stream, after a cursor: XRANGE (cursor + COUNT limit.
     *
     * @param {FindEventsAfterInput} input - the task, the cursor and the page size
     *
     * @returns {Promise<ArchivedEvent[] | null>} up to limit events after the cursor, oldest first, empty if there are none. Null if the stream does not exist (never written, or expired).
     */
    async findEventsAfter(input: FindEventsAfterInput): Promise<ArchivedEvent[] | null> {

        const key = eventsKey(input.taskId);

        if (!await this.redis.exists(key)) return null;

        const entries = await this.redis.xrange(key, `(${input.afterEntryId}`, "+", "COUNT", input.limit);

        return entries.map(toArchivedEvent);
    }

    /**
     * Opens a reader that follows a task's stream.
     *
     * The reader has its own Valkey connection (a duplicate of the main client), because a blocking read holds its connection while it waits. The caller must close the reader.
     *
     * @param {OpenReaderInput} input - the task to follow
     *
     * @returns {Promise<TaskEventsReader>} the connected reader
     */
    async openReader(input: OpenReaderInput): Promise<TaskEventsReader> {

        const connection = this.redis.duplicate();

        connection.on("error", (error) => console.error(`Valkey reader error: ${error.message}`));

        await connection.connect();

        return new TaskEventsReader({ connection, streamKey: eventsKey(input.taskId) });
    }
}

/**
 * Follows one task stream on a connection of its own.
 */
export class TaskEventsReader {

    private connection: Redis;          // The dedicated connection, closed with the reader.
    private streamKey: string;          // The stream being followed.
    private closed = false;             // True once close was called.

    constructor({ connection, streamKey }: TaskEventsReaderInput) {

        this.connection = connection;
        this.streamKey = streamKey;
    }

    /**
     * Waits for entries after the given one: XREAD BLOCK 15000 COUNT 100.
     *
     * Rules:
     * - returns at once with what is already there (catch-up), up to 100 entries.
     * - returns an empty list when nothing arrived within 15 s, or when the reader was closed while waiting.
     * - a stream that does not exist yet is not an error: the read waits for it.
     *
     * @param {string} afterEntryId - the entry id to read after, "0-0" for the beginning
     *
     * @returns {Promise<StreamEntry[]>} the entries after it, in order
     */
    async readAfter(afterEntryId: string): Promise<StreamEntry[]> {

        try {

            const result = await this.connection.xread("COUNT", READ_COUNT, "BLOCK", READ_BLOCK_MS, "STREAMS", this.streamKey, afterEntryId);

            if (!result) return [];

            return result[0][1].map(([entryId, fields]) => ({ entryId, event: JSON.parse(fields[1]) }));

        } catch (error) {

            if (this.closed) return [];

            throw error;
        }
    }

    /**
     * Closes the connection, which also releases a read that is waiting. Safe to call more than once.
     */
    close(): void {

        this.closed = true;
        this.connection.disconnect();
    }
}

/**
 * @param {[string, string[]]} entry - a stream entry as returned by XRANGE: its id and its fields (a single field, e, holding the event JSON)
 *
 * @returns {ArchivedEvent} the event with the id of its entry
 */
function toArchivedEvent(entry: [string, string[]]): ArchivedEvent {

    return { entryId: entry[0], ...JSON.parse(entry[1][1]) };
}

/**
 * @param {string} taskId - the task
 *
 * @returns {string} the key of the task's stream
 */
function eventsKey(taskId: string): string {

    return `task:${taskId}:events`;
}

/**
 * @param {string} taskId - the task
 *
 * @returns {string} the key of the hash holding the last accepted seq of each run of the task
 */
function runsKey(taskId: string): string {

    return `task:${taskId}:runs`;
}

export interface TaskEventsStoreInput {
    redis: Redis;                   // Client of the Valkey instance, from ControllerConfig.getRedisClient().
}

export interface OpenReaderInput {
    taskId: string;                 // The task whose stream is followed.
}

export interface FindEventsAfterInput {
    taskId: string;                 // The task whose stream is read.
    afterEntryId: string;           // The cursor: only entries strictly after it are returned. "0-0" for the beginning.
    limit: number;                  // Most events returned.
}

export interface TaskEventsReaderInput {
    connection: Redis;              // The connection dedicated to this reader.
    streamKey: string;              // The key of the stream to follow.
}

export interface StreamEntry {
    entryId: string;                // Id of the entry in the stream, which is the SSE event id.
    event: AgentEvent;              // The event stored in the entry.
}

export interface AppendEventsInput {
    taskId: string;                 // The task whose stream the events go to.
    events: AgentEvent[];           // The events, validated, in the order they must be appended.
}

export interface AppendEventsResult {
    appended: number;               // Number of events appended.
    duplicates: number;             // Number of events dropped because their run had already accepted their seq.
    lastEntryId: string | null;     // Entry id of the last appended event, null if none was appended.
}
