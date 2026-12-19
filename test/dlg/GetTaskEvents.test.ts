import assert from "assert";
import { Request } from "express";
import { TotoControllerConfig, TotoMessageBus } from "totoms";
import { AgentsDataBucketAPI } from "../../src/api/AgentsDataBucketAPI";
import { GetTaskEvents } from "../../src/dlg/GetTaskEvents";
import { ArchivedEvent } from "../../src/model/AgentEvent";
import { Task } from "../../src/model/Task";
import { TaskEventsStore } from "../../src/store/TaskEventsStore";
import { TasksStore } from "../../src/store/TasksStore";
import { FakeAgentsDataBucketAPI } from "../api/FakeAgentsDataBucketAPI";
import { FakeTaskEventsStore } from "../store/FakeTaskEventsStore";
import { FakeTasksStore } from "../store/FakeTasksStore";

const TASK_ID = "2026.12.07-3f9a1c7e";
const TS = "2026-12-07T10:15:02.120Z";

const events: ArchivedEvent[] = [0, 1, 2].map(i => ({ entryId: `1733566500000-${i}`, runId: "run-1", seq: i, ts: TS, kind: "thinking", text: `t${i}` }));

interface Fixture {
    tasksStore: FakeTasksStore;
    eventsStore: FakeTaskEventsStore;
    bucketAPI: FakeAgentsDataBucketAPI;
}

function fixture(): Fixture {

    const tasksStore = new FakeTasksStore();

    tasksStore.tasks.push(new Task({ taskId: TASK_ID, taskType: "coding", agentType: "agent-coder", taskFile: "gs://b/coder/x/task.json", status: "STARTED", createdAt: new Date(), updates: [] }));

    return { tasksStore, eventsStore: new FakeTaskEventsStore(), bucketAPI: new FakeAgentsDataBucketAPI() };
}

function get(f: Fixture, query: any = {}, taskId: string = TASK_ID) {

    const delegate = new GetTaskEvents({} as TotoMessageBus, {} as TotoControllerConfig, { tasksStore: f.tasksStore as unknown as TasksStore, taskEventsStore: f.eventsStore as unknown as TaskEventsStore, bucketAPI: f.bucketAPI as unknown as AgentsDataBucketAPI });

    return delegate.processRequest(delegate.parseRequest({ query, params: { taskId } } as unknown as Request));
}

function parse(query: any) {

    return new GetTaskEvents({} as TotoMessageBus, {} as TotoControllerConfig).parseRequest({ query, params: { taskId: TASK_ID } } as unknown as Request);
}

describe("GetTaskEvents.parseRequest", () => {

    it("defaults to the beginning and a limit of 500", () => {

        assert.deepStrictEqual(parse({}), { taskId: TASK_ID, afterEntryId: "0-0", limit: 500 });
    });

    it("reads after and limit", () => {

        assert.deepStrictEqual(parse({ after: "1733566500000-1", limit: "10" }), { taskId: TASK_ID, afterEntryId: "1733566500000-1", limit: 10 });
    });

    it("accepts the limits 1 and 1000", () => {

        assert.strictEqual(parse({ limit: "1" }).limit, 1);
        assert.strictEqual(parse({ limit: "1000" }).limit, 1000);
    });

    for (const limit of ["0", "1001", "-3", "abc", "2.5", ""]) {

        it(`rejects limit=${JSON.stringify(limit)} with 400`, () => {

            assert.throws(() => parse({ limit }), (e: any) => e.code === 400 && /limit/.test(e.message));
        });
    }

    for (const after of ["abc", "123", "1-", ""]) {

        it(`rejects after=${JSON.stringify(after)} with 400`, () => {

            assert.throws(() => parse({ after }), (e: any) => e.code === 400 && /after/.test(e.message));
        });
    }
});

