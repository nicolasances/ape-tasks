import { Request } from "express";
import { UserContext, ValidationError } from "totoms";
import { GitHubRepoIssue } from "../model/GitHubRepoIssue";
import { parseLimit } from "../util/QueryParams";
import { GitHubProxyDelegate } from "./GitHubProxyDelegate";

const DEFAULT_LIMIT = 10;       // Issues returned when there is no limit.

/**
 * GET /github/issues?limit={n}: the newest open issues in the owner's public repos or created by the owner.
 *
 * See docs/features/github-proxy.md.
 */
export class GetGitHubIssues extends GitHubProxyDelegate<GetGitHubIssuesRequest, GetGitHubIssuesResponse> {

    /**
     * @param {GetGitHubIssuesRequest} req - the validated request
     * @param {UserContext} userContext - the caller
     *
     * @returns {Promise<GetGitHubIssuesResponse>} the issues, newest first
     */
    async do(req: GetGitHubIssuesRequest, userContext?: UserContext): Promise<GetGitHubIssuesResponse> {

        const issues = await this.callGitHub(api => api.findLatestIssues(req.limit));

        return { issues };
    }

    /**
     * Validates the request: limit is optional, an integer from 1 to 100, 10 by default.
     *
     * @param {Request} req - the HTTP request
     *
     * @returns {GetGitHubIssuesRequest} the request
     */
    parseRequest(req: Request): GetGitHubIssuesRequest {

        const problems: string[] = [];

        const limit = parseLimit({ raw: req.query.limit, defaultLimit: DEFAULT_LIMIT, problems });

        if (problems.length > 0) throw new ValidationError(400, `Invalid request: ${problems.join("; ")}`);

        return { limit };
    }
}

interface GetGitHubIssuesRequest {
    limit: number;                      // How many issues at most.
}

interface GetGitHubIssuesResponse {
    issues: GitHubRepoIssue[];          // The open issues, newest first.
}
