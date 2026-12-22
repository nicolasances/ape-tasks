import assert from "assert";
import { GitHubAPI, HttpFetch } from "../../src/api/GitHubAPI";

interface FetchCall { url: string; init: any; }

/**
 * Builds a fake fetch that records its calls and answers with the given status and body.
 */
function fakeFetch(calls: FetchCall[], status: number, body: any): HttpFetch {

    return (async (url: string, init: any) => {

        calls.push({ url: String(url), init });

        return { ok: status >= 200 && status < 300, status, json: async () => body } as any;
    }) as HttpFetch;
}

describe("GitHubAPI.findIssueTitle", () => {

    const issue = { owner: "nicolasances", repo: "ape-ui", issueNumber: 3 };

    it("returns the title of the issue", async () => {

        const calls: FetchCall[] = [];
        const api = new GitHubAPI({ owner: "nicolasances", tokenProvider: async () => "secret-token", fetchImpl: fakeFetch(calls, 200, { title: "Task tiles on the dashboard" }) });

        const title = await api.findIssueTitle(issue);

        assert.strictEqual(title, "Task tiles on the dashboard");
    });

    it("sends the token only to api.github.com", async () => {

        const calls: FetchCall[] = [];
        const api = new GitHubAPI({ owner: "nicolasances", tokenProvider: async () => "secret-token", fetchImpl: fakeFetch(calls, 200, { title: "t" }) });

        await api.findIssueTitle(issue);

        assert.strictEqual(calls[0].url, "https://api.github.com/repos/nicolasances/ape-ui/issues/3");
        assert.strictEqual(calls[0].init.headers.Authorization, "Bearer secret-token");
    });

    it("fails on a 404 without leaking the token in the error", async () => {

        const api = new GitHubAPI({ owner: "nicolasances", tokenProvider: async () => "secret-token", fetchImpl: fakeFetch([], 404, {}) });

        await assert.rejects(api.findIssueTitle(issue), (error: Error) => /404/.test(error.message) && !error.message.includes("secret-token"));
    });

    it("fails when the response has no title", async () => {

        const api = new GitHubAPI({ owner: "nicolasances", tokenProvider: async () => "t", fetchImpl: fakeFetch([], 200, {}) });

        await assert.rejects(api.findIssueTitle(issue), /title/);
    });

    it("fails when the token cannot be read", async () => {

        const calls: FetchCall[] = [];
        const api = new GitHubAPI({ owner: "nicolasances", tokenProvider: async () => { throw new Error("secret not found"); }, fetchImpl: fakeFetch(calls, 200, { title: "t" }) });

        await assert.rejects(api.findIssueTitle(issue), /secret not found/);
        assert.strictEqual(calls.length, 0);
    });

    it("gives up after the timeout", async () => {

        const hangingFetch = ((url: any, init: any) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))))) as HttpFetch;
        const api = new GitHubAPI({ owner: "nicolasances", tokenProvider: async () => "t", fetchImpl: hangingFetch, timeoutMs: 20 });

        await assert.rejects(api.findIssueTitle(issue), /aborted/);
    });
});
