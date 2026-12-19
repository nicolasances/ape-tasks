import { Request } from "express";
import { TotoControllerConfig, TotoDelegate, TotoMessageBus, UserContext, ValidationError } from "totoms";
import { AgentsDataBucketAPI } from "../api/AgentsDataBucketAPI";
import { ControllerConfig } from "../Config";
import { AgentEvent, validateAgentEvent } from "../model/AgentEvent";
import { Task } from "../model/Task";
import { TaskEventsStore } from "../store/TaskEventsStore";
import { TasksStore } from "../store/TasksStore";
import { findTaskType } from "../util/TaskTypes";

const MAX_EVENTS = 200;                     // Most events in one batch.
const MAX_BODY_BYTES = 512 * 1024;          // Largest request body, serialized.
const MAX_EVENT_BYTES = 32 * 1024;          // Largest event, serialized.
const ALLOWED_BODY_FIELDS = ["events"];

/**
 * POST /tasks/{taskId}/events: an agent appends a batch of events to the task stream.
 *
 * See docs/features/F03-agent-reasoning-stream.md.
 */
export class PostTaskEvents extends TotoDelegate<PostTaskEventsRequest, PostTaskEventsResponse> {

    private tasksStore?: TasksStore;                // Store of the task records, read only to check the task exists. Created on first use unless one is injected.
    private taskEventsStore?: TaskEventsStore;      // Store of the task streams. Created on first use unless one is injected.
    private bucketAPI?: AgentsDataBucketAPI;        // Client for the agents-data bucket, where the events are archived. Created on first use unless one is injected.

    /**
     * The constructor signature is dictated by totoms, which instantiates delegates with (messageBus, config).
     *
     * @param {TotoMessageBus} messageBus - the totoms message bus (unused)
     * @param {TotoControllerConfig} config - the service configuration
     * @param {PostTaskEventsDependencies} dependencies - optional collaborators, for tests. Default to real ones.
     */
    constructor(messageBus: TotoMessageBus, config: TotoControllerConfig, dependencies?: PostTaskEventsDependencies) {

        super(messageBus, config);

        this.tasksStore = dependencies?.tasksStore;
        this.taskEventsStore = dependencies?.taskEventsStore;
        this.bucketAPI = dependencies?.bucketAPI;
    }

    /**
     * Appends the batch to the task stream.
     *
     * Steps:
     * - checks the task exists (404 if not). Its status is not looked at.
     * - appends the batch atomically, dropping events already accepted for their run. A store failure propagates (500): the agent may retry.
     * - if the batch contains a run.ended event, archives the whole task stream to GCS once the append has succeeded. A failing archive is logged and does not fail the request.
     *
     * @param {PostTaskEventsRequest} req - the validated request
     * @param {UserContext} userContext - the caller
     *
     * @returns {PostTaskEventsResponse} how many events were appended and dropped, and the id of the last appended entry
     */
    async do(req: PostTaskEventsRequest, userContext?: UserContext): Promise<PostTaskEventsResponse> {

        const task = await (await this.getTasksStore()).findTaskById(req.taskId);

        if (!task) throw new ValidationError(404, `Task ${req.taskId} not found`);

        const result = await (await this.getTaskEventsStore()).appendEvents({ taskId: req.taskId, events: req.events });

        if (req.events.some(event => event.kind === "run.ended")) await this.archiveEvents(task);

        return { appended: result.appended, duplicates: result.duplicates, lastEntryId: result.lastEntryId };
    }

    /**
     * Writes the whole stream of the task to its events.json, replacing the previous archive.
     *
     * Best-effort: a failure is logged and swallowed, as the stream stays in Valkey and the next run.ended archives it again.
     *
     * @param {Task} task - the task whose stream is archived
     */
    private async archiveEvents(task: Task): Promise<void> {

        try {

            const events = await (await this.getTaskEventsStore()).findAllEvents(task.taskId);

            await this.getBucketAPI().writeEventsFile({ bucketPrefix: findTaskType(task.taskType)!.bucketPrefix, taskId: task.taskId, events });

        } catch (error) {

            console.error(`Archiving the events of task ${task.taskId} failed: ${(error as Error).message}`);
        }
    }

