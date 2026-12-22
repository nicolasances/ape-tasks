import { WithId } from "mongodb";

/**
 * The statuses a task goes through. REQUESTED is set by the service only, the others are reported by agents.
 */
export type TaskStatus = "REQUESTED" | "STARTED" | "ERRORED" | "COMPLETED";

/**
 * One status update reported by an agent and accepted by the service.
 */
export interface TaskUpdate {
    status: TaskStatus;         // The status the task moved to.
    payload: any;               // The payload as received, after validation.
    receivedAt: Date;           // Server time at which the update was accepted. Stored next to the agent's own timestamp to make clock skew visible.
}

export interface TaskInput {
    taskId: string;             // The minted id of the task (YYYY.MM.DD-hash).
    taskType: string;           // The task type of the request, e.g. "coding".
    agentType: string;          // The agent that handles the task, e.g. "agent-coder". From the task-type registry, never from the caller.
    taskFile: string;           // The gs:// URI of the Task File.
    status: TaskStatus;         // The current status.
    createdAt: Date;            // Server time at which the task was created.
    updates: TaskUpdate[];      // The history of accepted updates, in order of acceptance.
    repoURL?: string;           // The repository the task is about, if known.
    issueURL?: string;          // The GitHub issue the task is about, if known.
    issueNumber?: number;       // The number of the issue, parsed from issueURL. Absent if issueURL isn't a GitHub issue URL.
    issueTitle?: string;        // The title of the issue when the task was created (a snapshot). Absent if the lookup failed.
    startedAt?: Date;           // Server time of the latest STARTED update, i.e. the start of the latest run.
    endedAt?: Date;             // Server time of the COMPLETED or ERRORED update that ended the latest run. Absent while the run is going.
}

/**
 * How an accepted update changes startedAt and endedAt on the record.
 */
export interface RunTimesChange {
    set: { startedAt?: Date; endedAt?: Date };      // The fields to set.
    unset: ("startedAt" | "endedAt")[];             // The fields to remove.
}

/**
 * Decides how an accepted update changes the times of the latest run.
 *
 * Rules:
 * - STARTED starts a new run: startedAt is set and endedAt is removed.
 * - COMPLETED and ERRORED end the run: endedAt is set, startedAt is unchanged.
 * - the time is the server time of the update (receivedAt), not the agent's timestamp.
 *
 * @param {TaskUpdate} update - the accepted update
 *
 * @returns {RunTimesChange} the fields to set and to remove
 */
export function runTimesChange(update: TaskUpdate): RunTimesChange {

    if (update.status === "STARTED") return { set: { startedAt: update.receivedAt }, unset: ["endedAt"] };
    if (update.status === "COMPLETED" || update.status === "ERRORED") return { set: { endedAt: update.receivedAt }, unset: [] };

    return { set: {}, unset: [] };
}

/**
 * The record of a task, stored in the `tasks` collection.
 */
export class Task {

    taskId: string;
    taskType: string;
    agentType: string;
    taskFile: string;
    status: TaskStatus;
    createdAt: Date;
    updates: TaskUpdate[];
    repoURL?: string;
    issueURL?: string;
    issueNumber?: number;
    issueTitle?: string;
    startedAt?: Date;
    endedAt?: Date;

    constructor({ taskId, taskType, agentType, taskFile, status, createdAt, updates, repoURL, issueURL, issueNumber, issueTitle, startedAt, endedAt }: TaskInput) {

        this.taskId = taskId;
        this.taskType = taskType;
        this.agentType = agentType;
        this.taskFile = taskFile;
        this.status = status;
        this.createdAt = createdAt;
        this.updates = updates;

        if (repoURL !== undefined) this.repoURL = repoURL;
        if (issueURL !== undefined) this.issueURL = issueURL;
        if (issueNumber !== undefined) this.issueNumber = issueNumber;
        if (issueTitle !== undefined) this.issueTitle = issueTitle;
        if (startedAt !== undefined) this.startedAt = startedAt;
        if (endedAt !== undefined) this.endedAt = endedAt;
    }

    /**
     * Builds a Task from a MongoDB document.
     *
     * @param {WithId<any>} data - the raw document
     *
     * @returns {Task} the task
     */
    static fromBSON(data: WithId<any>): Task {

        return new Task({
            taskId: data.taskId,
            taskType: data.taskType,
            agentType: data.agentType,
            taskFile: data.taskFile,
            status: data.status,
            createdAt: data.createdAt,
            updates: (data.updates ?? []).map((u: any): TaskUpdate => ({ status: u.status, payload: u.payload, receivedAt: u.receivedAt })),
            repoURL: data.repoURL ?? undefined,
            issueURL: data.issueURL ?? undefined,
            issueNumber: data.issueNumber ?? undefined,
            issueTitle: data.issueTitle ?? undefined,
            startedAt: data.startedAt ?? undefined,
            endedAt: data.endedAt ?? undefined,
        });
    }

    /**
     * Converts the task to a plain object for MongoDB.
     *
     * @returns {any} the document to store
     */
    toBSON(): any {

        return {
            taskId: this.taskId,
            taskType: this.taskType,
            agentType: this.agentType,
            taskFile: this.taskFile,
            status: this.status,
            createdAt: this.createdAt,
            updates: this.updates.map(u => ({ status: u.status, payload: u.payload, receivedAt: u.receivedAt })),
            ...(this.repoURL !== undefined && { repoURL: this.repoURL }),
            ...(this.issueURL !== undefined && { issueURL: this.issueURL }),
            ...(this.issueNumber !== undefined && { issueNumber: this.issueNumber }),
            ...(this.issueTitle !== undefined && { issueTitle: this.issueTitle }),
            ...(this.startedAt !== undefined && { startedAt: this.startedAt }),
            ...(this.endedAt !== undefined && { endedAt: this.endedAt }),
        };
    }
}
