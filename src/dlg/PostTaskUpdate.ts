import { Request } from "express";
import { TotoControllerConfig, TotoDelegate, TotoMessageBus, UserContext, ValidationError } from "totoms";
import { ControllerConfig } from "../Config";
import { TaskStatus } from "../model/Task";
import { TasksStore } from "../store/TasksStore";
import { canTransition } from "../util/TaskTransitions";
import { isNonBlankString, validateCompletionInfo } from "../util/TaskTypes";

const REPORTABLE_STATUSES = ["STARTED", "ERRORED", "COMPLETED"];
const ALLOWED_ENVELOPE_FIELDS = ["status", "payload"];
const ISO_8601_WITH_TIMEZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Payload fields allowed for each status. `timestamp` is always required, the others are required too, see validatePayload.
 */
const PAYLOAD_FIELDS: { [status: string]: string[] } = {
    STARTED: ["timestamp"],
    ERRORED: ["timestamp", "errorCode", "errorMessage"],
    COMPLETED: ["timestamp", "info"],
};

/**
 * POST /tasks/{taskId}/updates: an agent reports a status change for a task.
 *
 * See docs/features/F02-task-status-updates.md.
 */
export class PostTaskUpdate extends TotoDelegate<PostTaskUpdateRequest, PostTaskUpdateResponse> {

    private tasksStore?: TasksStore;        // Store of the task records. Created on first use unless one is injected.

    /**
     * The constructor signature is dictated by totoms, which instantiates delegates with (messageBus, config).
     *
     * @param {TotoMessageBus} messageBus - the totoms message bus (unused)
     * @param {TotoControllerConfig} config - the service configuration
     * @param {PostTaskUpdateDependencies} dependencies - optional collaborators, for tests. Default to real ones.
     */
    constructor(messageBus: TotoMessageBus, config: TotoControllerConfig, dependencies?: PostTaskUpdateDependencies) {

        super(messageBus, config);

        this.tasksStore = dependencies?.tasksStore;
    }

    /**
     * Applies the update to the task record.
     *
     * Steps:
     * - loads the record (404 if unknown)
     * - validates `info` of a COMPLETED update against the record's agentType (400)
     * - checks the transition from the current status (409)
     * - stores the update with a write conditional on the status the check was made against (409 if it lost a race)
     *
     * @param {PostTaskUpdateRequest} req - the validated request
     * @param {UserContext} userContext - the caller
     *
     * @returns {PostTaskUpdateResponse} the taskId and its new status
     */
    async do(req: PostTaskUpdateRequest, userContext?: UserContext): Promise<PostTaskUpdateResponse> {

        const store = await this.getTasksStore();

        const task = await store.findTaskById(req.taskId);

        if (!task) throw new ValidationError(404, `Task ${req.taskId} not found`);

        if (req.status === "COMPLETED") {

            const problems = validateCompletionInfo(task.agentType, req.payload.info);

            if (problems.length > 0) throw new ValidationError(400, `Invalid request: ${problems.join("; ")}`);
        }

        if (!canTransition(task.status, req.status)) throw new ValidationError(409, `Task ${req.taskId} is ${task.status}, cannot move to ${req.status}`);

        const applied = await store.appendUpdate({ taskId: req.taskId, expectedStatus: task.status, update: { status: req.status, payload: req.payload, receivedAt: new Date() } });

        if (!applied) throw new ValidationError(409, `Task ${req.taskId} was updated concurrently, cannot move to ${req.status}`);

        return { taskId: req.taskId, status: req.status };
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
     * Validates the envelope and the payload of the status, without looking at the record.
     *
     * Rules:
     * - status must be STARTED, ERRORED or COMPLETED. payload is required and must be an object. Other top-level fields are rejected.
     * - payload fields depend on the status, see the feature doc. Unknown payload fields are rejected.
     * - all problems are reported together in one ValidationError (400).
     *
     * @param {Request} req - the HTTP request
     *
     * @returns {PostTaskUpdateRequest} the validated update
     */
    parseRequest(req: Request): PostTaskUpdateRequest {

        const body = req.body ?? {};
        const status = body.status;
        const payload = body.payload;

        const problems: string[] = [];

        if (status === undefined) problems.push("status is required");
        else if (typeof status !== "string") problems.push("status must be a string");
        else if (!REPORTABLE_STATUSES.includes(status)) problems.push(`Unsupported status "${status}". Supported: ${REPORTABLE_STATUSES.join(", ")}`);

        const isPayloadObject = typeof payload === "object" && payload !== null && !Array.isArray(payload);

        if (!isPayloadObject) problems.push("payload is required and must be an object");

        for (const field of Object.keys(body)) {
            if (!ALLOWED_ENVELOPE_FIELDS.includes(field)) problems.push(`Unknown field: ${field}`);
        }

        if (typeof status === "string" && REPORTABLE_STATUSES.includes(status) && isPayloadObject) problems.push(...this.validatePayload(status, payload));

        if (problems.length > 0) throw new ValidationError(400, `Invalid request: ${problems.join("; ")}`);

        return { taskId: req.params.taskId, status: status as TaskStatus, payload };
    }

    /**
     * Validates the payload of a status. `info` is only checked to be an object here: its content depends on the task's agentType, so it is validated in do().
     *
     * @param {string} status - a reportable status
     * @param {any} payload - the payload object
     *
     * @returns {string[]} the list of problems
     */
    private validatePayload(status: string, payload: any): string[] {

        const problems: string[] = [];

        for (const field of PAYLOAD_FIELDS[status]) {

            if (!(field in payload)) problems.push(`payload.${field} is required`);
            else if (field === "timestamp" && !isIsoTimestamp(payload.timestamp)) problems.push("payload.timestamp must be an ISO 8601 string with a timezone");
            else if (field === "info" && !(typeof payload.info === "object" && payload.info !== null && !Array.isArray(payload.info))) problems.push("payload.info is required and must be an object");
            else if (field !== "timestamp" && field !== "info" && !isNonBlankString(payload[field])) problems.push(`payload.${field} must be a non-blank string`);
        }

        for (const field of Object.keys(payload)) {
            if (!PAYLOAD_FIELDS[status].includes(field)) problems.push(`Unknown field: payload.${field}`);
        }

        return problems;
    }
}

/**
 * Checks that a value is an ISO 8601 date-time string with a timezone, and a real date.
 *
 * @param {any} value - the value to check
 *
 * @returns {boolean} true if valid
 */
function isIsoTimestamp(value: any): boolean {

    return typeof value === "string" && ISO_8601_WITH_TIMEZONE.test(value) && !isNaN(Date.parse(value));
}

interface PostTaskUpdateDependencies {
    tasksStore?: TasksStore;            // Store of the task records. Defaults to one on the service database.
}

interface PostTaskUpdateRequest {
    taskId: string;                     // The task the update is for, from the path.
    status: TaskStatus;                 // The status the agent reports.
    payload: any;                       // The status-specific payload, validated (info is validated against the task's agentType in do()).
}

interface PostTaskUpdateResponse {
    taskId: string;                     // The task that was updated.
    status: TaskStatus;                 // Its new status.
}