    /**
     * Returns the agents-data bucket client, creating it from GCP_PID on first use.
     *
     * @returns {AgentsDataBucketAPI} the bucket client
     */
    private getBucketAPI(): AgentsDataBucketAPI {

        if (!this.bucketAPI) this.bucketAPI = new AgentsDataBucketAPI({ projectId: process.env.GCP_PID ?? "" });

        return this.bucketAPI;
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

    /**
     * Validates the batch without touching storage.
     *
     * Rules:
     * - body is { events }: an array of 1 to 200 events. Other top-level fields are rejected.
     * - the body is at most 512 KB and each event at most 32 KB, serialized.
     * - each event has the shape of its kind (see AgentEvent).
     * - within the batch, events of the same run have strictly increasing seq. Gaps are allowed.
     * - all problems are reported together in one ValidationError (400). Nothing is appended.
     *
     * @param {Request} req - the HTTP request
     *
     * @returns {PostTaskEventsRequest} the taskId and the validated events
     */
    parseRequest(req: Request): PostTaskEventsRequest {

        const body = req.body ?? {};
        const events = body.events;

        const problems: string[] = [];

        if (!Array.isArray(events)) problems.push("events is required and must be an array");
        else if (events.length < 1 || events.length > MAX_EVENTS) problems.push(`events must contain between 1 and ${MAX_EVENTS} events`);

        for (const field of Object.keys(body)) {
            if (!ALLOWED_BODY_FIELDS.includes(field)) problems.push(`Unknown field: ${field}`);
        }

        if (byteSize(body) > MAX_BODY_BYTES) problems.push(`request body is larger than ${MAX_BODY_BYTES / 1024} KB`);

        if (Array.isArray(events)) problems.push(...this.validateEvents(events));

        if (problems.length > 0) throw new ValidationError(400, `Invalid request: ${problems.join("; ")}`);

        return { taskId: req.params.taskId, events: events as AgentEvent[] };
    }

    /**
     * Validates each event (shape and size) and the order of seq within each run of the batch.
     *
     * @param {any[]} events - the events of the batch
     *
     * @returns {string[]} the list of problems
     */
    private validateEvents(events: any[]): string[] {

        const problems: string[] = [];
        const lastSeqByRun: { [runId: string]: number } = {};

        events.forEach((event, index) => {

            const path = `events[${index}]`;
            const eventProblems = validateAgentEvent(event, path);

            problems.push(...eventProblems);

            if (byteSize(event) > MAX_EVENT_BYTES) problems.push(`${path} is larger than ${MAX_EVENT_BYTES / 1024} KB`);

            if (eventProblems.length > 0) return;

            const previousSeq = lastSeqByRun[event.runId];

            if (previousSeq !== undefined && event.seq <= previousSeq) problems.push(`${path}.seq must be greater than ${previousSeq} (previous seq of run ${event.runId} in this batch)`);

            lastSeqByRun[event.runId] = event.seq;
        });

        return problems;
    }
}

/**
 * @param {any} value - a JSON value
 *
 * @returns {number} the size of the value serialized as JSON, in bytes
 */
function byteSize(value: any): number {

    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

interface PostTaskEventsDependencies {
    tasksStore?: TasksStore;                // Store of the task records. Defaults to one on the service database.
    taskEventsStore?: TaskEventsStore;      // Store of the task streams. Defaults to one on the service's Valkey client.
    bucketAPI?: AgentsDataBucketAPI;        // Client for the agents-data bucket. Defaults to one built from the GCP_PID environment variable.
}

interface PostTaskEventsRequest {
    taskId: string;                         // The task the events are for, from the path.
    events: AgentEvent[];                   // The validated events, in the order they must be appended.
}

interface PostTaskEventsResponse {
    appended: number;                       // Number of events appended.
    duplicates: number;                     // Number of events dropped as already accepted (a retried batch).
    lastEntryId: string | null;             // Entry id of the last appended event, null if none was appended.
}
