/**
 * A public GitHub repository, as ape-ui's GitHubRepo expects it.
 */
export interface GitHubRepo {
    owner: string;                  // The login of the owner.
    name: string;                   // The name of the repo, without the owner.
    description?: string;           // The description. Left out when the repo has none.
    cloneURL: string;               // The URL to clone the repo from, ending in .git.
    webURL: string;                 // The URL of the repo's page on github.com.
    defaultBranch: string;          // The default branch.
    pushedAt: string;               // When the repo was last pushed to, ISO 8601 UTC.
}
