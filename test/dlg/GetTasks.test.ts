import assert from "assert";
import { Request } from "express";
import { TotoControllerConfig, TotoMessageBus } from "totoms";
import { GetTasks } from "../../src/dlg/GetTasks";
import { Task } from "../../src/model/Task";
import { TasksStore } from "../../src/store/TasksStore";
import { FakeTasksStore } from "../store/FakeTasksStore";

const FROM = "2026-12-22T00:00:00.000Z";
const TO = "2026-12-23T00:00:00.000Z";

function newTask(taskId: string, createdAt: string, extra: any = {}): Task {

    return new Task({ taskId, taskType: "coding", agentType: "agent-coder", taskFile: "gs://b/coder/x/task.json", status: "REQUESTED", createdAt: new Date(createdAt), updates: [], ...extra });
}

function newDelegate(store: FakeTasksStore): GetTasks {

    return new GetTasks({} as TotoMessageBus, {} as TotoControllerConfig, { tasksStore: store as unknown as TasksStore });
}

async function getTasks(store: FakeTasksStore, query: any) {

    const delegate = newDelegate(store);

    return delegate.processRequest(delegate.parseRequest({ query } as unknown as Request));
}

describe("GetTasks.parseRequest", () => {

    const parse = (query: any) => newDelegate(new FakeTasksStore()).parseRequest({ query } as unknown as Request);

    it("returns from and to as dates", () => {

        assert.deepStrictEqual(parse({ from: FROM, to: TO }), { from: new Date(FROM), to: new Date(TO) });
    });

    it("reports a missing from and a missing to together, in one 400", () => {

        assert.throws(() => parse({}), (error: any) => error.code === 400 && /from is required/.test(error.message) && /to is required/.test(error.message));
    });

    it("rejects a timestamp without a timezone", () => {

        assert.throws(() => parse({ from: "2026-12-22T00:00:00", to: TO }), (error: any) => error.code === 400 && /from must be an ISO 8601/.test(error.message));
    });

    it("rejects a repeated parameter", () => {

        assert.throws(() => parse({ from: [FROM, FROM], to: TO }), (error: any) => error.code === 400 && /from must be an ISO 8601/.test(error.message));
    });

    it("rejects from equal to to, and from after to", () => {

        assert.throws(() => parse({ from: FROM, to: FROM }), (error: any) => error.code === 400 && /from must be before to/.test(error.message));
        assert.throws(() => parse({ from: TO, to: FROM }), (error: any) => error.code === 400 && /from must be before to/.test(error.message));
    });

    it("accepts a range of exactly 31 days and rejects a longer one", () => {

        assert.doesNotThrow(() => parse({ from: "2026-12-01T00:00:00Z", to: "2027-01-01T00:00:00Z" }));
        assert.throws(() => parse({ from: "2026-12-01T00:00:00Z", to: "2027-01-01T00:00:01Z" }), (error: any) => error.code === 400 && /31 days/.test(error.message));
    });

    it("lists every problem in one message when from is invalid and to is missing", () => {

        assert.throws(() => parse({ from: "yesterday" }), (error: any) => error.code === 400 && /from must be an ISO 8601/.test(error.message) && /to is required/.test(error.message));
    });
});

describe("GetTasks.do", () => {

    it("returns the tasks created in the range, most recent first", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(newTask("old", "2026-12-22T08:00:00Z"), newTask("new", "2026-12-22T11:00:00Z"), newTask("mid", "2026-12-22T09:59:40Z"));

        const response = await getTasks(store, { from: FROM, to: TO });

        assert.deepStrictEqual(response.tasks.map(t => t.taskId), ["new", "mid", "old"]);
    });

    it("includes a task created exactly at from and excludes one created exactly at to", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(newTask("at-from", FROM), newTask("at-to", TO));

        const response = await getTasks(store, { from: FROM, to: TO });

        assert.deepStrictEqual(response.tasks.map(t => t.taskId), ["at-from"]);
    });

    it("answers an empty list when nothing matches", async () => {

        const response = await getTasks(new FakeTasksStore(), { from: FROM, to: TO });

        assert.deepStrictEqual(response, { tasks: [] });
    });

    it("returns the fields of the dashboard as ISO strings, and not updates or taskFile", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(newTask("2026.12.22-3f9a1c7e", "2026-12-22T09:59:40Z", { status: "COMPLETED", repoURL: "https://github.com/nicolasances/ape-ui.git", issueURL: "https://github.com/nicolasances/ape-ui/issues/3", issueNumber: 3, issueTitle: "Task tiles on the dashboard", startedAt: new Date("2026-12-22T10:30:00Z"), endedAt: new Date("2026-12-22T10:50:00Z") }));

        const response = await getTasks(store, { from: FROM, to: TO });

        assert.deepStrictEqual(response.tasks[0], {
            taskId: "2026.12.22-3f9a1c7e",
            taskType: "coding",
            agentType: "agent-coder",
            status: "COMPLETED",
            repoURL: "https://github.com/nicolasances/ape-ui.git",
            issueURL: "https://github.com/nicolasances/ape-ui/issues/3",
            issueNumber: 3,
            issueTitle: "Task tiles on the dashboard",
            createdAt: "2026-12-22T09:59:40.000Z",
            startedAt: "2026-12-22T10:30:00.000Z",
            endedAt: "2026-12-22T10:50:00.000Z",
        });
    });

    it("leaves out the fields a record does not have, instead of sending null", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(newTask("old-record", "2026-12-22T09:00:00Z"));

        const response = await getTasks(store, { from: FROM, to: TO });

        assert.deepStrictEqual(Object.keys(response.tasks[0]).sort(), ["agentType", "createdAt", "status", "taskId", "taskType"]);
    });
});
