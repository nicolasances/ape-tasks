import { GitHubIssue } from "../util/GitHubIssueURL";

const GITHUB_API_URL = "https://api.github.com";        // The only host the token is ever sent to.
const DEFAULT_TIMEOUT_MS = 2000;                        // How long a request may take before it is given up.

/**
 * The part of the fetch API this client uses. Node's global fetch satisfies it.
 */
export type HttpFetch = (url: string, init: { headers: { [name: string]: string }; signal: AbortSignal; redirect: "error" }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

/**
 * Client for the GitHub REST API. The only place in ape-tasks that talks to GitHub.
 */
export class GitHubAPI {

    private tokenProvider: () => Promise<string>;       // Reads the GitHub token. Called on every request, so the token is never kept.
    private fetchImpl: HttpFetch;                       // The HTTP client.
    private timeoutMs: number;                          // Request timeout.

    /**
     * @param {GitHubAPIInput} input - where to read the token from and, for tests, the HTTP client and the timeout
     */
    constructor({ tokenProvider, fetchImpl, timeoutMs }: GitHubAPIInput) {

        this.tokenProvider = tokenProvider;
        this.fetchImpl = fetchImpl ?? (globalThis as any).fetch;
        this.timeoutMs = timeoutMs ?? DEFAULT_TIMEOUT_MS;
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

        const token = await this.tokenProvider();
        const url = `${GITHUB_API_URL}/repos/${encodeURIComponent(issue.owner)}/${encodeURIComponent(issue.repo)}/issues/${issue.issueNumber}`;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);

        try {

            const response = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" }, signal: controller.signal, redirect: "error" });

            if (!response.ok) throw new Error(`GitHub answered ${response.status} for issue ${issue.owner}/${issue.repo}#${issue.issueNumber}`);

            const body = await response.json();

            if (typeof body?.title !== "string") throw new Error(`GitHub's answer for issue ${issue.owner}/${issue.repo}#${issue.issueNumber} has no title`);

            return body.title;

        } finally {

            clearTimeout(timer);
        }
    }
}

interface GitHubAPIInput {
    tokenProvider: () => Promise<string>;       // Reads the GitHub token.
    fetchImpl?: HttpFetch;                      // The HTTP client. Defaults to the global fetch.
    timeoutMs?: number;                         // Request timeout in milliseconds. Defaults to 2000.
}
