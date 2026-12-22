import { GitHubRepo } from "./GitHubRepo";

/**
 * An open issue of a public GitHub repository, as ape-ui's GitHubIssue expects it.
 */
export interface GitHubRepoIssue {
    number: number;                 // The number of the issue in its repo.
    title: string;                  // The title.
    webURL: string;                 // The URL of the issue's page on github.com.
    createdAt: string;              // When the issue was created, ISO 8601 UTC.
    author: string;                 // The login of the user who created the issue.
    repo: GitHubRepo;               // The repo the issue belongs to.
    isPullRequest: false;           // Always false: pull requests are never returned.
}
