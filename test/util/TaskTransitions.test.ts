import assert from "assert";
import { canTransition } from "../../src/util/TaskTransitions";
import { TaskStatus } from "../../src/model/Task";

describe("canTransition", () => {

    const allowed: [TaskStatus, TaskStatus][] = [
        ["REQUESTED", "STARTED"], ["REQUESTED", "ERRORED"],
        ["STARTED", "STARTED"], ["STARTED", "COMPLETED"], ["STARTED", "ERRORED"],
        ["ERRORED", "STARTED"],
    ];

    const statuses: TaskStatus[] = ["REQUESTED", "STARTED", "ERRORED", "COMPLETED"];

    for (const from of statuses) {
        for (const to of statuses) {

            const isAllowed = allowed.some(([f, t]) => f === from && t === to);

            it(`${isAllowed ? "allows" : "rejects"} ${from} -> ${to}`, () => {

                assert.strictEqual(canTransition(from, to), isAllowed);
            });
        }
    }
});
