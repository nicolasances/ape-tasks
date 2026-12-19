import assert from "assert";
import { Request } from "express";
import { TotoControllerConfig, TotoMessageBus } from "totoms";
import { PostTaskEvents } from "../../src/dlg/PostTaskEvents";

const TASK_ID = "2026.12.07-3f9a1c7e";
const TS = "2026-12-07T10:15:02.120Z";

function parse(body: any) {

    const delegate = new PostTaskEvents({} as TotoMessageBus, {} as TotoControllerConfig);

    return delegate.parseRequest({ body, params: { taskId: TASK_ID } } as unknown as Request);
}

function problemsOf(body: any): string {

    try { parse(body); } catch (e: any) { return `${e.code} ${e.message}`; }

    return "";
}

function event(seq: number, fields: any = { kind: "thinking", text: "hmm" }): any {

    return { runId: "run-1", seq, ts: TS, ...fields };
}

describe("PostTaskEvents.parseRequest", () => {

    describe("accepts every kind", () => {

        const valid: { [kind: string]: any } = {
            "run.started": { kind: "run.started", agentType: "agent-coder", harness: "claude-code", model: "claude-opus-5-5" },
            "thinking": { kind: "thinking", text: "The issue asks for…" },
            "text": { kind: "text", text: "Done." },
            "tool_call": { kind: "tool_call", toolCallId: "toolu_01", name: "Read", input: { file_path: "src/index.ts" } },
            "tool_result": { kind: "tool_result", toolCallId: "toolu_01", isError: false, content: "…", truncated: true },
            "notice": { kind: "notice", level: "warn", text: "timed out, stopping the agent" },
            "run.ended": { kind: "run.ended", exitCode: 0, outcome: "pr_opened", usage: { inputTokens: 10 } },
        };

        for (const kind of Object.keys(valid)) {

            it(kind, () => {

                const req = parse({ events: [event(0, valid[kind])] });

                assert.deepStrictEqual(req, { taskId: TASK_ID, events: [event(0, valid[kind])] });
            });
        }

        it("run.started without model, tool_result without truncated, run.ended without usage", () => {

            const events = [
                event(0, { kind: "run.started", agentType: "agent-coder", harness: "claude-code" }),
                event(1, { kind: "tool_result", toolCallId: "t", isError: true, content: "" }),
                event(2, { kind: "run.ended", exitCode: 1, outcome: "failed" }),
            ];

            assert.strictEqual(parse({ events }).events.length, 3);
        });
    });

    it("keeps the order of the batch, with several runs interleaved", () => {

        const events = [event(5), { ...event(0), runId: "run-2" }, event(6), { ...event(1), runId: "run-2" }];

        assert.deepStrictEqual(parse({ events }).events, events);
    });

    it("accepts seq gaps", () => {

        assert.strictEqual(parse({ events: [event(41), event(45)] }).events.length, 2);
    });

    describe("rejects with a 400", () => {

        const cases: { name: string, body: any, expected: string }[] = [
            { name: "no body", body: undefined, expected: "events is required and must be an array" },
            { name: "events not an array", body: { events: {} }, expected: "events is required and must be an array" },
            { name: "empty batch", body: { events: [] }, expected: "events must contain between 1 and 200 events" },
            { name: "more than 200 events", body: { events: Array.from({ length: 201 }, (_, i) => event(i)) }, expected: "events must contain between 1 and 200 events" },
            { name: "unknown top-level field", body: { events: [event(0)], foo: 1 }, expected: "Unknown field: foo" },
            { name: "event not an object", body: { events: ["x"] }, expected: "events[0] must be an object" },
            { name: "unknown kind", body: { events: [event(0, { kind: "foo" })] }, expected: "events[0].kind \"foo\" is not supported" },
            { name: "missing kind", body: { events: [event(0, {})] }, expected: "events[0].kind is required" },
            { name: "blank runId", body: { events: [{ ...event(0), runId: " " }] }, expected: "events[0].runId must be a non-blank string" },
            { name: "missing runId", body: { events: [{ seq: 0, ts: TS, kind: "text", text: "x" }] }, expected: "events[0].runId is required" },
            { name: "non-integer seq", body: { events: [event(1.5)] }, expected: "events[0].seq must be an integer ≥ 0" },
            { name: "negative seq", body: { events: [event(-1)] }, expected: "events[0].seq must be an integer ≥ 0" },
            { name: "ts without timezone", body: { events: [{ ...event(0), ts: "2026-12-07T10:15:02" }] }, expected: "events[0].ts must be an ISO 8601 string with a timezone" },
            { name: "thinking without text", body: { events: [event(0, { kind: "thinking" })] }, expected: "events[0].text is required" },
            { name: "text not a string", body: { events: [event(0, { kind: "text", text: 3 })] }, expected: "events[0].text must be a string" },
            { name: "tool_call input not an object", body: { events: [event(0, { kind: "tool_call", toolCallId: "t", name: "Read", input: "x" })] }, expected: "events[0].input must be an object" },
            { name: "tool_result isError not boolean", body: { events: [event(0, { kind: "tool_result", toolCallId: "t", isError: "no", content: "" })] }, expected: "events[0].isError must be a boolean" },
            { name: "notice with unknown level", body: { events: [event(0, { kind: "notice", level: "debug", text: "x" })] }, expected: "events[0].level must be one of info, warn, error" },
            { name: "run.ended exitCode not integer", body: { events: [event(0, { kind: "run.ended", exitCode: "0", outcome: "failed" })] }, expected: "events[0].exitCode must be an integer" },
            { name: "run.ended usage not an object", body: { events: [event(0, { kind: "run.ended", exitCode: 0, outcome: "failed", usage: 3 })] }, expected: "events[0].usage must be an object" },
            { name: "field of another kind", body: { events: [event(0, { kind: "text", text: "x", name: "Read" })] }, expected: "Unknown field: events[0].name" },
            { name: "seq not increasing within a run", body: { events: [event(3), event(3)] }, expected: "events[1].seq must be greater than 3 (previous seq of run run-1 in this batch)" },
            { name: "event over 32 KB", body: { events: [event(0, { kind: "text", text: "x".repeat(33 * 1024) })] }, expected: "events[0] is larger than 32 KB" },
            { name: "batch over 512 KB", body: { events: Array.from({ length: 20 }, (_, i) => event(i, { kind: "text", text: "x".repeat(30 * 1024) })) }, expected: "request body is larger than 512 KB" },
        ];

        for (const c of cases) {

            it(c.name, () => {

                const problems = problemsOf(c.body);

                assert.ok(problems.startsWith("400 Invalid request: "), problems);
                assert.ok(problems.includes(c.expected), `expected "${c.expected}" in: ${problems}`);
            });
        }
    });

    it("lists every problem in one 400", () => {

        const problems = problemsOf({ events: [event(0, { kind: "foo" }), event(1.5)] });

        assert.ok(problems.includes("events[0].kind \"foo\" is not supported"), problems);
        assert.ok(problems.includes("events[1].seq must be an integer ≥ 0"), problems);
    });
});
