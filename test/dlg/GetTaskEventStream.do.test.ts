import assert from "assert";
import { EventEmitter } from "events";
import { Request } from "express";
import { Readable } from "stream";
import { TotoControllerConfig, TotoMessageBus } from "totoms";
import { GetTaskEventStream } from "../../src/dlg/GetTaskEventStream";
import { Task } from "../../src/model/Task";
import { StreamEntry, TaskEventsStore } from "../../src/store/TaskEventsStore";
import { TasksStore } from "../../src/store/TasksStore";
import { FakeTaskEventsReader } from "../store/FakeTaskEventsReader";
import { FakeTaskEventsStore } from "../store/FakeTaskEventsStore";
import { FakeTasksStore } from "../store/FakeTasksStore";

const TASK_ID = "2026.12.07-3f9a1c7e";
const TS = "2026-12-07T10:15:02.120Z";

const first: StreamEntry = { entryId: "1733566500000-0", event: { runId: "run-1", seq: 0, ts: TS, kind: "thinking", text: "Reading the issue" } };
const second: StreamEntry = { entryId: "1733566500000-1", event: { runId: "run-1", seq: 1, ts: TS, kind: "notice", level: "info", text: "Done" } };

const frame = (entry: StreamEntry) => `id: ${entry.entryId}\nevent: agent-event\ndata: ${JSON.stringify(entry.event)}\n\n`;

/**
 * A request as the delegate sees it: a header bag and a response that can close.
 */
function fakeRequest(headers: { [name: string]: string } = {}): { req: Request, res: EventEmitter } {

    const res = new EventEmitter();
    const req = { params: { taskId: TASK_ID }, headers, res } as unknown as Request;

    return { req, res };
}

/**
 * Starts the stream and collects what it sends, as text.
 */
async function open(batches: StreamEntry[][], headers: { [name: string]: string } = {}, taskId: string = TASK_ID) {

    const tasksStore = new FakeTasksStore();
    tasksStore.tasks.push(new Task({ taskId: TASK_ID, taskType: "coding", agentType: "agent-coder", taskFile: "gs://b/coder/x/task.json", status: "STARTED", createdAt: new Date(), updates: [] }));

    const eventsStore = new FakeTaskEventsStore();
    eventsStore.reader = new FakeTaskEventsReader(batches);

    const delegate = new GetTaskEventStream({} as TotoMessageBus, {} as TotoControllerConfig, { tasksStore: tasksStore as unknown as TasksStore, taskEventsStore: eventsStore as unknown as TaskEventsStore });
    const { req, res } = fakeRequest(headers);

    req.params.taskId = taskId;

    const stream = await delegate.processRequest(delegate.parseRequest(req)) as Readable;

    let received = "";
    let ended = false;

    stream.on("data", chunk => { received += chunk.toString(); });
    stream.on("end", () => { ended = true; });

    return { reader: eventsStore.reader, disconnect: () => res.emit("close"), received: () => received, ended: () => ended };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

describe("GetTaskEventStream.do", () => {

    it("sends the existing events as id / event / data frames, reading from the beginning when there is no Last-Event-ID", async () => {

        const { reader, received, disconnect } = await open([[first, second]]);
        await tick();

        assert.strictEqual(received(), frame(first) + frame(second));
        assert.strictEqual(reader.reads[0], "0-0");

        disconnect();
    });

    it("starts after the Last-Event-ID, so there is no gap and no duplicate on reconnect", async () => {

        const { reader, disconnect } = await open([[second]], { "last-event-id": first.entryId });
        await tick();

        assert.strictEqual(reader.reads[0], first.entryId);

        disconnect();
    });

    it("keeps reading after the last entry it sent", async () => {

        const { reader, disconnect } = await open([[first, second]]);
        await tick();

        assert.deepStrictEqual(reader.reads, ["0-0", second.entryId]);

        disconnect();
    });

    it("sends a ': ping' heartbeat when the read times out, then keeps waiting", async () => {

        const { reader, received, disconnect } = await open([[], [first]]);
        await tick();

        assert.strictEqual(received(), ": ping\n\n" + frame(first));
        assert.deepStrictEqual(reader.reads, ["0-0", "0-0", first.entryId]);

        disconnect();
    });

    it("stops reading, closes its reader and ends the stream when the client disconnects", async () => {

        const { reader, disconnect, ended } = await open([[first]]);
        await tick();

        disconnect();
        await tick();

        assert.strictEqual(reader.closeCount, 1);
        assert.strictEqual(ended(), true);
        assert.strictEqual(reader.reads.length, 2);
    });

    it("rejects an unknown task with 404 before streaming and opens no reader", async () => {

        await assert.rejects(open([], {}, "2026.12.07-00000000"), (e: any) => e.code === 404 && e.message === "Task 2026.12.07-00000000 not found");
    });

    it("rejects a malformed Last-Event-ID with 400", async () => {

        await assert.rejects(open([], { "last-event-id": "abc" }), (e: any) => e.code === 400);
    });
});
