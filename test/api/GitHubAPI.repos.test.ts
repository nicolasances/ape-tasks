import assert from "assert";
import { GitHubAPI } from "../../src/api/GitHubAPI";
import { GitHubUnavailableError } from "../../src/api/GitHubUnavailableError";
import { FetchCall, rawRepo, routedFetch } from "./FakeGitHub";

const REPOS_PATH = "/users/nicolasances/repos";

function newApi(calls: FetchCall[], pages: any[][], options: any = {}): GitHubAPI {

    const route = (url: URL) => url.pathname === REPOS_PATH ? { status: 200, body: pages[Number(url.searchParams.get("page") ?? 1) - 1] ?? [] } : undefined;

    return new GitHubAPI({ tokenProvider: async () => "secret-token", owner: "nicolasances", fetchImpl: routedFetch(calls, [route]), ...options });
}

describe("GitHubAPI repos", () => {

    describe("findRecentRepos", () => {

        it("returns the repos in the order GitHub lists them (most recently pushed first), up to the limit", async () => {

            const api = newApi([], [[rawRepo("a"), rawRepo("b"), rawRepo("c")]]);

            const repos = await api.findRecentRepos(2);

            assert.deepStrictEqual(repos.map(repo => repo.name), ["a", "b"]);
        });

        it("maps the fields ape-ui expects", async () => {

            const api = newApi([], [[rawRepo("ape-ui")]]);

            const [repo] = await api.findRecentRepos(1);

            assert.deepStrictEqual(repo, {
                owner: "nicolasances",
                name: "ape-ui",
                description: "The ape-ui repo",
                cloneURL: "https://github.com/nicolasances/ape-ui.git",
                webURL: "https://github.com/nicolasances/ape-ui",
                defaultBranch: "main",
                pushedAt: "2026-12-20T10:00:00Z",
            });
        });

        it("leaves the description out when there is none", async () => {

            const api = newApi([], [[rawRepo("a", { description: null }), rawRepo("b", { description: "" })]]);

            const repos = await api.findRecentRepos(2);

            assert.ok(repos.every(repo => !("description" in repo)));
        });

        it("asks GitHub for the public repos of the owner, most recently pushed first, and not for the repos of the token's user", async () => {

            const calls: FetchCall[] = [];
            const api = newApi(calls, [[rawRepo("a")]]);

            await api.findRecentRepos(1);

            const url = new URL(calls[0].url);
            assert.strictEqual(url.origin + url.pathname, "https://api.github.com/users/nicolasances/repos");
            assert.strictEqual(url.searchParams.get("sort"), "pushed");
            assert.strictEqual(url.searchParams.get("direction"), "desc");
            assert.strictEqual(url.searchParams.get("per_page"), "100");
            assert.ok(calls.every(call => !call.url.includes("/user/repos")));
        });

        it("reads all the pages", async () => {

            const fullPage = Array.from({ length: 100 }, (_, index) => rawRepo(`repo-${index}`));
            const calls: FetchCall[] = [];
            const api = newApi(calls, [fullPage, [rawRepo("last")]]);

            const repos = await api.findRecentRepos(100);
            const everything = await api.searchRepos({ text: "last", limit: 8 });

            assert.strictEqual(calls.length, 2);
            assert.strictEqual(repos.length, 100);
            assert.deepStrictEqual(everything.map(repo => repo.name), ["last"]);
        });

        it("never returns a private repo, even if GitHub lists it", async () => {

            const api = newApi([], [[rawRepo("secret", { private: true }), rawRepo("open")]]);

            const repos = await api.findRecentRepos(10);

            assert.deepStrictEqual(repos.map(repo => repo.name), ["open"]);
        });
    });

    describe("searchRepos", () => {

        it("finds repos whose name contains the text in any position, ignoring case", async () => {

            const api = newApi([], [[rawRepo("toto-terra"), rawRepo("ape-ui"), rawRepo("Terrarium")]]);

            const repos = await api.searchRepos({ text: "ERRA", limit: 8 });

            assert.deepStrictEqual(repos.map(repo => repo.name), ["toto-terra", "Terrarium"]);
        });

        it("returns at most the limit", async () => {

            const api = newApi([], [[rawRepo("ape-1"), rawRepo("ape-2"), rawRepo("ape-3")]]);

            const repos = await api.searchRepos({ text: "ape", limit: 2 });

            assert.strictEqual(repos.length, 2);
        });

        it("does not match on the description", async () => {

            const api = newApi([], [[rawRepo("ape-ui", { description: "terra" })]]);

            const repos = await api.searchRepos({ text: "terra", limit: 8 });

            assert.deepStrictEqual(repos, []);
        });
    });

    describe("findRepo", () => {

        it("returns the repo with that exact name", async () => {

            const api = newApi([], [[rawRepo("ape-ui"), rawRepo("ape-ui-kit")]]);

            const repo = await api.findRepo("ape-ui");

            assert.strictEqual(repo?.name, "ape-ui");
        });

        it("returns null for an unknown repo", async () => {

            const api = newApi([], [[rawRepo("ape-ui")]]);

            assert.strictEqual(await api.findRepo("nope"), null);
        });

        it("returns null for a private repo, exactly like an unknown one", async () => {

            const api = newApi([], [[rawRepo("secret", { private: true })]]);

            assert.strictEqual(await api.findRepo("secret"), null);
        });
    });

    describe("the list of repos", () => {

        it("is loaded once for several calls within the cache time", async () => {

            const calls: FetchCall[] = [];
            const api = newApi(calls, [[rawRepo("ape-ui")]]);

            await api.findRecentRepos(6);
            await api.searchRepos({ text: "ape", limit: 8 });
            await api.findRepo("ape-ui");

            assert.strictEqual(calls.length, 1);
        });

        it("is loaded once for concurrent calls", async () => {

            const calls: FetchCall[] = [];
            const api = newApi(calls, [[rawRepo("ape-ui")]]);

            await Promise.all([api.findRecentRepos(6), api.findRecentRepos(6), api.findRepo("ape-ui")]);

            assert.strictEqual(calls.length, 1);
        });

        it("is loaded again after about 60 seconds", async () => {

            let now = 0;
            const calls: FetchCall[] = [];
            const api = newApi(calls, [[rawRepo("ape-ui")]], { clock: () => now });

            await api.findRecentRepos(6);
            now = 60_000;
            await api.findRecentRepos(6);

            assert.strictEqual(calls.length, 2);
        });

        it("is not cached when the load fails", async () => {

            let failing = true;
            const calls: FetchCall[] = [];
            const route = () => ({ status: failing ? 503 : 200, body: failing ? {} : [rawRepo("ape-ui")] });
            const api = new GitHubAPI({ tokenProvider: async () => "t", owner: "nicolasances", fetchImpl: routedFetch(calls, [route]) });

            await assert.rejects(api.findRecentRepos(6), GitHubUnavailableError);
            failing = false;
            const repos = await api.findRecentRepos(6);

            assert.strictEqual(repos.length, 1);
        });
    });

    describe("failures", () => {

        it("are reported as GitHubUnavailableError, without the token", async () => {

            const api = new GitHubAPI({ tokenProvider: async () => "secret-token", owner: "nicolasances", fetchImpl: routedFetch([], [() => ({ status: 500, body: {} })]) });

            await assert.rejects(api.findRecentRepos(6), (error: Error) => error instanceof GitHubUnavailableError && !error.message.includes("secret-token"));
        });

        it("include a request that fails to complete", async () => {

            const api = new GitHubAPI({ tokenProvider: async () => "secret-token", owner: "nicolasances", fetchImpl: (async () => { throw new Error("socket hang up"); }) as any });

            await assert.rejects(api.findRecentRepos(6), GitHubUnavailableError);
        });

        it("include an answer that is not a list of repos", async () => {

            const api = new GitHubAPI({ tokenProvider: async () => "t", owner: "nicolasances", fetchImpl: routedFetch([], [() => ({ status: 200, body: { message: "hi" } })]) });

            await assert.rejects(api.findRecentRepos(6), GitHubUnavailableError);
        });
    });
});
