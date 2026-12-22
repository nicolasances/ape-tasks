# Feature: GitHub proxy — read repos and issues for ape-ui

![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square)

> Status: implemented (issue #21). Written 2026-12-22.
> Consumer: ape-ui's [F02 New Coding Task](https://github.com/nicolasances/ape-ui/blob/main/docs/features/F02-new-coding-task.md) (answers its OQ4).

## 1. Summary

The New coding task page of ape-ui lets the user pick a GitHub repo and one of its open issues. A GitHub token can't live in the
browser, so ape-tasks is the proxy: four read endpoints over the **public** repos of one GitHub user (`nicolasances`, `Config.getGitHubOwner()`).
The token is the existing `coding-agent-gh-token` secret, and `GitHubAPI` stays the only class that talks to GitHub.

| Endpoint | Covers | Answer |
|---|---|---|
| `GET /github/repos?name=<text>&limit=<n>` | GH1 (without `name`), GH2 (with `name`) | `{ repos: Repo[] }`, most recently pushed first |
| `GET /github/repos/{name}` | GH5 | `{ repo: Repo }`, or 404 |
| `GET /github/repos/{name}/issues?limit=<n>` | GH4 | `{ issues: Issue[] }`, newest first, or 404 if the repo is unknown |
| `GET /github/issues?limit=<n>` | GH3 | `{ issues: Issue[] }`, newest first |

Full paths have the `basePath`: `GET /apetasks/github/repos`. Auth: the standard Toto JWT, no scope, as for `GET /tasks`.

## 2. Request

- `limit` is optional, an integer from 1 to 100. Defaults: 6 for repos without `name`, 8 with `name`, 10 for latest issues, 50 for the issues of a repo.
- `name` is trimmed. An empty one is refused. It matches repo names containing the text in any position, ignoring case.
- Invalid parameters: one 400 listing every problem. A repeated parameter is invalid.

## 3. Response

- **Repo:** `owner`, `name`, `description` (left out when there is none), `cloneURL`, `webURL`, `defaultBranch`, `pushedAt`.
- **Issue:** `number`, `title`, `webURL`, `createdAt`, `author`, `repo` (a full Repo), `isPullRequest` (always `false`).
- Errors: 400 invalid parameters, 404 unknown (or private) repo, 502 when GitHub fails or times out (generic message). Success is 200.

## 4. Public repos only

The endpoints are open to any Toto user, so they only ever return **public** repos and their issues, whatever the token can read:

- repos come from `GET /users/{owner}/repos`, which lists public repos only. `GET /user/repos` is never used. A repo marked private is dropped anyway.
- the issue searches carry `is:public`.
- the name of a repo is checked against the public list before its issues are read. A private repo answers 404, exactly like one that doesn't exist.

## 5. Reading from GitHub

- **Repo list (GH1, GH2, GH5):** all the pages of `GET /users/{owner}/repos?type=owner&sort=pushed&direction=desc&per_page=100`, kept in memory for 60 seconds and shared by all requests (and all four endpoints: `ControllerConfig.getGitHubAPI()` is one shared client). Concurrent requests share one load, and a failed load is not cached. Search filters this list: GitHub's own search doesn't match in the middle of a word (`erra` doesn't find `toto-terra`) and has a low rate limit.
- **Latest issues (GH3):** two `GET /search/issues` calls sorted by creation date: `is:issue is:open is:public user:{owner}` and the same with `author:{owner}`. Merged, de-duplicated by issue URL, sorted, then limited. The repo of each issue comes from the cached list, or from `GET /repos/{owner}/{repo}` (once per repo) when it belongs to someone else. An issue whose repo is private or not found is left out.
- **Issues of a repo (GH4):** `GET /repos/{owner}/{name}/issues?state=open&sort=created&direction=desc`. GitHub also lists pull requests there: the items with a `pull_request` key are dropped **before** the limit, and further pages are read until the limit is reached or there are no more.
- **Failures:** any GitHub failure is a `GitHubUnavailableError`, answered as 502 with a generic message. The detail is logged. The token never appears in answers or logs.

## 6. Acceptance criteria

- [x] The four endpoints answer as above, with the fields ape-ui expects.
- [x] `GET /github/repos?name=erra` finds `toto-terra`.
- [x] No endpoint returns a private repo or its issues, even if the token can read them.
- [x] A repo whose newest open items are mostly pull requests still returns up to `limit` issues.
- [x] An issue that matches both latest-issues searches appears once.
- [x] Several searches within the cache time cause a single load of the repo list.
- [x] Unit tests cover the above with a fake HTTP client.

## 7. Out of scope

Switching ape-ui from its mock, private repos and per-user access checks, closed issues and pull requests, creating or editing issues, paging beyond `limit`, sharing the cache between instances (each instance keeps its own).
