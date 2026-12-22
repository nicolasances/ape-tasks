import { TotoControllerConfig, TotoDelegate, TotoMessageBus, TotoRequest, ValidationError } from "totoms";
import { GitHubAPI } from "../api/GitHubAPI";
import { GitHubUnavailableError } from "../api/GitHubUnavailableError";
import { ControllerConfig } from "../Config";

/**
 * Base of the delegates of the GitHub proxy (docs/features/github-proxy.md).
 *
 * It owns what they share: the GitHub client, and the answer when GitHub fails.
 */
export abstract class GitHubProxyDelegate<Req extends TotoRequest, Res> extends TotoDelegate<Req, Res> {

    private githubAPI?: GitHubAPI;      // Client for GitHub. The one shared by the service unless one is injected.

    /**
     * The constructor signature is dictated by totoms, which instantiates delegates with (messageBus, config).
     *
     * @param {TotoMessageBus} messageBus - the totoms message bus (unused)
     * @param {TotoControllerConfig} config - the service configuration
     * @param {GitHubProxyDependencies} dependencies - optional collaborators, for tests. Default to real ones.
     */
    constructor(messageBus: TotoMessageBus, config: TotoControllerConfig, dependencies?: GitHubProxyDependencies) {

        super(messageBus, config);

        this.githubAPI = dependencies?.githubAPI;
    }

    /**
     * Calls GitHub, turning a GitHub failure into a 502 with a generic message. The detail is logged, and never contains the token.
     *
     * @param {(api: GitHubAPI) => Promise<T>} call - what to ask the GitHub client
     *
     * @returns {Promise<T>} what the call returns
     */
    protected async callGitHub<T>(call: (api: GitHubAPI) => Promise<T>): Promise<T> {

        try {

            return await call(this.githubAPI ?? (this.config as ControllerConfig).getGitHubAPI());

        } catch (error) {

            if (!(error instanceof GitHubUnavailableError)) throw error;

            console.error(`GitHub failure: ${error.message}`);

            throw new ValidationError(502, "GitHub is not available, try again later");
        }
    }
}

export interface GitHubProxyDependencies {
    githubAPI?: GitHubAPI;      // Client for GitHub. Defaults to the one shared by the service.
}
