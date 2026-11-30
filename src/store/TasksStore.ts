import { Db } from "mongodb";
import { ControllerConfig } from "../Config";
import { Task, TaskStatus, TaskUpdate } from "../model/Task";

export interface AppendUpdateInput {
    taskId: string;                 // The task to update.
    expectedStatus: TaskStatus;     // The status the caller saw when it checked the transition. The write only applies if the task still has it.
    update: TaskUpdate;             // The update to append. Its status becomes the task's status.
}

/**
 * All access to the `tasks` collection.
 */
export class TasksStore {

    private db: Db;                     // The service database.
    private tasksCollection: string;    // Name of the collection holding the task records.

    constructor(db: Db, config: ControllerConfig) {

        this.db = db;
        this.tasksCollection = config.getTasksCollectionName();
    }

    /**
     * Inserts a new task record.
     *
     * @param {Task} task - the task to store
     */
    async insertTask(task: Task): Promise<void> {

        await this.db.collection(this.tasksCollection).insertOne(task.toBSON());
    }

    /**
     * Finds a task by its taskId.
     *
     * @param {string} taskId - the task id
     *
     * @returns {Task | null} the task, or null if there is none
     */
    async findTaskById(taskId: string): Promise<Task | null> {

        const result = await this.db.collection(this.tasksCollection).findOne({ taskId });

        if (!result) return null;

        return Task.fromBSON(result);
    }

    /**
     * Sets the task's status to the update's status and appends the update to its history, in one atomic write,
     * only if the task still has the expected status. This stops two concurrent updates from both passing the transition check.
     *
     * @param {AppendUpdateInput} input - the task, the expected current status and the update
     *
     * @returns {boolean} true if the update was applied, false if the task no longer had the expected status
     */
    async appendUpdate(input: AppendUpdateInput): Promise<boolean> {

        const result = await this.db.collection(this.tasksCollection).updateOne(
            { taskId: input.taskId, status: input.expectedStatus },
            { $set: { status: input.update.status }, $push: { updates: { status: input.update.status, payload: input.update.payload, receivedAt: input.update.receivedAt } } }
        );

        return result.modifiedCount === 1;
    }
}
