import { Request } from "express";
import { TotoControllerConfig, TotoMessageBus } from "totoms";
import { GitHubAPI } from "../../src/api/GitHubAPI";
import { GitHubUnavailableError } from "../../src/api/GitHubUnavailableError";

/**
 * Builds a GitHub client whose methods are the given ones. Any other method fails the test.
 */
export function fakeGitHubAPI(methods: { [name: string]: (...args: any[]) => Promise<any> }): GitHubAPI {

    return methods as unknown as GitHubAPI;
}

export function failingGitHubAPI(): GitHubAPI {

    const fail = async () => { throw new GitHubUnavailableError({ message: "GitHub answered 500 for something, token ghp_secret-token" }); };

    return fakeGitHubAPI({ findRecentRepos: fail, searchRepos: fail, findRepo: fail, findOpenIssuesOfRepo: fail, findLatestIssues: fail });
}

export const noBus = {} as TotoMessageBus;
export const noConfig = {} as TotoControllerConfig;

export function httpRequest({ query, params }: { query?: any; params?: any }): Request {

    return { query: query ?? {}, params: params ?? {} } as unknown as Request;
}
