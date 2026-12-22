import assert from "assert";
import { GetGitHubIssues } from "../../src/dlg/GetGitHubIssues";
import { GetGitHubRepoIssues } from "../../src/dlg/GetGitHubRepoIssues";
import { failingGitHubAPI, fakeGitHubAPI, httpRequest, noBus, noConfig } from "./GitHubProxyFakes";

const issue = { number: 3, title: "t", webURL: "w", createdAt: "2026-12-13T08:00:00Z", author: "nicolasances", repo: {}, isPullRequest: false };

describe("GetGitHubIssues", () => {

    const parse = (query: any) => new GetGitHubIssues(noBus, noConfig, { githubAPI: fakeGitHubAPI({}) }).parseRequest(httpRequest({ query }));

    it("defaults to 10 issues", () => {

        assert.deepStrictEqual(parse({}), { limit: 10 });
    });

    it("takes the limit", () => {

        assert.deepStrictEqual(parse({ limit: "100" }), { limit: 100 });
    });

    it("refuses an invalid limit with a 400", () => {

        assert.throws(() => parse({ limit: "101" }), (error: any) => error.code === 400 && /limit must be an integer from 1 to 100/.test(error.message));
    });

    it("answers the latest issues", async () => {

        const delegate = new GetGitHubIssues(noBus, noConfig, { githubAPI: fakeGitHubAPI({ findLatestIssues: async (limit: number) => limit === 10 ? [issue] : [] }) });

        assert.deepStrictEqual(await delegate.do({ limit: 10 }), { issues: [issue] });
    });

    it("answers 502 when GitHub fails", async () => {

        const delegate = new GetGitHubIssues(noBus, noConfig, { githubAPI: failingGitHubAPI() });

        await assert.rejects(delegate.do({ limit: 10 }), (error: any) => error.code === 502);
    });
});

describe("GetGitHubRepoIssues", () => {

    const parse = (query: any) => new GetGitHubRepoIssues(noBus, noConfig, { githubAPI: fakeGitHubAPI({}) }).parseRequest(httpRequest({ query, params: { name: "ape-ui" } }));

    it("defaults to 50 issues", () => {

        assert.deepStrictEqual(parse({}), { name: "ape-ui", limit: 50 });
    });

    it("refuses an invalid limit with a 400", () => {

        assert.throws(() => parse({ limit: "abc" }), (error: any) => error.code === 400);
    });

    it("answers the issues of the repo", async () => {

        const calls: any[] = [];
        const delegate = new GetGitHubRepoIssues(noBus, noConfig, { githubAPI: fakeGitHubAPI({ findOpenIssuesOfRepo: async (input: any) => { calls.push(input); return [issue]; } }) });

        assert.deepStrictEqual(await delegate.do({ name: "ape-ui", limit: 50 }), { issues: [issue] });
        assert.deepStrictEqual(calls, [{ repoName: "ape-ui", limit: 50 }]);
    });

    it("answers 404 when the repo is unknown or private", async () => {

        const delegate = new GetGitHubRepoIssues(noBus, noConfig, { githubAPI: fakeGitHubAPI({ findOpenIssuesOfRepo: async () => null }) });

        await assert.rejects(delegate.do({ name: "secret", limit: 50 }), (error: any) => error.code === 404);
    });

    it("answers 502 when GitHub fails", async () => {

        const delegate = new GetGitHubRepoIssues(noBus, noConfig, { githubAPI: failingGitHubAPI() });

        await assert.rejects(delegate.do({ name: "ape-ui", limit: 50 }), (error: any) => error.code === 502);
    });
});
