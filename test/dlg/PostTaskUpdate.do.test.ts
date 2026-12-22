import assert from "assert";
import { Request } from "express";
import { TotoControllerConfig, TotoMessageBus } from "totoms";
import { PostTaskUpdate } from "../../src/dlg/PostTaskUpdate";
import { Task, TaskStatus } from "../../src/model/Task";
import { TasksStore } from "../../src/store/TasksStore";
import { FakeTasksStore } from "../store/FakeTasksStore";

const TASK_ID = "2026.11.29-3f9a1c7e";
const TS = "2026-11-29T14:03:12Z";
const INFO = { issueURL: "https://github.com/a/b/issues/1", repoURL: "https://github.com/a/b.git", prURL: "https://github.com/a/b/pull/2" };

function taskWithStatus(status: TaskStatus, agentType: string = "agent-coder"): Task {

    return new Task({ taskId: TASK_ID, taskType: "coding", agentType, taskFile: "gs://b/coder/x/task.json", status, createdAt: new Date(), updates: [] });
}

function payloadFor(status: string): any {

    if (status === "ERRORED") return { timestamp: TS, errorCode: "X", errorMessage: "y" };
    if (status === "COMPLETED") return { timestamp: TS, info: INFO };

    return { timestamp: TS };
}

async function post(store: FakeTasksStore, body: any, taskId: string = TASK_ID) {

    const delegate = new PostTaskUpdate({} as TotoMessageBus, {} as TotoControllerConfig, { tasksStore: store as unknown as TasksStore });

    return delegate.processRequest(delegate.parseRequest({ body, params: { taskId } } as unknown as Request));
}

