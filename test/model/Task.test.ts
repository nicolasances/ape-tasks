import assert from "assert";
import { ObjectId } from "mongodb";
import { Task } from "../../src/model/Task";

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
});
