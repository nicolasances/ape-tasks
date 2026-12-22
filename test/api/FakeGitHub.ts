import { HttpFetch } from "../../src/api/GitHubAPI";

export interface FetchCall { url: string; init: any; }

export type FakeRoute = (url: URL) => { status: number; body: any } | undefined;

/**
 * Builds a fake fetch that records its calls and answers with the first route that matches. A request no route matches answers 500.
 */
export function routedFetch(calls: FetchCall[], routes: FakeRoute[]): HttpFetch {

    return (async (url: string, init: any) => {

        calls.push({ url: String(url), init });

        const answer = routes.map(route => route(new URL(url))).find(found => found !== undefined) ?? { status: 500, body: {} };

        return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => answer.body } as any;
    }) as HttpFetch;
}

/**
 * Builds the GitHub representation of a repo, as the REST API answers it.
 */
export function rawRepo(name: string, extra: any = {}): any {

    return {
        name,
        owner: { login: "nicolasances" },
        description: `The ${name} repo`,
        clone_url: `https://github.com/nicolasances/${name}.git`,
        html_url: `https://github.com/nicolasances/${name}`,
        default_branch: "main",
        pushed_at: "2026-12-20T10:00:00Z",
        private: false,
        ...extra,
    };
}

/**
 * Builds the GitHub representation of an issue, as the REST API answers it.
 */
export function rawIssue(number: number, extra: any = {}): any {

    return {
        number,
        title: `Issue ${number}`,
        html_url: `https://github.com/nicolasances/ape-ui/issues/${number}`,
        created_at: `2026-12-${String(10 + number).padStart(2, "0")}T08:00:00Z`,
        user: { login: "nicolasances" },
        repository_url: "https://api.github.com/repos/nicolasances/ape-ui",
        ...extra,
    };
}
