import { Request } from "express";
import { UserContext, ValidationError } from "totoms";
import { GitHubRepo } from "../model/GitHubRepo";
import { parseLimit, parseOptionalText } from "../util/QueryParams";
import { GitHubProxyDelegate } from "./GitHubProxyDelegate";

const DEFAULT_RECENT_LIMIT = 6;         // Repos returned when there is no name and no limit.
const DEFAULT_SEARCH_LIMIT = 8;         // Repos returned when there is a name and no limit.

/**
 * GET /github/repos?name={text}&limit={n}: the public repos most recently pushed to, or those whose name contains a text.
 *
 * See docs/features/github-proxy.md.
 */
export class GetGitHubRepos extends GitHubProxyDelegate<GetGitHubReposRequest, GetGitHubReposResponse> {

    /**
     * @param {GetGitHubReposRequest} req - the validated request
     * @param {UserContext} userContext - the caller
     *
     * @returns {Promise<GetGitHubReposResponse>} the repos, most recently pushed first
     */
    async do(req: GetGitHubReposRequest, userContext?: UserContext): Promise<GetGitHubReposResponse> {

        const repos = await this.callGitHub(api => req.name === undefined ? api.findRecentRepos(req.limit) : api.searchRepos({ text: req.name, limit: req.limit }));

        return { repos };
    }

    /**
     * Validates the query parameters.
     *
     * Rules:
     * - name is optional, trimmed, and refused when empty.
     * - limit is optional, an integer from 1 to 100. Defaults to 6 without name and 8 with name.
     * - all problems are reported together in one ValidationError (400).
     *
     * @param {Request} req - the HTTP request
     *
     * @returns {GetGitHubReposRequest} the request
     */
    parseRequest(req: Request): GetGitHubReposRequest {

        const problems: string[] = [];

        const name = parseOptionalText({ raw: req.query.name, parameterName: "name", problems });
        const limit = parseLimit({ raw: req.query.limit, defaultLimit: req.query.name === undefined ? DEFAULT_RECENT_LIMIT : DEFAULT_SEARCH_LIMIT, problems });

        if (problems.length > 0) throw new ValidationError(400, `Invalid request: ${problems.join("; ")}`);

        return { name, limit };
    }
}

interface GetGitHubReposRequest {
    name?: string;          // The text the repo name must contain. Absent to get the most recently pushed repos.
    limit: number;          // How many repos at most.
}

interface GetGitHubReposResponse {
    repos: GitHubRepo[];    // The repos, most recently pushed first.
}
