import { Request } from "express";
import { UserContext, ValidationError } from "totoms";
import { GitHubRepo } from "../model/GitHubRepo";
import { GitHubProxyDelegate } from "./GitHubProxyDelegate";

/**
 * GET /github/repos/{name}: one public repo, by its exact name.
 *
 * See docs/features/github-proxy.md.
 */
export class GetGitHubRepo extends GitHubProxyDelegate<GetGitHubRepoRequest, GetGitHubRepoResponse> {

    /**
     * @param {GetGitHubRepoRequest} req - the validated request
     * @param {UserContext} userContext - the caller
     *
     * @returns {Promise<GetGitHubRepoResponse>} the repo. A private repo answers 404, like one that doesn't exist.
     */
    async do(req: GetGitHubRepoRequest, userContext?: UserContext): Promise<GetGitHubRepoResponse> {

        const repo = await this.callGitHub(api => api.findRepo(req.name));

        if (!repo) throw new ValidationError(404, `Repo ${req.name} not found`);

        return { repo };
    }

    /**
     * @param {Request} req - the HTTP request
     *
     * @returns {GetGitHubRepoRequest} the name of the repo
     */
    parseRequest(req: Request): GetGitHubRepoRequest {

        return { name: req.params.name };
    }
}

interface GetGitHubRepoRequest {
    name: string;           // The name of the repo, without the owner.
}

interface GetGitHubRepoResponse {
    repo: GitHubRepo;       // The repo.
}
