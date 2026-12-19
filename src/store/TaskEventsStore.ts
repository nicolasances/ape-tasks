import Redis from "ioredis";
import { AgentEvent } from "../model/AgentEvent";

const TTL_SECONDS = 7 * 24 * 60 * 60;       // Sliding TTL of a task's keys: reset on every append (F03 §4.1).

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

export interface AppendEventsInput {
    taskId: string;                 // The task whose stream the events go to.
    events: AgentEvent[];           // The events, validated, in the order they must be appended.
}

export interface AppendEventsResult {
    appended: number;               // Number of events appended.
    duplicates: number;             // Number of events dropped because their run had already accepted their seq.
    lastEntryId: string | null;     // Entry id of the last appended event, null if none was appended.
}
