const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/issues\/(\d+)$/;

/**
 * A GitHub issue, identified by its repository and number.
 */
export interface GitHubIssue {
    owner: string;              // The owner (user or organization) of the repository.
    repo: string;               // The name of the repository.
    issueNumber: number;        // The number of the issue in the repository.
}

/**
 * Parses a GitHub issue URL: https://github.com/{owner}/{repo}/issues/{number}.
 *
 * @param {string} issueURL - the URL to parse
 *
 * @returns {GitHubIssue | null} the issue, or null if the URL is not a GitHub issue URL
 */
export function parseGitHubIssueURL(issueURL: string): GitHubIssue | null {

    const match = GITHUB_ISSUE_URL.exec(issueURL);

    if (!match) return null;

    return { owner: match[1], repo: match[2], issueNumber: Number(match[3]) };
}
