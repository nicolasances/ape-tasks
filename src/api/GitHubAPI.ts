import { GitHubRepo } from "../model/GitHubRepo";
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
