import { Request } from "express";
import { UserContext, ValidationError } from "totoms";
import { GitHubRepoIssue } from "../model/GitHubRepoIssue";
import { parseLimit } from "../util/QueryParams";
import { GitHubProxyDelegate } from "./GitHubProxyDelegate";

const DEFAULT_LIMIT = 50;       // Issues returned when there is no limit.

/**
 * GET /github/repos/{name}/issues?limit={n}: the open issues of a public repo, newest first, without pull requests.
 *
 * See docs/features/github-proxy.md.
 */
export class GetGitHubRepoIssues extends GitHubProxyDelegate<GetGitHubRepoIssuesRequest, GetGitHubRepoIssuesResponse> {

    /**
     * @param {GetGitHubRepoIssuesRequest} req - the validated request
     * @param {UserContext} userContext - the caller
     *
     * @returns {Promise<GetGitHubRepoIssuesResponse>} the issues. A private repo answers 404, like one that doesn't exist.
     */
    async do(req: GetGitHubRepoIssuesRequest, userContext?: UserContext): Promise<GetGitHubRepoIssuesResponse> {

        const issues = await this.callGitHub(api => api.findOpenIssuesOfRepo({ repoName: req.name, limit: req.limit }));

        if (!issues) throw new ValidationError(404, `Repo ${req.name} not found`);

        return { issues };
    }

    /**
     * Validates the request: limit is optional, an integer from 1 to 100, 50 by default.
     *
     * @param {Request} req - the HTTP request
     *
     * @returns {GetGitHubRepoIssuesRequest} the request
     */
    parseRequest(req: Request): GetGitHubRepoIssuesRequest {

        const problems: string[] = [];

        const limit = parseLimit({ raw: req.query.limit, defaultLimit: DEFAULT_LIMIT, problems });

        if (problems.length > 0) throw new ValidationError(400, `Invalid request: ${problems.join("; ")}`);

        return { name: req.params.name, limit };
    }
}

interface GetGitHubRepoIssuesRequest {
    name: string;                       // The name of the repo, without the owner.
    limit: number;                      // How many issues at most.
}

interface GetGitHubRepoIssuesResponse {
    issues: GitHubRepoIssue[];          // The open issues, newest first.
}
