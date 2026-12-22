import { GitHubRepo } from "../model/GitHubRepo";
import { GitHubRepoIssue } from "../model/GitHubRepoIssue";
import { GitHubIssue } from "../util/GitHubIssueURL";
import { TimedCache } from "../util/TimedCache";
import { GitHubUnavailableError } from "./GitHubUnavailableError";

const GITHUB_API_URL = "https://api.github.com";        // The only host the token is ever sent to.
const DEFAULT_TIMEOUT_MS = 2000;                        // How long a request may take before it is given up.
const REPOS_CACHE_TTL_MS = 60_000;                      // How long the list of repos is kept before it is read again.
const PAGE_SIZE = 100;                                  // The largest page GitHub gives.

/**
 * The part of the fetch API this client uses. Node's global fetch satisfies it.
 */
export type HttpFetch = (url: string, init: { headers: { [name: string]: string }; signal: AbortSignal; redirect: "error" }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

/**
 * Client for the GitHub REST API. The only place in ape-tasks that talks to GitHub.
 *
 * It only ever returns PUBLIC repos of the owner and their issues, whatever the token can read.
 * Failures are reported as GitHubUnavailableError.
 */
export class GitHubAPI {

    private tokenProvider: () => Promise<string>;       // Reads the GitHub token. Called on every request, so the token is never kept.
    private owner: string;                              // The GitHub user whose repos are served.
    private fetchImpl: HttpFetch;                       // The HTTP client.
    private timeoutMs: number;                          // Request timeout.
    private reposCache: TimedCache<GitHubRepo[]>;       // The public repos of the owner, most recently pushed first.

    /**
     * @param {GitHubAPIInput} input - where to read the token from, whose repos to serve and, for tests, the HTTP client, the timeout and the clock
     */
    constructor({ tokenProvider, owner, fetchImpl, timeoutMs, clock }: GitHubAPIInput) {

        this.tokenProvider = tokenProvider;
        this.owner = owner;
        this.fetchImpl = fetchImpl ?? (globalThis as any).fetch;
        this.timeoutMs = timeoutMs ?? DEFAULT_TIMEOUT_MS;
        this.reposCache = new TimedCache<GitHubRepo[]>({ ttlMs: REPOS_CACHE_TTL_MS, clock });
    }

    /**
     * Reads the title of an issue.
     *
     * Fails if the token can't be read, the request fails or times out, GitHub answers with an error status, or the answer has no title.
     * Errors never contain the token.
     *
     * @param {GitHubIssue} issue - the issue
     *
     * @returns {Promise<string>} the title of the issue
     */
    async findIssueTitle(issue: GitHubIssue): Promise<string> {

        const description = `issue ${issue.owner}/${issue.repo}#${issue.issueNumber}`;
        const body = await this.getJson({ path: `/repos/${encodeURIComponent(issue.owner)}/${encodeURIComponent(issue.repo)}/issues/${issue.issueNumber}`, description });

        if (typeof body?.title !== "string") throw new GitHubUnavailableError({ message: `GitHub's answer for ${description} has no title` });

        return body.title;
    }

    /**
     * Finds the public repos most recently pushed to.
     *
     * @param {number} limit - how many repos at most
     *
     * @returns {Promise<GitHubRepo[]>} the repos, most recently pushed first
     */
    async findRecentRepos(limit: number): Promise<GitHubRepo[]> {

        return (await this.listPublicRepos()).slice(0, limit);
    }

    /**
     * Finds the public repos whose name contains a text, in any position, ignoring case.
     *
     * @param {SearchReposInput} input - the text and how many repos at most
     *
     * @returns {Promise<GitHubRepo[]>} the repos, most recently pushed first
     */
    async searchRepos({ text, limit }: SearchReposInput): Promise<GitHubRepo[]> {

        const lowerCaseText = text.toLowerCase();

        return (await this.listPublicRepos()).filter(repo => repo.name.toLowerCase().includes(lowerCaseText)).slice(0, limit);
    }

    /**
     * Finds a public repo by its exact name.
     *
     * @param {string} name - the name of the repo, without the owner
     *
     * @returns {Promise<GitHubRepo | null>} the repo, or null if there is no such public repo. A private repo is treated as unknown.
     */
    async findRepo(name: string): Promise<GitHubRepo | null> {

        return (await this.listPublicRepos()).find(repo => repo.name === name) ?? null;
    }

    /**
     * Finds the open issues of a public repo of the owner. Pull requests are not issues here and are left out.
     *
     * Rules:
     * - the repo is checked against the list of public repos first: an unknown and a private repo are both "not found", and no issue of them is ever read.
     * - GitHub lists pull requests among the issues, so they are dropped before the limit is applied, and further pages are read until the limit is reached or there are no more.
     *
     * @param {FindOpenIssuesOfRepoInput} input - the name of the repo and how many issues at most
     *
     * @returns {Promise<GitHubRepoIssue[] | null>} the issues, newest first, or null if there is no such public repo
     */
    async findOpenIssuesOfRepo({ repoName, limit }: FindOpenIssuesOfRepoInput): Promise<GitHubRepoIssue[] | null> {

        const repo = await this.findRepo(repoName);

        if (!repo) return null;

        const issues: GitHubRepoIssue[] = [];

        for (let page = 1; ; page++) {

            const path = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues?state=open&sort=created&direction=desc&per_page=${PAGE_SIZE}&page=${page}`;
            const items = await this.getJson({ path, description: `the issues of ${repo.owner}/${repo.name}` });

            if (!Array.isArray(items)) throw new GitHubUnavailableError({ message: `GitHub's answer for the issues of ${repo.owner}/${repo.name} is not a list` });

            issues.push(...items.filter(item => !item.pull_request).map(item => toIssue(item, repo)));

            if (issues.length >= limit || items.length < PAGE_SIZE) return issues.slice(0, limit);
        }
    }

    /**
     * Finds the newest open issues that are in the owner's repos or were created by the owner. Only public repos count.
     *
     * Rules:
     * - two searches (issues in the owner's repos, issues created by the owner), both restricted to public repos.
     * - merged, an issue found by both appears once, newest first, then the limit is applied.
     * - the repo of each issue comes from the list of public repos, or is read from GitHub when it belongs to someone else.
     * - an issue whose repo is private or can't be found is left out.
     *
     * @param {number} limit - how many issues at most
     *
     * @returns {Promise<GitHubRepoIssue[]>} the issues, newest first
     */
    async findLatestIssues(limit: number): Promise<GitHubRepoIssue[]> {

        const [inOwnedRepos, createdByOwner] = await Promise.all([this.searchOpenPublicIssues({ qualifier: `user:${this.owner}`, limit }), this.searchOpenPublicIssues({ qualifier: `author:${this.owner}`, limit })]);

        const newestIssues = newestFirst(withoutDuplicates([...inOwnedRepos, ...createdByOwner])).slice(0, limit);
        const repos = await this.findReposOf(newestIssues);

        return newestIssues.flatMap(item => {

            const repo = repos.get(repoKeyOf(item));

            return repo ? [toIssue(item, repo)] : [];
        });
    }

    /**
     * Searches the open issues of public repos that match a qualifier, newest first.
     *
     * @param {SearchIssuesInput} input - the search qualifier (user: or author:) and how many issues at most
     *
     * @returns {Promise<any[]>} the issues as GitHub answers them
     */
    private async searchOpenPublicIssues({ qualifier, limit }: SearchIssuesInput): Promise<any[]> {

        const query = encodeURIComponent(`is:issue is:open is:public ${qualifier}`);
        const result = await this.getJson({ path: `/search/issues?q=${query}&sort=created&order=desc&per_page=${limit}`, description: `the issues matching ${qualifier}` });

        if (!Array.isArray(result?.items)) throw new GitHubUnavailableError({ message: `GitHub's answer for the issues matching ${qualifier} has no items` });

        return result.items;
    }

    /**
     * Finds the public repos that issues belong to. Reads each repo of someone else once.
     *
     * @param {any[]} items - issues as GitHub answers them
     *
     * @returns {Promise<Map<string, GitHubRepo | null>>} the repos by "owner/name" (lower case). null for a repo that is private or can't be found.
     */
    private async findReposOf(items: any[]): Promise<Map<string, GitHubRepo | null>> {

        const repoKeys = [...new Set(items.map(repoKeyOf))];
        const repos = await Promise.all(repoKeys.map(repoKey => this.findRepoByKey(repoKey)));

        return new Map(repoKeys.map((repoKey, index) => [repoKey, repos[index]]));
    }

    /**
     * Finds a public repo by "owner/name" (lower case). The owner's repos come from the list of public repos, others are read from GitHub.
     *
     * @param {string} repoKey - "owner/name", lower case
     *
     * @returns {Promise<GitHubRepo | null>} the repo, or null if it is private or can't be found
     */
    private async findRepoByKey(repoKey: string): Promise<GitHubRepo | null> {

        const [repoOwner, repoName] = repoKey.split("/");

        if (repoOwner === this.owner.toLowerCase()) return (await this.listPublicRepos()).find(repo => repo.name.toLowerCase() === repoName) ?? null;

        try {

            const raw = await this.getJson({ path: `/repos/${encodeURIComponent(repoOwner)}/${encodeURIComponent(repoName)}`, description: `the repo ${repoKey}` });

            return raw.private === true ? null : toRepo(raw);

        } catch (error) {

            if (error instanceof GitHubUnavailableError && error.status === 404) return null;

            throw error;
        }
    }

    /**
     * Lists the public repos of the owner, most recently pushed first. Kept in memory for about a minute and shared by all callers.
     *
     * Rules:
     * - uses the endpoint that lists the PUBLIC repos of a user, never the one that lists what the token can read.
     * - repos marked private are dropped anyway.
     *
     * @returns {Promise<GitHubRepo[]>} the repos
     */
    private async listPublicRepos(): Promise<GitHubRepo[]> {

        return this.reposCache.get(() => this.loadPublicRepos());
    }

    /**
     * Reads all the pages of the owner's public repos.
     *
     * @returns {Promise<GitHubRepo[]>} the repos, most recently pushed first
     */
    private async loadPublicRepos(): Promise<GitHubRepo[]> {

        const repos: GitHubRepo[] = [];

        for (let page = 1; ; page++) {

            const path = `/users/${encodeURIComponent(this.owner)}/repos?type=owner&sort=pushed&direction=desc&per_page=${PAGE_SIZE}&page=${page}`;
            const items = await this.getJson({ path, description: `the repos of ${this.owner}` });

            if (!Array.isArray(items)) throw new GitHubUnavailableError({ message: `GitHub's answer for the repos of ${this.owner} is not a list` });

            repos.push(...items.filter(item => item.private !== true).map(toRepo));

            if (items.length < PAGE_SIZE) return repos;
        }
    }

    /**
     * Makes an authenticated GET request and returns the JSON answer.
     *
     * @param {GetJsonInput} input - the path (with query) on api.github.com and what is being read, for error messages
     *
     * @returns {Promise<any>} the parsed answer
     */
    private async getJson({ path, description }: GetJsonInput): Promise<any> {

        const token = await this.tokenProvider();

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);

        try {

            const response = await this.fetchImpl(`${GITHUB_API_URL}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" }, signal: controller.signal, redirect: "error" });

            if (!response.ok) throw new GitHubUnavailableError({ message: `GitHub answered ${response.status} for ${description}`, status: response.status });

            return await response.json();

        } catch (error) {

            if (error instanceof GitHubUnavailableError) throw error;

            throw new GitHubUnavailableError({ message: `The request to GitHub for ${description} failed: ${(error as Error).message}`, cause: error });

        } finally {

            clearTimeout(timer);
        }
    }
}

/**
 * Builds a GitHubRepo from GitHub's representation of a repo.
 *
 * @param {any} raw - the repo as GitHub answers it
 *
 * @returns {GitHubRepo} the repo
 */
function toRepo(raw: any): GitHubRepo {

    return {
        owner: raw.owner.login,
        name: raw.name,
        ...(raw.description && { description: raw.description }),
        cloneURL: raw.clone_url,
        webURL: raw.html_url,
        defaultBranch: raw.default_branch,
        pushedAt: raw.pushed_at,
    };
}

/**
 * Builds a GitHubRepoIssue from GitHub's representation of an issue.
 *
 * @param {any} raw - the issue as GitHub answers it
 * @param {GitHubRepo} repo - the repo the issue belongs to
 *
 * @returns {GitHubRepoIssue} the issue
 */
function toIssue(raw: any, repo: GitHubRepo): GitHubRepoIssue {

    return { number: raw.number, title: raw.title, webURL: raw.html_url, createdAt: raw.created_at, author: raw.user.login, repo, isPullRequest: false };
}

/**
 * @param {any} item - an issue as the search answers it, which carries the URL of its repo in the API (.../repos/{owner}/{name})
 *
 * @returns {string} "owner/name" of its repo, lower case
 */
function repoKeyOf(item: any): string {

    return String(item.repository_url).split("/").slice(-2).join("/").toLowerCase();
}

/**
 * @param {any[]} items - issues as GitHub answers them
 *
 * @returns {any[]} the same issues, once each (by URL)
 */
function withoutDuplicates(items: any[]): any[] {

    return [...new Map(items.map(item => [item.html_url, item])).values()];
}

/**
 * @param {any[]} items - issues as GitHub answers them
 *
 * @returns {any[]} the same issues, newest first
 */
function newestFirst(items: any[]): any[] {

    return [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

interface GitHubAPIInput {
    tokenProvider: () => Promise<string>;       // Reads the GitHub token.
    owner: string;                              // The GitHub user whose repos are served.
    fetchImpl?: HttpFetch;                      // The HTTP client. Defaults to the global fetch.
    timeoutMs?: number;                         // Request timeout in milliseconds. Defaults to 2000.
    clock?: () => number;                       // Current time in milliseconds, for the cache. Defaults to Date.now.
}

interface SearchReposInput {
    text: string;                               // The text the name must contain.
    limit: number;                              // How many repos at most.
}

interface GetJsonInput {
    path: string;                               // The path and query, starting with a slash, on api.github.com.
    description: string;                        // What is being read, for error messages.
}

interface FindOpenIssuesOfRepoInput {
    repoName: string;                           // The name of the repo, without the owner.
    limit: number;                              // How many issues at most.
}

interface SearchIssuesInput {
    qualifier: string;                          // The search qualifier: user:{owner} or author:{owner}.
    limit: number;                              // How many issues at most.
}
