import assert from "assert";
import { ObjectId } from "mongodb";
import { runTimesChange, Task } from "../../src/model/Task";

describe("Task", () => {

    it("round-trips through toBSON and fromBSON", () => {

        const receivedAt = new Date("2026-11-29T14:00:00Z");
        const task = new Task({ taskId: "2026.11.29-3f9a1c7e", taskType: "coding", agentType: "agent-coder", taskFile: "gs://b/coder/x/task.json", status: "STARTED", createdAt: new Date("2026-11-29T13:00:00Z"), updates: [{ status: "STARTED", payload: { timestamp: "2026-11-29T14:00:00Z" }, receivedAt }] });

        const restored = Task.fromBSON({ _id: new ObjectId(), ...task.toBSON() });

        assert.deepStrictEqual(restored, task);
    });

    it("treats a document without updates as having an empty history", () => {

        const restored = Task.fromBSON({ _id: new ObjectId(), taskId: "t", taskType: "coding", agentType: "agent-coder", taskFile: "f", status: "REQUESTED", createdAt: new Date() });

        assert.deepStrictEqual(restored.updates, []);
    });

    it("round-trips the optional fields and leaves them out of the document when absent", () => {

        const base = { taskId: "t", taskType: "coding", agentType: "agent-coder", taskFile: "f", status: "STARTED" as const, createdAt: new Date("2026-12-22T10:00:00Z"), updates: [] };
        const full = new Task({ ...base, repoURL: "https://github.com/a/b.git", issueURL: "https://github.com/a/b/issues/3", issueNumber: 3, issueTitle: "A title", startedAt: new Date("2026-12-22T10:30:00Z"), endedAt: new Date("2026-12-22T10:50:00Z") });
        const bare = new Task(base);

        assert.deepStrictEqual(Task.fromBSON({ _id: new ObjectId(), ...full.toBSON() }), full);
        assert.deepStrictEqual(Object.keys(bare.toBSON()).sort(), ["agentType", "createdAt", "status", "taskFile", "taskId", "taskType", "updates"]);
    });
});

describe("runTimesChange", () => {

    const receivedAt = new Date("2026-12-22T10:30:00Z");

    it("sets startedAt and removes endedAt on STARTED", () => {

        assert.deepStrictEqual(runTimesChange({ status: "STARTED", payload: {}, receivedAt }), { set: { startedAt: receivedAt }, unset: ["endedAt"] });
    });

    it("sets endedAt and leaves startedAt alone on COMPLETED", () => {

        assert.deepStrictEqual(runTimesChange({ status: "COMPLETED", payload: {}, receivedAt }), { set: { endedAt: receivedAt }, unset: [] });
    });

    it("sets endedAt and leaves startedAt alone on ERRORED", () => {

        assert.deepStrictEqual(runTimesChange({ status: "ERRORED", payload: {}, receivedAt }), { set: { endedAt: receivedAt }, unset: [] });
    });
});