describe("GetTaskEvents.do", () => {

    it("answers 404 for an unknown task", async () => {

        await assert.rejects(get(fixture(), {}, "2026.12.07-00000000"), (e: any) => e.code === 404 && e.message === "Task 2026.12.07-00000000 not found");
    });

    describe("while the stream is in Valkey", () => {

        it("reads from the stream with source live, and next is the last entry id", async () => {

            const f = fixture();
            f.eventsStore.streams[TASK_ID] = events.map(({ entryId, ...event }) => ({ entryId, event }));

            const response = await get(f);

            assert.deepStrictEqual(response, { source: "live", events, next: "1733566500000-2" });
        });

        it("reads only what is after the cursor", async () => {

            const f = fixture();
            f.eventsStore.streams[TASK_ID] = events.map(({ entryId, ...event }) => ({ entryId, event }));

            const response = await get(f, { after: "1733566500000-0" });

            assert.deepStrictEqual(response.events.map(e => e.entryId), ["1733566500000-1", "1733566500000-2"]);
        });

        it("answers next null when nothing is after the cursor", async () => {

            const f = fixture();
            f.eventsStore.streams[TASK_ID] = events.map(({ entryId, ...event }) => ({ entryId, event }));

            const response = await get(f, { after: "1733566500000-2" });

            assert.deepStrictEqual(response, { source: "live", events: [], next: null });
        });

        it("returns at most limit events, and next lets the client continue", async () => {

            const f = fixture();
            f.eventsStore.streams[TASK_ID] = events.map(({ entryId, ...event }) => ({ entryId, event }));

            const first = await get(f, { limit: "2" });
            const second = await get(f, { limit: "2", after: first.next });

            assert.deepStrictEqual(first.events.map(e => e.entryId), ["1733566500000-0", "1733566500000-1"]);
            assert.strictEqual(first.next, "1733566500000-1");
            assert.deepStrictEqual(second.events.map(e => e.entryId), ["1733566500000-2"]);
        });

        it("prefers the stream over the archive when both exist", async () => {

            const f = fixture();
            f.eventsStore.streams[TASK_ID] = events.map(({ entryId, ...event }) => ({ entryId, event }));
            f.bucketAPI.eventsFiles[`coder/${TASK_ID}`] = [events[0]];

            const response = await get(f);

            assert.strictEqual(response.source, "live");
            assert.strictEqual(response.events.length, 3);
        });
    });

    describe("once the stream has expired from Valkey", () => {

        it("reads events.json of the task's agent folder with source archive", async () => {

            const f = fixture();
            f.bucketAPI.eventsFiles[`coder/${TASK_ID}`] = events;

            const response = await get(f);

            assert.deepStrictEqual(response, { source: "archive", events, next: "1733566500000-2" });
        });

        it("keeps the cursors valid: after and limit apply to the archived entry ids", async () => {

            const f = fixture();
            f.bucketAPI.eventsFiles[`coder/${TASK_ID}`] = events;

            const response = await get(f, { after: "1733566500000-0", limit: "1" });

            assert.deepStrictEqual(response, { source: "archive", events: [events[1]], next: "1733566500000-1" });
        });

        it("compares entry ids numerically, not as text", async () => {

            const f = fixture();
            const archived = ["1733566500000-9", "1733566500000-10"].map((entryId, i) => ({ ...events[0], entryId, seq: i }));
            f.bucketAPI.eventsFiles[`coder/${TASK_ID}`] = archived;

            const response = await get(f, { after: "1733566500000-9" });

            assert.deepStrictEqual(response.events, [archived[1]]);
        });

        it("answers next null when nothing is after the cursor", async () => {

            const f = fixture();
            f.bucketAPI.eventsFiles[`coder/${TASK_ID}`] = events;

            const response = await get(f, { after: "1733566500000-2" });

            assert.deepStrictEqual(response, { source: "archive", events: [], next: null });
        });
    });

    describe("with neither a stream nor an archive", () => {

        it("answers 200 with no events and next null", async () => {

            const response = await get(fixture());

            assert.deepStrictEqual(response, { source: "archive", events: [], next: null });
        });
    });

    it("lets a read failure through as a 500", async () => {

        const f = fixture();
        f.eventsStore.readFailWith = new Error("Valkey unavailable");

        await assert.rejects(get(f), /Valkey unavailable/);
    });
});
