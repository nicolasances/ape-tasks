import assert from "assert";
import { GitHubAPI } from "../../src/api/GitHubAPI";
import { GitHubUnavailableError } from "../../src/api/GitHubUnavailableError";
import { FakeRoute, FetchCall, rawIssue, rawRepo, routedFetch } from "./FakeGitHub";

const OWNED = [rawRepo("ape-ui"), rawRepo("ape-tasks"), rawRepo("secret", { private: true })];

const reposRoute: FakeRoute = url => url.pathname === "/users/nicolasances/repos" ? { status: 200, body: OWNED } : undefined;

function newApi(calls: FetchCall[], routes: FakeRoute[]): GitHubAPI {

    return new GitHubAPI({ tokenProvider: async () => "secret-token", owner: "nicolasances", fetchImpl: routedFetch(calls, [reposRoute, ...routes]) });
}

/** Answers the issues of a repo, page by page. */
function issuesRoute(repoName: string, pages: any[][]): FakeRoute {

    return url => url.pathname === `/repos/nicolasances/${repoName}/issues` ? { status: 200, body: pages[Number(url.searchParams.get("page") ?? 1) - 1] ?? [] } : undefined;
}

/** Answers a search by the qualifier it carries (user: or author:). */
function searchRoute(qualifier: "user" | "author", items: any[]): FakeRoute {

    return url => url.pathname === "/search/issues" && url.searchParams.get("q")!.includes(`${qualifier}:nicolasances`) ? { status: 200, body: { items } } : undefined;
}

describe("GitHubAPI.findOpenIssuesOfRepo", () => {

    it("returns the open issues with the fields ape-ui expects, including the full repo", async () => {

        const api = newApi([], [issuesRoute("ape-ui", [[rawIssue(3)]])]);

        const issues = await api.findOpenIssuesOfRepo({ repoName: "ape-ui", limit: 50 });

        assert.deepStrictEqual(issues, [{
            number: 3,
            title: "Issue 3",
            webURL: "https://github.com/nicolasances/ape-ui/issues/3",
            createdAt: "2026-12-13T08:00:00Z",
            author: "nicolasances",
            repo: { owner: "nicolasances", name: "ape-ui", description: "The ape-ui repo", cloneURL: "https://github.com/nicolasances/ape-ui.git", webURL: "https://github.com/nicolasances/ape-ui", defaultBranch: "main", pushedAt: "2026-12-20T10:00:00Z" },
            isPullRequest: false,
        }]);
    });

    it("asks for the open issues, newest first", async () => {

        const calls: FetchCall[] = [];
        const api = newApi(calls, [issuesRoute("ape-ui", [[rawIssue(3)]])]);

        await api.findOpenIssuesOfRepo({ repoName: "ape-ui", limit: 50 });

        const url = new URL(calls.find(call => call.url.includes("/issues"))!.url);
        assert.strictEqual(url.searchParams.get("state"), "open");
        assert.strictEqual(url.searchParams.get("sort"), "created");
        assert.strictEqual(url.searchParams.get("direction"), "desc");
    });

    it("leaves pull requests out", async () => {

        const api = newApi([], [issuesRoute("ape-ui", [[rawIssue(5, { pull_request: {} }), rawIssue(4), rawIssue(3, { pull_request: {} }), rawIssue(2)]])]);

        const issues = (await api.findOpenIssuesOfRepo({ repoName: "ape-ui", limit: 50 }))!;

        assert.deepStrictEqual(issues.map(issue => issue.number), [4, 2]);
    });

    it("still returns up to the limit when the newest items are mostly pull requests, reading further pages", async () => {

        const firstPage = [...Array.from({ length: 95 }, (_, index) => rawIssue(1000 - index, { pull_request: {} })), rawIssue(900), rawIssue(899), rawIssue(898), rawIssue(897), rawIssue(896)];
        const secondPage = [rawIssue(895), rawIssue(894), rawIssue(893)];
        const calls: FetchCall[] = [];
        const api = newApi(calls, [issuesRoute("ape-ui", [firstPage, secondPage])]);

        const issues = (await api.findOpenIssuesOfRepo({ repoName: "ape-ui", limit: 7 }))!;

        assert.deepStrictEqual(issues.map(issue => issue.number), [900, 899, 898, 897, 896, 895, 894]);
    });

    it("stops reading pages once the limit is reached", async () => {

        const fullPage = Array.from({ length: 100 }, (_, index) => rawIssue(500 - index));
        const calls: FetchCall[] = [];
        const api = newApi(calls, [issuesRoute("ape-ui", [fullPage, fullPage])]);

        const issues = (await api.findOpenIssuesOfRepo({ repoName: "ape-ui", limit: 10 }))!;

        assert.strictEqual(issues.length, 10);
        assert.strictEqual(calls.filter(call => call.url.includes("/issues")).length, 1);
    });

    it("stops reading pages when there are no more", async () => {

        const calls: FetchCall[] = [];
        const api = newApi(calls, [issuesRoute("ape-ui", [[rawIssue(2), rawIssue(1)]])]);

        const issues = (await api.findOpenIssuesOfRepo({ repoName: "ape-ui", limit: 50 }))!;

        assert.strictEqual(issues.length, 2);
        assert.strictEqual(calls.filter(call => call.url.includes("/issues")).length, 1);
    });

    it("returns null for an unknown repo, without asking GitHub for issues", async () => {

        const calls: FetchCall[] = [];
        const api = newApi(calls, []);

        assert.strictEqual(await api.findOpenIssuesOfRepo({ repoName: "nope", limit: 50 }), null);
        assert.ok(calls.every(call => !call.url.includes("/issues")));
    });

    it("returns null for a private repo, without asking GitHub for issues, even if the token can read it", async () => {

        const calls: FetchCall[] = [];
        const api = newApi(calls, [issuesRoute("secret", [[rawIssue(1)]])]);

        assert.strictEqual(await api.findOpenIssuesOfRepo({ repoName: "secret", limit: 50 }), null);
        assert.ok(calls.every(call => !call.url.includes("/repos/nicolasances/secret")));
    });

    it("fails with GitHubUnavailableError when GitHub fails", async () => {

        const api = newApi([], [url => url.pathname.endsWith("/issues") ? { status: 500, body: {} } : undefined]);

        await assert.rejects(api.findOpenIssuesOfRepo({ repoName: "ape-ui", limit: 50 }), GitHubUnavailableError);
    });
});

