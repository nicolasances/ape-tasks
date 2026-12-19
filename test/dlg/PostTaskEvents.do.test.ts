import assert from "assert";
import { Request } from "express";
import { TotoControllerConfig, TotoMessageBus } from "totoms";
import { AgentsDataBucketAPI } from "../../src/api/AgentsDataBucketAPI";
import { PostTaskEvents } from "../../src/dlg/PostTaskEvents";
import { Task } from "../../src/model/Task";
import { TaskEventsStore } from "../../src/store/TaskEventsStore";
import { TasksStore } from "../../src/store/TasksStore";
import { FakeAgentsDataBucketAPI } from "../api/FakeAgentsDataBucketAPI";
import { FakeTaskEventsStore } from "../store/FakeTaskEventsStore";
import { FakeTasksStore } from "../store/FakeTasksStore";

const TASK_ID = "2026.12.07-3f9a1c7e";
const TS = "2026-12-07T10:15:02.120Z";

function storesWithTask(): { tasksStore: FakeTasksStore, eventsStore: FakeTaskEventsStore } {

    const tasksStore = new FakeTasksStore();

    tasksStore.tasks.push(new Task({ taskId: TASK_ID, taskType: "coding", agentType: "agent-coder", taskFile: "gs://b/coder/x/task.json", status: "STARTED", createdAt: new Date(), updates: [] }));

    return { tasksStore, eventsStore: new FakeTaskEventsStore() };
}

async function post(tasksStore: FakeTasksStore, eventsStore: FakeTaskEventsStore, events: any[], taskId: string = TASK_ID, bucketAPI: FakeAgentsDataBucketAPI = new FakeAgentsDataBucketAPI()) {

    const delegate = new PostTaskEvents({} as TotoMessageBus, {} as TotoControllerConfig, { tasksStore: tasksStore as unknown as TasksStore, taskEventsStore: eventsStore as unknown as TaskEventsStore, bucketAPI: bucketAPI as unknown as AgentsDataBucketAPI });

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

    describe("archive on run.ended", () => {

        const runEnded = { runId: "run-1", seq: 43, ts: TS, kind: "run.ended", exitCode: 0, outcome: "completed" };

        it("writes every event of the task stream, with its entryId, to the events.json of the task's agent folder", async () => {

            const { tasksStore, eventsStore } = storesWithTask();
            const bucketAPI = new FakeAgentsDataBucketAPI();

            await post(tasksStore, eventsStore, batch, TASK_ID, bucketAPI);
            await post(tasksStore, eventsStore, [runEnded], TASK_ID, bucketAPI);

            assert.deepStrictEqual(bucketAPI.eventsFiles[`coder/${TASK_ID}`], [
                { entryId: "1733566500000-0", ...batch[0] },
                { entryId: "1733566500000-1", ...batch[1] },
                { entryId: "1733566500000-2", ...runEnded },
            ]);
        });

        it("overwrites the archive at each run.ended, so it holds every run so far", async () => {

            const { tasksStore, eventsStore } = storesWithTask();
            const bucketAPI = new FakeAgentsDataBucketAPI();
            const secondRunEnded = { runId: "run-2", seq: 0, ts: TS, kind: "run.ended", exitCode: 1, outcome: "failed" };

            await post(tasksStore, eventsStore, [runEnded], TASK_ID, bucketAPI);
            await post(tasksStore, eventsStore, [secondRunEnded], TASK_ID, bucketAPI);

            assert.deepStrictEqual(bucketAPI.eventsFiles[`coder/${TASK_ID}`].map(e => e.runId), ["run-1", "run-2"]);
        });

        it("does not archive a batch without run.ended", async () => {

            const { tasksStore, eventsStore } = storesWithTask();
            const bucketAPI = new FakeAgentsDataBucketAPI();

            await post(tasksStore, eventsStore, batch, TASK_ID, bucketAPI);

            assert.deepStrictEqual(bucketAPI.eventsFiles, {});
        });

        it("does not archive when the append failed", async () => {

            const { tasksStore, eventsStore } = storesWithTask();
            const bucketAPI = new FakeAgentsDataBucketAPI();
            eventsStore.failWith = new Error("Valkey unavailable");

            await assert.rejects(post(tasksStore, eventsStore, [runEnded], TASK_ID, bucketAPI));

            assert.deepStrictEqual(bucketAPI.eventsFiles, {});
        });

        it("still responds 200 when writing the archive fails", async () => {

            const { tasksStore, eventsStore } = storesWithTask();
            const bucketAPI = new FakeAgentsDataBucketAPI();
            bucketAPI.writeFailWith = new Error("GCS unavailable");

            const response = await post(tasksStore, eventsStore, [runEnded], TASK_ID, bucketAPI);

            assert.deepStrictEqual(response, { appended: 1, duplicates: 0, lastEntryId: "1733566500000-0" });
        });

        it("still responds 200 when reading the stream for the archive fails", async () => {

            const { tasksStore, eventsStore } = storesWithTask();
            eventsStore.readFailWith = new Error("Valkey unavailable");

            const response = await post(tasksStore, eventsStore, [runEnded], TASK_ID, new FakeAgentsDataBucketAPI());

            assert.strictEqual(response.appended, 1);
        });
    });
});
