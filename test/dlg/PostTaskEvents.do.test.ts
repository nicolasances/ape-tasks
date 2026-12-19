import assert from "assert";
import { Request } from "express";
import { TotoControllerConfig, TotoMessageBus } from "totoms";
import { PostTaskEvents } from "../../src/dlg/PostTaskEvents";
import { Task } from "../../src/model/Task";
import { TaskEventsStore } from "../../src/store/TaskEventsStore";
import { TasksStore } from "../../src/store/TasksStore";
import { FakeTaskEventsStore } from "../store/FakeTaskEventsStore";
import { FakeTasksStore } from "../store/FakeTasksStore";

const TASK_ID = "2026.12.07-3f9a1c7e";
const TS = "2026-12-07T10:15:02.120Z";

function storesWithTask(): { tasksStore: FakeTasksStore, eventsStore: FakeTaskEventsStore } {

    const tasksStore = new FakeTasksStore();

    tasksStore.tasks.push(new Task({ taskId: TASK_ID, taskType: "coding", agentType: "agent-coder", taskFile: "gs://b/coder/x/task.json", status: "STARTED", createdAt: new Date(), updates: [] }));

    return { tasksStore, eventsStore: new FakeTaskEventsStore() };
}

async function post(tasksStore: FakeTasksStore, eventsStore: FakeTaskEventsStore, events: any[], taskId: string = TASK_ID) {

    const delegate = new PostTaskEvents({} as TotoMessageBus, {} as TotoControllerConfig, { tasksStore: tasksStore as unknown as TasksStore, taskEventsStore: eventsStore as unknown as TaskEventsStore });

    return delegate.processRequest(delegate.parseRequest({ body: { events }, params: { taskId } } as unknown as Request));
}

describe("PostTaskEvents.do", () => {

    const batch = [
        { runId: "run-1", seq: 41, ts: TS, kind: "thinking", text: "The issue asks for…" },
        { runId: "run-1", seq: 42, ts: TS, kind: "tool_call", toolCallId: "toolu_01", name: "Read", input: { file_path: "src/index.ts" } },
    ];

    it("appends the batch in order and responds { appended, duplicates, lastEntryId }", async () => {

        const { tasksStore, eventsStore } = storesWithTask();

        const response = await post(tasksStore, eventsStore, batch);

        assert.deepStrictEqual(response, { appended: 2, duplicates: 0, lastEntryId: "1733566500000-1" });
        assert.deepStrictEqual(eventsStore.streams[TASK_ID].map(e => e.event), batch);
    });

    it("reports a re-sent batch as duplicates and appends nothing", async () => {

        const { tasksStore, eventsStore } = storesWithTask();

        await post(tasksStore, eventsStore, batch);
        const response = await post(tasksStore, eventsStore, batch);

        assert.deepStrictEqual(response, { appended: 0, duplicates: 2, lastEntryId: null });
        assert.strictEqual(eventsStore.streams[TASK_ID].length, 2);
    });

    it("responds 404 for an unknown task and appends nothing", async () => {

        const { tasksStore, eventsStore } = storesWithTask();

        await assert.rejects(post(tasksStore, eventsStore, batch, "2026.12.07-00000000"), (e: any) => e.code === 404 && e.message === "Task 2026.12.07-00000000 not found");
        assert.deepStrictEqual(eventsStore.streams, {});
    });

    it("lets a store failure through, so the caller gets a 500 it may retry", async () => {

        const { tasksStore, eventsStore } = storesWithTask();
        eventsStore.failWith = new Error("Valkey unavailable");

        await assert.rejects(post(tasksStore, eventsStore, batch), /Valkey unavailable/);
    });
});