describe("GitHubAPI.findLatestIssues", () => {

    it("asks for public open issues in the owner's repos, and for those the owner created", async () => {

        const calls: FetchCall[] = [];
        const api = newApi(calls, [searchRoute("user", []), searchRoute("author", [])]);

        await api.findLatestIssues(10);

        const queries = calls.filter(call => call.url.includes("/search/issues")).map(call => new URL(call.url).searchParams.get("q"));
        assert.deepStrictEqual(queries.sort(), ["is:issue is:open is:public author:nicolasances", "is:issue is:open is:public user:nicolasances"]);
        assert.ok(calls.filter(call => call.url.includes("/search/issues")).every(call => new URL(call.url).searchParams.get("sort") === "created"));
    });

    it("merges the two searches, newest first, up to the limit", async () => {

        const api = newApi([], [searchRoute("user", [rawIssue(5), rawIssue(2)]), searchRoute("author", [rawIssue(4), rawIssue(3)])]);

        const issues = await api.findLatestIssues(3);

        assert.deepStrictEqual(issues.map(issue => issue.number), [5, 4, 3]);
    });

    it("lists an issue that matches both searches once", async () => {

        const api = newApi([], [searchRoute("user", [rawIssue(5), rawIssue(2)]), searchRoute("author", [rawIssue(5), rawIssue(1)])]);

        const issues = await api.findLatestIssues(10);

        assert.deepStrictEqual(issues.map(issue => issue.number), [5, 2, 1]);
    });

    it("takes the repo from the list of repos, without reading it again", async () => {

        const calls: FetchCall[] = [];
        const api = newApi(calls, [searchRoute("user", [rawIssue(5)]), searchRoute("author", [])]);

        const [issue] = await api.findLatestIssues(10);

        assert.strictEqual(issue.repo.name, "ape-ui");
        assert.ok(calls.every(call => !call.url.startsWith("https://api.github.com/repos/")));
    });

    it("reads a repo of someone else once, for all its issues", async () => {

        const foreign = { repository_url: "https://api.github.com/repos/someone/lib" };
        const calls: FetchCall[] = [];
        const foreignRepo: FakeRoute = url => url.pathname === "/repos/someone/lib" ? { status: 200, body: rawRepo("lib", { owner: { login: "someone" } }) } : undefined;
        const api = newApi(calls, [foreignRepo, searchRoute("user", []), searchRoute("author", [rawIssue(5, foreign), rawIssue(4, foreign)])]);

        const issues = await api.findLatestIssues(10);

        assert.deepStrictEqual(issues.map(issue => issue.repo.owner), ["someone", "someone"]);
        assert.strictEqual(calls.filter(call => call.url.endsWith("/repos/someone/lib")).length, 1);
    });

    it("leaves out an issue whose repo of someone else is private or not found", async () => {

        const foreign = { repository_url: "https://api.github.com/repos/someone/lib" };
        const hidden: FakeRoute = url => url.pathname === "/repos/someone/lib" ? { status: 404, body: {} } : undefined;
        const api = newApi([], [hidden, searchRoute("user", [rawIssue(2)]), searchRoute("author", [rawIssue(5, foreign)])]);

        const issues = await api.findLatestIssues(10);

        assert.deepStrictEqual(issues.map(issue => issue.number), [2]);
    });

    it("leaves out an issue whose repo of someone else is marked private", async () => {

        const foreign = { repository_url: "https://api.github.com/repos/someone/lib" };
        const privateRepo: FakeRoute = url => url.pathname === "/repos/someone/lib" ? { status: 200, body: rawRepo("lib", { owner: { login: "someone" }, private: true }) } : undefined;
        const api = newApi([], [privateRepo, searchRoute("user", []), searchRoute("author", [rawIssue(5, foreign)])]);

        assert.deepStrictEqual(await api.findLatestIssues(10), []);
    });

    it("leaves out an issue in a private repo of the owner", async () => {

        const inPrivate = { repository_url: "https://api.github.com/repos/nicolasances/secret" };
        const api = newApi([], [searchRoute("user", [rawIssue(5, inPrivate), rawIssue(4)]), searchRoute("author", [])]);

        const issues = await api.findLatestIssues(10);

        assert.deepStrictEqual(issues.map(issue => issue.number), [4]);
    });

    it("fails with GitHubUnavailableError when a search fails", async () => {

        const api = newApi([], [searchRoute("user", []), url => url.pathname === "/search/issues" ? { status: 403, body: {} } : undefined]);

        await assert.rejects(api.findLatestIssues(10), GitHubUnavailableError);
    });
});