describe("PostTaskUpdate.do", () => {

    it("sets the status, appends { status, payload, receivedAt } and responds { taskId, status }", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(taskWithStatus("REQUESTED"));

        const response = await post(store, { status: "STARTED", payload: { timestamp: TS } });

        assert.deepStrictEqual(response, { taskId: TASK_ID, status: "STARTED" });
        assert.strictEqual(store.tasks[0].status, "STARTED");
        assert.strictEqual(store.tasks[0].updates.length, 1);
        assert.strictEqual(store.tasks[0].updates[0].status, "STARTED");
        assert.deepStrictEqual(store.tasks[0].updates[0].payload, { timestamp: TS });
        assert.ok(store.tasks[0].updates[0].receivedAt instanceof Date);
    });

    it("records STARTED then COMPLETED as two updates", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(taskWithStatus("REQUESTED"));

        await post(store, { status: "STARTED", payload: payloadFor("STARTED") });
        await post(store, { status: "COMPLETED", payload: payloadFor("COMPLETED") });

        assert.strictEqual(store.tasks[0].status, "COMPLETED");
        assert.strictEqual(store.tasks[0].updates.length, 2);
    });

    const allowed: [TaskStatus, string][] = [["REQUESTED", "STARTED"], ["REQUESTED", "ERRORED"], ["STARTED", "STARTED"], ["STARTED", "COMPLETED"], ["STARTED", "ERRORED"], ["ERRORED", "STARTED"]];
    const rejected: [TaskStatus, string][] = [["REQUESTED", "COMPLETED"], ["ERRORED", "ERRORED"], ["ERRORED", "COMPLETED"], ["COMPLETED", "STARTED"], ["COMPLETED", "ERRORED"], ["COMPLETED", "COMPLETED"]];

    for (const [from, to] of allowed) {
        it(`accepts ${from} -> ${to}`, async () => {

            const store = new FakeTasksStore();
            store.tasks.push(taskWithStatus(from));

            const response = await post(store, { status: to, payload: payloadFor(to) });

            assert.strictEqual(response.status, to);
        });
    }

    for (const [from, to] of rejected) {
        it(`rejects ${from} -> ${to} with 409 and stores nothing`, async () => {

            const store = new FakeTasksStore();
            store.tasks.push(taskWithStatus(from));

            await assert.rejects(post(store, { status: to, payload: payloadFor(to) }), (e: any) => e.code === 409 && e.message === `Task ${TASK_ID} is ${from}, cannot move to ${to}`);

            assert.strictEqual(store.tasks[0].status, from);
            assert.strictEqual(store.tasks[0].updates.length, 0);
        });
    }

    it("answers 404 for an unknown taskId", async () => {

        await assert.rejects(post(new FakeTasksStore(), { status: "STARTED", payload: payloadFor("STARTED") }), (e: any) => e.code === 404 && e.message === `Task ${TASK_ID} not found`);
    });

    it("answers 409 when a concurrent update changed the status after the check", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(taskWithStatus("STARTED"));
        store.beforeAppend = () => { store.tasks[0].status = "COMPLETED"; };

        await assert.rejects(post(store, { status: "ERRORED", payload: payloadFor("ERRORED") }), (e: any) => e.code === 409);

        assert.strictEqual(store.tasks[0].updates.length, 0);
    });

    it("validates the COMPLETED info for agent-coder: issueURL, repoURL and prURL are required", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(taskWithStatus("STARTED"));

        await assert.rejects(post(store, { status: "COMPLETED", payload: { timestamp: TS, info: {} } }), (e: any) => e.code === 400 && /payload\.info\.issueURL is required; payload\.info\.repoURL is required; payload\.info\.prURL is required/.test(e.message));
    });

    it("rejects blank info fields and unknown info fields in one 400", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(taskWithStatus("STARTED"));

        await assert.rejects(post(store, { status: "COMPLETED", payload: { timestamp: TS, info: { ...INFO, prURL: " ", pr: "x" } } }), (e: any) => e.code === 400 && /payload\.info\.prURL must be a non-blank string/.test(e.message) && /Unknown field: payload\.info\.pr/.test(e.message));
    });

    it("accepts an optional summary and rejects a blank one", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(taskWithStatus("STARTED"));

        await assert.rejects(post(store, { status: "COMPLETED", payload: { timestamp: TS, info: { ...INFO, summary: "" } } }), (e: any) => e.code === 400 && /payload\.info\.summary must be a non-blank string/.test(e.message));

        const response = await post(store, { status: "COMPLETED", payload: { timestamp: TS, info: { ...INFO, summary: "done" } } });

        assert.strictEqual(response.status, "COMPLETED");
    });

    it("does not validate info against the record when the task is unknown (404 first)", async () => {

        await assert.rejects(post(new FakeTasksStore(), { status: "COMPLETED", payload: { timestamp: TS, info: {} } }), (e: any) => e.code === 404);
    });

    it("fails with a server error, not a 400, when the agentType has no info validator", async () => {

        const store = new FakeTasksStore();
        store.tasks.push(taskWithStatus("STARTED", "agent-unknown"));

        await assert.rejects(post(store, { status: "COMPLETED", payload: payloadFor("COMPLETED") }), (e: any) => e.code === undefined && /agent-unknown/.test(e.message));
    });

    describe("startedAt and endedAt", () => {

        const endedAtOf = (store: FakeTasksStore): Date | undefined => store.tasks[0].endedAt;

        it("sets startedAt on STARTED and leaves endedAt unset", async () => {

            const store = new FakeTasksStore();
            store.tasks.push(taskWithStatus("REQUESTED"));

            await post(store, { status: "STARTED", payload: payloadFor("STARTED") });

            assert.ok(store.tasks[0].startedAt instanceof Date);
            assert.strictEqual(store.tasks[0].endedAt, undefined);
        });

        it("sets endedAt on COMPLETED and keeps startedAt", async () => {

            const store = new FakeTasksStore();
            store.tasks.push(taskWithStatus("REQUESTED"));

            await post(store, { status: "STARTED", payload: payloadFor("STARTED") });
            const startedAt = store.tasks[0].startedAt;
            await post(store, { status: "COMPLETED", payload: payloadFor("COMPLETED") });

            assert.strictEqual(store.tasks[0].startedAt, startedAt);
            assert.ok(store.tasks[0].endedAt instanceof Date);
        });

        it("gives endedAt and no startedAt for REQUESTED to ERRORED", async () => {

            const store = new FakeTasksStore();
            store.tasks.push(taskWithStatus("REQUESTED"));

            await post(store, { status: "ERRORED", payload: payloadFor("ERRORED") });

            assert.strictEqual(store.tasks[0].startedAt, undefined);
            assert.ok(store.tasks[0].endedAt instanceof Date);
        });

        it("starts a new run on ERRORED to STARTED: endedAt removed, then COMPLETED sets it again", async () => {

            const store = new FakeTasksStore();
            store.tasks.push(taskWithStatus("REQUESTED"));

            await post(store, { status: "STARTED", payload: payloadFor("STARTED") });
            await post(store, { status: "ERRORED", payload: payloadFor("ERRORED") });
            assert.ok(store.tasks[0].endedAt instanceof Date);

            await post(store, { status: "STARTED", payload: payloadFor("STARTED") });
            assert.strictEqual(endedAtOf(store), undefined);

            await post(store, { status: "COMPLETED", payload: payloadFor("COMPLETED") });
            assert.ok(endedAtOf(store) instanceof Date);
        });

        it("moves startedAt to the new time on STARTED to STARTED", async () => {

            const store = new FakeTasksStore();
            store.tasks.push(taskWithStatus("STARTED"));
            store.tasks[0].startedAt = new Date("2020-01-01T00:00:00Z");

            await post(store, { status: "STARTED", payload: payloadFor("STARTED") });

            assert.ok(store.tasks[0].startedAt!.getTime() > new Date("2020-01-01T00:00:00Z").getTime());
        });
    });
});
