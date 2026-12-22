import Redis from 'ioredis';
import { APIOptions, TotoControllerConfig } from 'totoms';
import { GitHubAPI } from './api/GitHubAPI';

export class ControllerConfig extends TotoControllerConfig {

    private static redisClient: Promise<Redis> | null = null;      // The Valkey client, shared by the whole service. Created on first use.
    private static githubAPI: GitHubAPI | null = null;             // The GitHub client, shared by the whole service so that its cache of repos is shared too. Created on first use.

    /**
     * The secrets holding the MongoDB credentials (nicolasances/toto-terra#62).
     */
    getMongoSecretNames(): { userSecretName: string; pwdSecretName: string; } | null {
        return {
            userSecretName: "ape-tasks-mongo-user",
            pwdSecretName: "ape-tasks-mongo-pswd",
        };
    }

    /**
     * @returns {string} the name of the MongoDB database of the service
     */
    getDBName(): string {
        return "apetasks";
    }

    /**
     * @returns {string} the name of the collection holding the task records
     */
    getTasksCollectionName(): string {
        return "tasks";
    }

    /**
     * @returns {Promise<string>} the GitHub token, read from the secret coding-agent-gh-token. Only ever to be sent to api.github.com.
     */
    async getGitHubToken(): Promise<string> {

        return this.secretsManager.getSecret("coding-agent-gh-token");
    }

    /**
     * @returns {string} the GitHub user whose public repos and issues the service serves
     */
    getGitHubOwner(): string {
        return "nicolasances";
    }

    /**
     * Returns the GitHub client, creating it on first use.
     *
     * It is shared by the whole service, so that all the endpoints use the same cache of repos.
     *
     * @returns {GitHubAPI} the GitHub client
     */
    getGitHubAPI(): GitHubAPI {

        if (!ControllerConfig.githubAPI) ControllerConfig.githubAPI = new GitHubAPI({ tokenProvider: () => this.getGitHubToken(), owner: this.getGitHubOwner() });

        return ControllerConfig.githubAPI;
    }

    /**
     * Returns the Valkey client, connecting it on first use.
     *
     * Rules:
     * - host and port come from REDIS_HOST / REDIS_PORT (ape-tasks-config, nicolasances/toto-terra-gke#21), the password from the secret ape-tasks-redis-password (nicolasances/toto-terra#71).
     * - created lazily, not in load(), so that a missing or unreachable Valkey only fails the endpoints that use it.
     * - commands fail at once while the connection is down (no offline queue), so callers answer 500 instead of hanging. The client reconnects by itself.
     * - if the first connection fails, the client is dropped and the next call tries again.
     *
     * @returns {Promise<Redis>} the connected client
     */
    async getRedisClient(): Promise<Redis> {

        if (!ControllerConfig.redisClient) {

            ControllerConfig.redisClient = this.connectRedis();

            ControllerConfig.redisClient.catch(() => { ControllerConfig.redisClient = null; });
        }

        return ControllerConfig.redisClient;
    }

    /**
     * Creates and connects a Valkey client.
     *
     * @returns {Promise<Redis>} the connected client
     */
    private async connectRedis(): Promise<Redis> {

        const host = process.env.REDIS_HOST;
        const port = Number(process.env.REDIS_PORT ?? 6379);

        if (!host) throw new Error("No Valkey host: is the REDIS_HOST environment variable set?");

        const password = await this.secretsManager.getSecret("ape-tasks-redis-password");

        const client = new Redis({ host, port, password, lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1 });

        client.on("error", (error) => console.error(`Valkey client error: ${error.message}`));

        try {

            await client.connect();

        } catch (error) {

            client.disconnect();

            throw error;
        }

        return client;
    }

    getProps(): APIOptions {
        return {}
    }

}
