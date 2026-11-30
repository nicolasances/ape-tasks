import assert from "assert";
import { Request } from "express";
import { TotoControllerConfig, TotoMessageBus } from "totoms";
import { PostTaskUpdate } from "../../src/dlg/PostTaskUpdate";

function parse(body: any, taskId: string = "2026.11.29-3f9a1c7e") {

    const delegate = new PostTaskUpdate({} as TotoMessageBus, {} as TotoControllerConfig);

    return delegate.parseRequest({ body, params: { taskId } } as unknown as Request);
}

function problemsOf(body: any): string {

    try { parse(body); } catch (e: any) { return e.message; }

    return "";
}

describe("PostTaskUpdate.parseRequest", () => {

    const ts = "2026-11-29T14:03:12Z";
    const info = { issueURL: "i", repoURL: "r", prURL: "p" };

    it("accepts a STARTED update", () => {

        assert.deepStrictEqual(parse({ status: "STARTED", payload: { timestamp: ts } }), { taskId: "2026.11.29-3f9a1c7e", status: "STARTED", payload: { timestamp: ts } });
    });

    it("accepts an ERRORED update", () => {

        const payload = { timestamp: ts, errorCode: "CLONE_FAILED", errorMessage: "boom" };

        assert.deepStrictEqual(parse({ status: "ERRORED", payload }).payload, payload);
    });

    it("accepts a COMPLETED update with an info object", () => {

        assert.deepStrictEqual(parse({ status: "COMPLETED", payload: { timestamp: ts, info } }).status, "COMPLETED");
    });

    it("accepts timestamps with an offset and fractional seconds", () => {

        parse({ status: "STARTED", payload: { timestamp: "2026-11-29T14:03:12.123+01:00" } });
    });

    it("rejects a timestamp without a timezone", () => {

        assert.match(problemsOf({ status: "STARTED", payload: { timestamp: "2026-11-29T14:03:12" } }), /payload\.timestamp must be an ISO 8601/);
    });

    it("rejects a timestamp that is not a real date", () => {

        assert.match(problemsOf({ status: "STARTED", payload: { timestamp: "2026-13-45T14:03:12Z" } }), /payload\.timestamp must be an ISO 8601/);
    });

    it("rejects a missing timestamp", () => {

        assert.match(problemsOf({ status: "STARTED", payload: {} }), /payload\.timestamp is required/);
    });

    it("rejects REQUESTED and any unknown status, listing the supported ones", () => {

        assert.match(problemsOf({ status: "REQUESTED", payload: {} }), /Unsupported status "REQUESTED". Supported: STARTED, ERRORED, COMPLETED/);
        assert.match(problemsOf({ status: "DONE", payload: {} }), /Unsupported status "DONE"/);
    });

    it("rejects a missing status and a missing payload", () => {

        assert.match(problemsOf({}), /status is required/);
        assert.match(problemsOf({}), /payload is required and must be an object/);
    });

    it("rejects an array payload", () => {

        assert.match(problemsOf({ status: "STARTED", payload: [] }), /payload is required and must be an object/);
    });

    it("rejects unknown fields in the envelope and in the payload", () => {

        const message = problemsOf({ status: "STARTED", payload: { timestamp: ts, extra: 1 }, other: true });

        assert.match(message, /Unknown field: other/);
        assert.match(message, /Unknown field: payload\.extra/);
    });

    it("rejects missing and blank errorCode and errorMessage", () => {

        assert.match(problemsOf({ status: "ERRORED", payload: { timestamp: ts } }), /payload\.errorCode is required/);
        assert.match(problemsOf({ status: "ERRORED", payload: { timestamp: ts } }), /payload\.errorMessage is required/);
        assert.match(problemsOf({ status: "ERRORED", payload: { timestamp: ts, errorCode: " ", errorMessage: "" } }), /payload\.errorCode must be a non-blank string; payload\.errorMessage must be a non-blank string/);
    });

    it("rejects a COMPLETED update without info or with a non-object info", () => {

        assert.match(problemsOf({ status: "COMPLETED", payload: { timestamp: ts } }), /payload\.info is required/);
        assert.match(problemsOf({ status: "COMPLETED", payload: { timestamp: ts, info: "x" } }), /payload\.info is required and must be an object/);
    });

    it("reports all problems together", () => {

        const message = problemsOf({ status: "ERRORED", payload: { extra: 1 }, other: 1 });

        assert.match(message, /^Invalid request: /);
        assert.match(message, /timestamp is required.*errorCode is required.*errorMessage is required/);
        assert.match(message, /Unknown field: other/);
        assert.match(message, /Unknown field: payload\.extra/);
    });
});
