import assert from "assert";
import { GetGitHubRepo } from "../../src/dlg/GetGitHubRepo";
import { failingGitHubAPI, fakeGitHubAPI, httpRequest, noBus, noConfig } from "./GitHubProxyFakes";

const repo = { owner: "nicolasances", name: "ape-ui", cloneURL: "c", webURL: "w", defaultBranch: "main", pushedAt: "2026-12-20T10:00:00Z" };

describe("GetGitHubRepo", () => {

    it("reads the name from the path", () => {

        const delegate = new GetGitHubRepo(noBus, noConfig, { githubAPI: fakeGitHubAPI({}) });

        assert.deepStrictEqual(delegate.parseRequest(httpRequest({ params: { name: "ape-ui" } })), { name: "ape-ui" });
    });

    it("answers the repo", async () => {

        const delegate = new GetGitHubRepo(noBus, noConfig, { githubAPI: fakeGitHubAPI({ findRepo: async (name: string) => name === "ape-ui" ? repo : null }) });

        assert.deepStrictEqual(await delegate.do({ name: "ape-ui" }), { repo });
    });

    it("answers 404 when there is no such public repo (which is also what a private repo gets)", async () => {

        const delegate = new GetGitHubRepo(noBus, noConfig, { githubAPI: fakeGitHubAPI({ findRepo: async () => null }) });

        await assert.rejects(delegate.do({ name: "secret" }), (error: any) => error.code === 404);
    });

    it("answers 502 when GitHub fails", async () => {

        const delegate = new GetGitHubRepo(noBus, noConfig, { githubAPI: failingGitHubAPI() });

        await assert.rejects(delegate.do({ name: "ape-ui" }), (error: any) => error.code === 502);
    });
});
