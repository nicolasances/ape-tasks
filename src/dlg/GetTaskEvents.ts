import { Request } from "express";
import { TotoControllerConfig, TotoDelegate, TotoMessageBus, UserContext, ValidationError } from "totoms";
import { AgentsDataBucketAPI } from "../api/AgentsDataBucketAPI";
import { ControllerConfig } from "../Config";
import { ArchivedEvent } from "../model/AgentEvent";
import { TaskEventsStore } from "../store/TaskEventsStore";
import { TasksStore } from "../store/TasksStore";
import { ENTRY_ID_FORMAT, isEntryIdAfter } from "../util/EntryId";
import { findTaskType } from "../util/TaskTypes";

const FROM_THE_BEGINNING = "0-0";           // Cursor that is before every entry.
const DEFAULT_LIMIT = 500;                  // Page size when the request has no limit.
const MAX_LIMIT = 1000;                     // Largest page size.

/**
 * GET /tasks/{taskId}/events?after={entryId}&limit={n}: reads a task's events after a cursor, oldest first.
 *
 * Reads the Valkey stream while it exists and the GCS archive (events.json) afterwards, with the same entry ids as cursors.
 * See docs/features/F03-agent-reasoning-stream.md §4.5.
 */
export class GetTaskEvents extends TotoDelegate<GetTaskEventsRequest, GetTaskEventsResponse> {

    private tasksStore?: TasksStore;                // Store of the task records. Created on first use unless one is injected.
    private taskEventsStore?: TaskEventsStore;      // Store of the task streams. Created on first use unless one is injected.
    private bucketAPI?: AgentsDataBucketAPI;        // Client for the agents-data bucket, where the events are archived. Created on first use unless one is injected.

    /**
     * The constructor signature is dictated by totoms, which instantiates delegates with (messageBus, config).
     *
     * @param {TotoMessageBus} messageBus - the totoms message bus (unused)
     * @param {TotoControllerConfig} config - the service configuration
     * @param {GetTaskEventsDependencies} dependencies - optional collaborators, for tests. Default to real ones.
     */
    constructor(messageBus: TotoMessageBus, config: TotoControllerConfig, dependencies?: GetTaskEventsDependencies) {

        super(messageBus, config);

        this.tasksStore = dependencies?.tasksStore;
        this.taskEventsStore = dependencies?.taskEventsStore;
        this.bucketAPI = dependencies?.bucketAPI;
    }

    /**
     * Reads a page of the task's events.
     *
     * Steps:
     * - checks the task exists (404 if not).
     * - if the stream exists in Valkey, reads it: source live.
     * - else, if events.json exists, reads it: source archive.
     * - else answers no events (the task never sent any, or its stream expired unarchived). Reported as source archive, the last place looked at.
     * - next is the id of the last returned event, null if there is none.
     *
     * @param {GetTaskEventsRequest} req - the validated request
     * @param {UserContext} userContext - the caller
     *
     * @returns {Promise<GetTaskEventsResponse>} the page of events, where they were read from and the cursor to continue with
     */
    async do(req: GetTaskEventsRequest, userContext?: UserContext): Promise<GetTaskEventsResponse> {

        const task = await (await this.getTasksStore()).findTaskById(req.taskId);

        if (!task) throw new ValidationError(404, `Task ${req.taskId} not found`);

        const liveEvents = await (await this.getTaskEventsStore()).findEventsAfter({ taskId: req.taskId, afterEntryId: req.afterEntryId, limit: req.limit });

        if (liveEvents) return toResponse("live", liveEvents);

        const archivedEvents = await this.getBucketAPI().readEventsFile({ bucketPrefix: findTaskType(task.taskType)!.bucketPrefix, taskId: req.taskId });
        const eventsAfterCursor = (archivedEvents ?? []).filter(event => isEntryIdAfter(event.entryId, req.afterEntryId)).slice(0, req.limit);

        return toResponse("archive", eventsAfterCursor);
    }

    /**
     * Validates the query parameters without touching storage.
     *
     * Rules:
     * - after is optional, an entry id ({ms}-{seq}). Absent: from the beginning.
     * - limit is optional, an integer from 1 to 1000. Absent: 500.
     * - anything else is a 400.
     *
     * @param {Request} req - the HTTP request
     *
     * @returns {GetTaskEventsRequest} the task, the cursor and the page size
     */
    parseRequest(req: Request): GetTaskEventsRequest {

        const after = req.query.after;
        const limit = req.query.limit;

        if (after !== undefined && !(typeof after === "string" && ENTRY_ID_FORMAT.test(after))) throw new ValidationError(400, `Invalid after: it must be an entry id like 1733566502120-0`);
        if (limit !== undefined && !(typeof limit === "string" && /^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= MAX_LIMIT)) throw new ValidationError(400, `Invalid limit: it must be an integer from 1 to ${MAX_LIMIT}`);

        return { taskId: req.params.taskId, afterEntryId: after as string ?? FROM_THE_BEGINNING, limit: limit === undefined ? DEFAULT_LIMIT : Number(limit) };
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
     * Returns the agents-data bucket client, creating it from GCP_PID on first use.
     *
     * @returns {AgentsDataBucketAPI} the bucket client
     */
    private getBucketAPI(): AgentsDataBucketAPI {

        if (!this.bucketAPI) this.bucketAPI = new AgentsDataBucketAPI({ projectId: process.env.GCP_PID ?? "" });

        return this.bucketAPI;
    }
}

/**
 * @param {EventsSource} source - where the events were read from
 * @param {ArchivedEvent[]} events - the page of events
 *
 * @returns {GetTaskEventsResponse} the response, with next set to the last event's entry id
 */
function toResponse(source: EventsSource, events: ArchivedEvent[]): GetTaskEventsResponse {

    return { source, events, next: events.length > 0 ? events[events.length - 1].entryId : null };
}

type EventsSource = "live" | "archive";

interface GetTaskEventsDependencies {
    tasksStore?: TasksStore;                // Store of the task records. Defaults to one on the service database.
    taskEventsStore?: TaskEventsStore;      // Store of the task streams. Defaults to one on the service's Valkey client.
    bucketAPI?: AgentsDataBucketAPI;        // Client for the agents-data bucket. Defaults to one built from the GCP_PID environment variable.
}

interface GetTaskEventsRequest {
    taskId: string;                         // The task whose events are read, from the path.
    afterEntryId: string;                   // The cursor: only events after this entry id are returned. "0-0" when the request has no after.
    limit: number;                          // Most events returned.
}

interface GetTaskEventsResponse {
    source: EventsSource;                   // "live" when read from Valkey, "archive" when read from events.json in GCS.
    events: ArchivedEvent[];                // The events after the cursor, oldest first, each with its entryId.
    next: string | null;                    // Entry id of the last returned event, null if there is none.
}
