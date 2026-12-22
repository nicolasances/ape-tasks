import { Db } from "mongodb";
import { ControllerConfig } from "../Config";
import { runTimesChange, Task, TaskStatus, TaskUpdate } from "../model/Task";

export interface AppendUpdateInput {
    taskId: string;                 // The task to update.
    expectedStatus: TaskStatus;     // The status the caller saw when it checked the transition. The write only applies if the task still has it.
    update: TaskUpdate;             // The update to append. Its status becomes the task's status.
}

export interface CreatedBetween {
    from: Date;                     // Start of the range, inclusive.
    to: Date;                       // End of the range, exclusive.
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
     * Finds the tasks created in a time range, most recent first.
     *
     * @param {CreatedBetween} range - from (inclusive) and to (exclusive)
     *
     * @returns {Task[]} the tasks, empty if there are none
     */
    async findTasksCreatedBetween(range: CreatedBetween): Promise<Task[]> {

        const results = await this.db.collection(this.tasksCollection).find({ createdAt: { $gte: range.from, $lt: range.to } }).sort({ createdAt: -1 }).toArray();

        return results.map(result => Task.fromBSON(result));
    }

    /**
     * Sets the task's status to the update's status, appends the update to its history and updates startedAt / endedAt (see runTimesChange), in one atomic write,
     * only if the task still has the expected status. This stops two concurrent updates from both passing the transition check.
     *
     * @param {AppendUpdateInput} input - the task, the expected current status and the update
     *
     * @returns {boolean} true if the update was applied, false if the task no longer had the expected status
     */
    async appendUpdate(input: AppendUpdateInput): Promise<boolean> {

        const runTimes = runTimesChange(input.update);
        const operation: any = { $set: { status: input.update.status, ...runTimes.set }, $push: { updates: { status: input.update.status, payload: input.update.payload, receivedAt: input.update.receivedAt } } };

        if (runTimes.unset.length > 0) operation.$unset = Object.fromEntries(runTimes.unset.map(field => [field, ""]));

        const result = await this.db.collection(this.tasksCollection).updateOne({ taskId: input.taskId, status: input.expectedStatus }, operation);

        return result.modifiedCount === 1;
    }
}
