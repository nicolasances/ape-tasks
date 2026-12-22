# Feature: `GET /tasks` — list the tasks created in a time range

![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square)

> Status: implemented (issue #19). Written 2026-12-22.
> Reads the task records written by [`POST /tasks`](./post-tasks.md) and [F02](./F02-task-status-updates.md).

## 1. Summary

The Ape dashboard (`ape-ui`, F01) shows the agent tasks created today: status, repo and issue, issue title, start time and
duration. `GET /tasks` gives it the task records for a time range. To make that possible, the task record also stores what the
task is about (`repoURL`, `issueURL`, `issueNumber`, `issueTitle`, written by `POST /tasks`) and when the latest run started and
ended (`startedAt`, `endedAt`, written by `POST /tasks/{taskId}/updates`).

Full path, with the service's `basePath`: `GET /apetasks/tasks?from=<ISO instant>&to=<ISO instant>`.

## 2. Request

| Param | Required | Rule |
|---|---|---|
| `from` | yes | ISO 8601 with a timezone (`isIsoTimestamp`). Inclusive. |
| `to` | yes | ISO 8601 with a timezone. Exclusive. |

- `from` must be before `to`, and the range at most 31 days.
- Invalid input: one 400 listing every problem. A repeated parameter is invalid.
- No pagination and no status filter.
- Auth: the standard Toto JWT, no scope (as for `GET /tasks/{taskId}/events`). Any valid user sees all tasks.

## 3. Response

```json
{
  "tasks": [
    {
      "taskId": "2026.12.22-3f9a1c7e",
      "taskType": "coding",
      "agentType": "agent-coder",
      "status": "COMPLETED",
      "repoURL": "https://github.com/nicolasances/ape-ui.git",
      "issueURL": "https://github.com/nicolasances/ape-ui/issues/3",
      "issueNumber": 3,
      "issueTitle": "Task tiles on the dashboard",
      "createdAt": "2026-12-22T09:59:40.000Z",
      "startedAt": "2026-12-22T10:30:00.000Z",
      "endedAt": "2026-12-22T10:50:00.000Z"
    }
  ]
}
```

- The tasks with `createdAt >= from` and `createdAt < to`, sorted by `createdAt` descending.
- No match: 200 with `tasks: []`.
- Fields without a value are left out, not sent as `null`. Records created before this feature come without `repoURL`, `issueURL`,
  `issueNumber`, `issueTitle`, `startedAt` and `endedAt`: there is no backfill.
- `updates` and `taskFile` are not returned.

## 4. What the record stores

### 4.1 What the task is about (`POST /tasks`)

`POST /tasks` stores `repoURL`, `issueURL`, `issueNumber` and `issueTitle` on the record, as flat optional fields. The request, the
response and `task.json` don't change.

- `issueNumber` is parsed from `issueURL` (`src/util/GitHubIssueURL.ts`): `https://github.com/{owner}/{repo}/issues/{number}`. If
  it isn't a GitHub issue URL, the task is still created, without number and title. Validation doesn't get stricter.
- `issueTitle` is read from the GitHub API (`GET https://api.github.com/repos/{owner}/{repo}/issues/{number}`) before the record is
  inserted, by `src/api/GitHubAPI.ts`.
- The lookup is **best effort**, with a 2 s timeout. Any failure (secret, network, timeout, 4xx/5xx, no title in the answer) is
  logged, and the task is created without a title. The title is a snapshot: it isn't refreshed if the issue is renamed.
- The token is the secret `coding-agent-gh-token`, read through `ControllerConfig.getGitHubToken()`. It is only sent to
  `api.github.com` (the URL is built from a parsed owner, repo and number, and redirects are refused), and never logged.

### 4.2 When the latest run ran (`POST /tasks/{taskId}/updates`)

`startedAt` and `endedAt` describe the **latest run**. Earlier runs stay in `updates[]`. The rule lives in `runTimesChange`
(`src/model/Task.ts`) and is written in the same conditional Mongo update as the status.

| Accepted update | `startedAt` | `endedAt` |
|---|---|---|
| `STARTED` (also from `STARTED` or `ERRORED`) | set | removed |
| `COMPLETED`, `ERRORED` | unchanged | set |

- `REQUESTED` → `ERRORED` gives a task with `endedAt` and no `startedAt`.
- The value is the server time of the update (`receivedAt`), not the agent's `timestamp`: `createdAt` is server time too, so clock
  skew can't put the start before the creation.

## 5. Errors

| Case | Status |
|---|---|
| `from` or `to` missing, not ISO 8601 with a timezone, repeated | 400 |
| `from` not before `to` | 400 |
| Range over 31 days | 400 |
| Mongo unavailable | 500 |

## 6. Acceptance criteria

- [x] `GET /tasks` returns the tasks created in the range, most recent first, in the shape above. A task created exactly at `from`
      is included, one created exactly at `to` is not.
- [x] Missing or invalid `from` / `to`, `from` not before `to`, and a range over 31 days give one 400 listing every problem.
- [x] A record without the new fields is returned without them, and without an error.
- [x] `POST /tasks` stores `repoURL`, `issueURL`, `issueNumber` and `issueTitle`. `task.json` is unchanged.
- [x] A failing or slow title lookup, or an `issueURL` that isn't a GitHub issue, doesn't fail `POST /tasks`.
- [x] `startedAt` and `endedAt` follow the table in §4.2, including `ERRORED` → `STARTED` → `COMPLETED` and `STARTED` → `STARTED`.
- [x] Unit tests cover the points above.

## 7. Out of scope

- A final failure separate from a retryable `ERRORED` (G4 in the `ape-ui` docs). `ERRORED` can still go back to `STARTED`.
- `GET /tasks/{taskId}`, pagination, and filters other than the date range.
- Backfilling existing records.
- An index on `createdAt`: not needed at today's volume.
- A dedicated read-only GitHub token. `coding-agent-gh-token` can also push code, which is more than this needs.
- Detecting stuck tasks (e.g. `STARTED` for hours).
- The `ape-ui` changes to use the endpoint.
