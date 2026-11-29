import assert from "assert";
import { newTaskId } from "../../src/util/TaskId";

describe("newTaskId", () => {

    it("has the format YYYY.MM.DD-<8 lowercase hex chars>", () => {

        const taskId = newTaskId(new Date("2026-11-29T10:00:00Z"));

        assert.match(taskId, /^\d{4}\.\d{2}\.\d{2}-[0-9a-f]{8}$/);
    });

    it("uses the date of the given instant", () => {

        const taskId = newTaskId(new Date("2026-11-29T10:00:00Z"));

        assert.ok(taskId.startsWith("2026.11.29-"));
    });

    it("uses the UTC date, not the date of the offset the instant was written in", () => {

        const taskId = newTaskId(new Date("2026-11-29T23:30:00-02:00"));

        assert.ok(taskId.startsWith("2026.11.30-"));
    });

    it("zero-pads month and day", () => {

        const taskId = newTaskId(new Date("2026-01-05T00:00:00Z"));

        assert.ok(taskId.startsWith("2026.01.05-"));
    });

    it("mints a different id on each call, even for the same instant", () => {

        const now = new Date("2026-11-29T10:00:00Z");

        assert.notStrictEqual(newTaskId(now), newTaskId(now));
    });
});
