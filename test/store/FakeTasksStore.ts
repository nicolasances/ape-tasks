import { runTimesChange, Task, TaskStatus, TaskUpdate } from "../../src/model/Task";
import { AppendUpdateInput } from "../../src/store/TasksStore";

/**
 * In-memory stand-in for TasksStore. Mimics the conditional write: an update is applied only if the stored status is the expected one.
 */
export class FakeTasksStore {

    tasks: Task[] = [];             // Tasks inserted or seeded.
    log: string[];                  // Shared log of operations ("insert"), to check ordering against other fakes.
    failWith?: Error;               // If set, insertTask fails with this error.
    beforeAppend?: () => void;      // Hook run between the caller's read and the conditional write, to simulate a concurrent update.

    constructor({ log, failWith }: { log?: string[], failWith?: Error } = {}) {

        this.log = log ?? [];
        this.failWith = failWith;
    }

    async insertTask(task: Task): Promise<void> {

        if (this.failWith) throw this.failWith;

        this.tasks.push(task);
        this.log.push("insert");
    }

    async findTaskById(taskId: string): Promise<Task | null> {

        return this.tasks.find(t => t.taskId === taskId) ?? null;
    }

    async findTasksCreatedBetween(range: { from: Date; to: Date }): Promise<Task[]> {

        return this.tasks.filter(t => t.createdAt >= range.from && t.createdAt < range.to).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }

    async appendUpdate(input: AppendUpdateInput): Promise<boolean> {

        if (this.beforeAppend) this.beforeAppend();

        const task = this.tasks.find(t => t.taskId === input.taskId);

        if (!task || task.status !== input.expectedStatus) return false;

        task.status = input.update.status as TaskStatus;
        task.updates.push(input.update as TaskUpdate);

        const runTimes = runTimesChange(input.update as TaskUpdate);

        Object.assign(task, runTimes.set);
        runTimes.unset.forEach(field => delete task[field]);

        return true;
    }
}
