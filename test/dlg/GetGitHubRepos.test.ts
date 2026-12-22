import assert from "assert";
import { GetGitHubRepos } from "../../src/dlg/GetGitHubRepos";
import { failingGitHubAPI, fakeGitHubAPI, httpRequest, noBus, noConfig } from "./GitHubProxyFakes";

const repo = { owner: "nicolasances", name: "toto-terra", cloneURL: "c", webURL: "w", defaultBranch: "main", pushedAt: "2026-12-20T10:00:00Z" };

function newDelegate(methods: any = {}): GetGitHubRepos {

    return new GetGitHubRepos(noBus, noConfig, { githubAPI: fakeGitHubAPI(methods) });
}

describe("GetGitHubRepos.parseRequest", () => {

    const parse = (query: any) => newDelegate().parseRequest(httpRequest({ query }));

    it("defaults to 6 repos without a name", () => {

        assert.deepStrictEqual(parse({}), { name: undefined, limit: 6 });
    });

    it("defaults to 8 repos with a name", () => {

        assert.deepStrictEqual(parse({ name: "erra" }), { name: "erra", limit: 8 });
    });

    it("trims the name", () => {

        assert.strictEqual(parse({ name: "  erra  " }).name, "erra");
    });

    it("takes the limit when there is one", () => {

        assert.strictEqual(parse({ limit: "20" }).limit, 20);
    });

    it("refuses an empty name", () => {

        assert.throws(() => parse({ name: " " }), (error: any) => error.code === 400 && /name must not be empty/.test(error.message));
    });

    it("reports all the problems in one 400", () => {

        assert.throws(() => parse({ name: "", limit: "0" }), (error: any) => error.code === 400 && /name must not be empty/.test(error.message) && /limit must be an integer from 1 to 100/.test(error.message));
    });
});

describe("GetGitHubRepos.do", () => {

    it("answers the recent repos when there is no name", async () => {

        const calls: number[] = [];
        const delegate = newDelegate({ findRecentRepos: async (limit: number) => { calls.push(limit); return [repo]; } });

        const response = await delegate.do({ limit: 6 });

        assert.deepStrictEqual(response, { repos: [repo] });
        assert.deepStrictEqual(calls, [6]);
    });

    it("searches by name when there is one", async () => {

        const calls: any[] = [];
        const delegate = newDelegate({ searchRepos: async (input: any) => { calls.push(input); return [repo]; } });

        const response = await delegate.do({ name: "erra", limit: 8 });

        assert.deepStrictEqual(response, { repos: [repo] });
        assert.deepStrictEqual(calls, [{ text: "erra", limit: 8 }]);
    });

    it("answers 502 with a generic message, without the token, when GitHub fails", async () => {

        const delegate = new GetGitHubRepos(noBus, noConfig, { githubAPI: failingGitHubAPI() });

        await assert.rejects(delegate.do({ limit: 6 }), (error: any) => error.code === 502 && !/token|ghp_/.test(error.message));
    });
});
