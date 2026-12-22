import { Request } from "express";
import { TotoControllerConfig, TotoDelegate, TotoMessageBus, UserContext, ValidationError } from "totoms";
import { ControllerConfig } from "../Config";
import { Task, TaskStatus } from "../model/Task";
import { TasksStore } from "../store/TasksStore";
import { isIsoTimestamp } from "../util/Timestamps";

const MAX_RANGE_MS = 31 * 24 * 60 * 60 * 1000;      // Longest range a request may ask for: 31 days.

/**
 * GET /tasks?from={instant}&to={instant}: lists the tasks created in a time range, most recent first.
 *
 * See docs/features/get-tasks.md.
 */
export class GetTasks extends TotoDelegate<GetTasksRequest, GetTasksResponse> {

    private tasksStore?: TasksStore;        // Store of the task records. Created on first use unless one is injected.

    /**
     * The constructor signature is dictated by totoms, which instantiates delegates with (messageBus, config).
     *
     * @param {TotoMessageBus} messageBus - the totoms message bus (unused)
     * @param {TotoControllerConfig} config - the service configuration
     * @param {GetTasksDependencies} dependencies - optional collaborators, for tests. Default to real ones.
     */
    constructor(messageBus: TotoMessageBus, config: TotoControllerConfig, dependencies?: GetTasksDependencies) {

        super(messageBus, config);

        this.tasksStore = dependencies?.tasksStore;
    }

    /**
     * Lists the tasks with createdAt >= from and createdAt < to, most recent first.
     *
     * @param {GetTasksRequest} req - the validated request
     * @param {UserContext} userContext - the caller
     *
     * @returns {Promise<GetTasksResponse>} the tasks, empty if none was created in the range
     */
    async do(req: GetTasksRequest, userContext?: UserContext): Promise<GetTasksResponse> {

        const tasks = await (await this.getTasksStore()).findTasksCreatedBetween({ from: req.from, to: req.to });

        return { tasks: tasks.map(toTaskSummary) };
    }

    /**
     * Validates the query parameters without touching storage.
     *
     * Rules:
     * - from and to are required, ISO 8601 with a timezone.
     * - from must be before to, and the range at most 31 days.
     * - all problems are reported together in one ValidationError (400).
     *
     * @param {Request} req - the HTTP request
     *
     * @returns {GetTasksRequest} the range
     */
    parseRequest(req: Request): GetTasksRequest {

        const from = req.query.from;
        const to = req.query.to;

        const problems: string[] = [];

        if (from === undefined) problems.push("from is required");
        else if (!isIsoTimestamp(from)) problems.push("from must be an ISO 8601 string with a timezone");

        if (to === undefined) problems.push("to is required");
        else if (!isIsoTimestamp(to)) problems.push("to must be an ISO 8601 string with a timezone");

        if (isIsoTimestamp(from) && isIsoTimestamp(to)) {

            const rangeMs = Date.parse(to as string) - Date.parse(from as string);

            if (rangeMs <= 0) problems.push("from must be before to");
            else if (rangeMs > MAX_RANGE_MS) problems.push("The range between from and to must be at most 31 days");
        }

        if (problems.length > 0) throw new ValidationError(400, `Invalid request: ${problems.join("; ")}`);

        return { from: new Date(from as string), to: new Date(to as string) };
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
}

/**
 * Builds what the dashboard needs from a task record. Fields without a value are left out. updates and taskFile are not part of it.
 *
 * @param {Task} task - the task record
 *
 * @returns {TaskSummary} the summary of the task
 */
function toTaskSummary(task: Task): TaskSummary {

    return {
        taskId: task.taskId,
        taskType: task.taskType,
        agentType: task.agentType,
        status: task.status,
        ...(task.repoURL !== undefined && { repoURL: task.repoURL }),
        ...(task.issueURL !== undefined && { issueURL: task.issueURL }),
        ...(task.issueNumber !== undefined && { issueNumber: task.issueNumber }),
        ...(task.issueTitle !== undefined && { issueTitle: task.issueTitle }),
        createdAt: task.createdAt.toISOString(),
        ...(task.startedAt !== undefined && { startedAt: task.startedAt.toISOString() }),
        ...(task.endedAt !== undefined && { endedAt: task.endedAt.toISOString() }),
    };
}

interface GetTasksDependencies {
    tasksStore?: TasksStore;        // Store of the task records. Defaults to one on the service database.
}

interface GetTasksRequest {
    from: Date;                     // Start of the range, inclusive.
    to: Date;                       // End of the range, exclusive.
}

interface GetTasksResponse {
    tasks: TaskSummary[];           // The tasks created in the range, most recent first.
}

interface TaskSummary {
    taskId: string;                 // The id of the task.
    taskType: string;               // The task type, e.g. "coding".
    agentType: string;              // The agent that handles the task.
    status: TaskStatus;             // The current status.
    repoURL?: string;               // The repository the task is about. Absent on records created before it was stored.
    issueURL?: string;              // The issue the task is about. Absent on older records.
    issueNumber?: number;           // The number of the issue. Absent if issueURL isn't a GitHub issue URL, and on older records.
    issueTitle?: string;            // The title of the issue when the task was created. Absent if it could not be read, and on older records.
    createdAt: string;              // When the task was created, ISO 8601 UTC.
    startedAt?: string;             // When the latest run started. Absent if no run started.
    endedAt?: string;               // When the latest run ended. Absent while it is running.
}
