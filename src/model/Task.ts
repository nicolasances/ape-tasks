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

    constructor({ taskId, taskType, agentType, taskFile, status, createdAt, updates }: TaskInput) {

        this.taskId = taskId;
        this.taskType = taskType;
        this.agentType = agentType;
        this.taskFile = taskFile;
        this.status = status;
        this.createdAt = createdAt;
        this.updates = updates;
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
        };
    }
}
