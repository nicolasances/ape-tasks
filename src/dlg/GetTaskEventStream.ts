import { Request } from "express";
import { Readable } from "stream";
import { TotoControllerConfig, TotoDelegate, TotoMessageBus, UserContext, ValidationError } from "totoms";
import { ControllerConfig } from "../Config";
import { StreamEntry, TaskEventsReader, TaskEventsStore } from "../store/TaskEventsStore";
import { TasksStore } from "../store/TasksStore";

const FROM_THE_BEGINNING = "0-0";           // Entry id to read after in order to get every entry.
const ENTRY_ID_FORMAT = /^\d+-\d+$/;        // Format of a stream entry id.
const HEARTBEAT = ": ping\n\n";             // SSE comment sent when the stream is idle. Clients ignore it, proxies see traffic.

/**
 * GET /tasks/{taskId}/stream: follows a task's events live over SSE.
 *
 * Catches up from Last-Event-ID (or the beginning), then tails the stream. Registered as a stream endpoint with sseEndpoint: true.
 * See docs/features/F03-agent-reasoning-stream.md §4.3.
 */
export class GetTaskEventStream extends TotoDelegate<GetTaskEventStreamRequest, Readable> {

    private tasksStore?: TasksStore;                // Store of the task records, read only to check the task exists. Created on first use unless one is injected.
    private taskEventsStore?: TaskEventsStore;      // Store of the task streams. Created on first use unless one is injected.

    /**
     * The constructor signature is dictated by totoms, which instantiates delegates with (messageBus, config).
     *
     * @param {TotoMessageBus} messageBus - the totoms message bus (unused)
     * @param {TotoControllerConfig} config - the service configuration
     * @param {GetTaskEventStreamDependencies} dependencies - optional collaborators, for tests. Default to real ones.
     */
    constructor(messageBus: TotoMessageBus, config: TotoControllerConfig, dependencies?: GetTaskEventStreamDependencies) {

        super(messageBus, config);

        this.tasksStore = dependencies?.tasksStore;
        this.taskEventsStore = dependencies?.taskEventsStore;
    }

    /**
     * Starts following the task's stream.
     *
     * Steps:
     * - checks the Last-Event-ID (400 if malformed) and that the task exists (404 if not), before anything is streamed.
     * - opens a reader with its own Valkey connection.
     * - returns a stream that the loop in follow() feeds, until the client disconnects.
     *
     * @param {GetTaskEventStreamRequest} req - the parsed request
     * @param {UserContext} userContext - the caller
     *
     * @returns {Promise<Readable>} the SSE text, which ends when the client has disconnected
     */
    async do(req: GetTaskEventStreamRequest, userContext?: UserContext): Promise<Readable> {

        if (req.lastEventId !== undefined && !ENTRY_ID_FORMAT.test(req.lastEventId)) throw new ValidationError(400, `Invalid Last-Event-ID: ${req.lastEventId}`);

        const task = await (await this.getTasksStore()).findTaskById(req.taskId);

        if (!task) throw new ValidationError(404, `Task ${req.taskId} not found`);

        const reader = await (await this.getTaskEventsStore()).openReader({ taskId: req.taskId });

        const output = new Readable({ read() { } });

        this.follow({ reader, output, afterEntryId: req.lastEventId ?? FROM_THE_BEGINNING, clientDisconnected: req.clientDisconnected });

        return output;
    }

    /**
     * Reads and sends until the client disconnects.
     *
     * Rules:
     * - each entry is sent as an SSE frame, then the next read starts after it.
     * - an empty read (timeout) sends a heartbeat.
     * - on disconnect the reader is closed at once, which releases a read that is waiting. If reading fails it is closed when the loop ends. Either way the output is then ended. A failed read is logged: the client reconnects with its Last-Event-ID.
     *
     * @param {FollowInput} input - what to read from and write to
     */
    private async follow(input: FollowInput): Promise<void> {

        const { reader, output } = input;

        let disconnected = false;
        let afterEntryId = input.afterEntryId;

        input.clientDisconnected.then(() => {
            disconnected = true;
            reader.close();
        });

        try {

            while (!disconnected) {

                const entries = await reader.readAfter(afterEntryId);

                if (disconnected) break;

                if (entries.length === 0) output.push(HEARTBEAT);

                for (const entry of entries) {

                    output.push(toFrame(entry));

                    afterEntryId = entry.entryId;
                }
            }

        } catch (error) {

            console.error(`Event stream read failed, ending the stream: ${(error as Error).message}`);

        } finally {

            if (!disconnected) reader.close();

            output.push(null);
        }
    }

    /**
     * Reads what the stream needs from the HTTP request, without touching storage.
     *
     * The client disconnecting is watched on the response: on the request, 'close' also fires as soon as the request itself has been read.
     *
     * @param {Request} req - the HTTP request
     *
     * @returns {GetTaskEventStreamRequest} the task, the Last-Event-ID if any, and a promise that resolves when the client disconnects
     */
    parseRequest(req: Request): GetTaskEventStreamRequest {

        const clientDisconnected = new Promise<void>(resolve => { req.res?.on("close", () => resolve()); });

        return { taskId: req.params.taskId, lastEventId: req.headers["last-event-id"] as string | undefined, clientDisconnected };
    }

    /**
     * Returns the tasks store, creating it from the service config on first use.
     *
     * @returns {Promise<TasksStore>} the tasks store
     */
    private async getTasksStore(): Promise<TasksStore> {

        if (!this.tasksStore) {

            const config = this.config as ControllerConfig;
            const db = await config.getMongoDb(config.getDBName());

            this.tasksStore = new TasksStore(db, config);
        }

        return this.tasksStore;
    }

    /**
     * Returns the task events store, creating it from the service config on first use.
     *
     * @returns {Promise<TaskEventsStore>} the task events store
     */
    private async getTaskEventsStore(): Promise<TaskEventsStore> {

        if (!this.taskEventsStore) {

            const redis = await (this.config as ControllerConfig).getRedisClient();

            this.taskEventsStore = new TaskEventsStore({ redis });
        }

        return this.taskEventsStore;
    }
}

/**
 * @param {StreamEntry} entry - a stream entry
 *
 * @returns {string} the entry as an SSE frame: id = entry id, event = agent-event, data = the event JSON (F03 §5.2)
 */
function toFrame(entry: StreamEntry): string {

    return `id: ${entry.entryId}\nevent: agent-event\ndata: ${JSON.stringify(entry.event)}\n\n`;
}

interface GetTaskEventStreamDependencies {
    tasksStore?: TasksStore;                // Store of the task records. Defaults to one on the service database.
    taskEventsStore?: TaskEventsStore;      // Store of the task streams. Defaults to one on the service's Valkey client.
}

interface GetTaskEventStreamRequest {
    taskId: string;                         // The task to follow, from the path.
    lastEventId?: string;                   // Entry id of the last event the client received, from the Last-Event-ID header. Absent: start from the beginning.
    clientDisconnected: Promise<void>;      // Resolves when the client goes away.
}

interface FollowInput {
    reader: TaskEventsReader;               // Where the entries come from. Closed by follow().
    output: Readable;                       // Where the SSE text goes. Ended by follow().
    afterEntryId: string;                   // The entry id to start reading after.
    clientDisconnected: Promise<void>;      // Resolves when the client goes away.
}
