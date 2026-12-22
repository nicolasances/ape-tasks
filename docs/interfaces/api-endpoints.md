# API Endpoints

All paths are relative to the service's base path `/apetasks`.

- [Tasks](#tasks)
  - [POST /tasks](#post-tasks)
  - [GET /tasks](#get-tasks)
  - [POST /tasks/{taskId}/updates](#post-taskstaskidupdates)
  - [POST /tasks/{taskId}/events](#post-taskstaskidevents)
  - [GET /tasks/{taskId}/stream](#get-taskstaskidstream)
    - [Following a stream by hand](#following-a-stream-by-hand)
  - [GET /tasks/{taskId}/events](#get-taskstaskidevents)
- [GitHub](#github)
  - [GET /github/repos](#get-githubrepos)
  - [GET /github/repos/{name}](#get-githubreposname)
  - [GET /github/repos/{name}/issues](#get-githubreposnameissues)
  - [GET /github/issues](#get-githubissues)

## Tasks
| Method | Endpoint | Description |
| ------ | -------- | ----------- |
| POST | `/tasks` | Starts an agent task: writes the Task File and publishes the Task Message on the agent's queue. Also creates the task record in Mongo (`REQUESTED`). |
| GET | `/tasks` | Lists the tasks created in a time range (`from`, `to`), most recent first, for the dashboard. |
| POST | `/tasks/{taskId}/updates` | An agent reports a status change (`STARTED`, `ERRORED`, `COMPLETED`) for a task. |
| POST | `/tasks/{taskId}/events` | An agent appends a batch of reasoning events (thinking, text, tool calls and results, run start and end) to the task's stream in Valkey. |
| GET | `/tasks/{taskId}/stream` | Follows a task's events live over SSE: catches up from `Last-Event-ID`, then tails the stream. |
| GET | `/tasks/{taskId}/events` | Reads a task's events after a cursor, from Valkey while the stream exists and from the GCS archive afterwards. |

### POST /tasks
**Used for:** starting an agent task with one HTTP call, instead of writing `task.json` to GCS and publishing on Pub/Sub by hand. The request's `type` selects the agent (v1: `coding` → `agent-coder`) and `payload` carries the task-specific data. Full behaviour, validation rules and errors: [docs/features/post-tasks.md](../features/post-tasks.md).

**Request & Response:** `PostTaskRequest` and `PostTaskResponse` in [`src/dlg/PostTask.ts`](../../src/dlg/PostTask.ts). Payload rules per task type in [`src/util/TaskTypes.ts`](../../src/util/TaskTypes.ts).

```json
// Request
{ "type": "coding", "payload": { "repoURL": "https://github.com/org/repo.git", "issueURL": "https://github.com/org/repo/issues/3", "baseBranch": "main" } }

// Response
{ "taskId": "7b1e…", "taskFile": "gs://<pid>-agents-data/coder/7b1e…/task.json" }
```

The response status is **200**, not the 201 in the feature spec: totoms 2.5.0 always answers 200 on success and a delegate can't change that.

Invalid requests get a 400 with every problem listed in one message. A failed Task File write or task record insert gives a 500, and nothing is published.

The task record also gets `repoURL`, `issueURL`, `issueNumber` and `issueTitle`. The title is read from GitHub, best effort (2 s): a failed lookup is logged and doesn't fail the request. The request, the response and `task.json` are unchanged.

### GET /tasks
**Used for:** the dashboard listing the tasks created in a time range, with what each is about and when its latest run started and ended. Full behaviour: [docs/features/get-tasks.md](../features/get-tasks.md).

**Request & Response:** `GetTasksRequest` and `GetTasksResponse` in [`src/dlg/GetTasks.ts`](../../src/dlg/GetTasks.ts).

`GET /apetasks/tasks?from=2026-12-22T00:00:00Z&to=2026-12-23T00:00:00Z`

| Param | Required | Rule |
|---|---|---|
| `from` | yes | ISO 8601 with a timezone. Inclusive. |
| `to` | yes | ISO 8601 with a timezone. Exclusive. |

```json
// Response
{ "tasks": [ { "taskId": "2026.12.22-3f9a1c7e", "taskType": "coding", "agentType": "agent-coder", "status": "COMPLETED", "repoURL": "https://github.com/nicolasances/ape-ui.git", "issueURL": "https://github.com/nicolasances/ape-ui/issues/3", "issueNumber": 3, "issueTitle": "Task tiles on the dashboard", "createdAt": "2026-12-22T09:59:40.000Z", "startedAt": "2026-12-22T10:30:00.000Z", "endedAt": "2026-12-22T10:50:00.000Z" } ] }
```

- Sorted by `createdAt`, most recent first. No match: `tasks: []`. Fields without a value are left out (older records have no repo, issue, `startedAt` or `endedAt`). `updates` and `taskFile` are not returned.
- `from` must be before `to`, and the range at most 31 days.
- Errors: 400 for invalid parameters (every problem in one message), 500 when Mongo is unavailable. Success is 200.
- Auth: the standard Toto JWT. No scope is defined for this endpoint: any valid user sees all tasks.

### POST /tasks/{taskId}/updates
**Used for:** agents reporting where a task is: `STARTED` when they begin, then `COMPLETED` (with what they produced) or `ERRORED` (with a code and message). The service keeps the current status and the history of updates on the task record. Full behaviour, payloads, transitions and errors: [docs/features/F02-task-status-updates.md](../features/F02-task-status-updates.md).

**Request & Response:** `PostTaskUpdateRequest` and `PostTaskUpdateResponse` in [`src/dlg/PostTaskUpdate.ts`](../../src/dlg/PostTaskUpdate.ts). `info` rules per agent type in [`src/util/TaskTypes.ts`](../../src/util/TaskTypes.ts).

```json
// Request
{ "status": "COMPLETED", "payload": { "timestamp": "2026-11-29T14:03:12Z", "info": { "issueURL": "https://github.com/org/repo/issues/3", "repoURL": "https://github.com/org/repo.git", "prURL": "https://github.com/org/repo/pull/4" } } }

// Response
{ "taskId": "2026.11.29-3f9a1c7e", "status": "COMPLETED" }
```

Allowed transitions: `REQUESTED` → `STARTED` | `ERRORED`; `STARTED` → `STARTED` | `COMPLETED` | `ERRORED`; `ERRORED` → `STARTED`; `COMPLETED` is terminal.

The same write sets `startedAt` / `endedAt` on the record, for the latest run: `STARTED` sets `startedAt` and removes `endedAt`; `COMPLETED` and `ERRORED` set `endedAt`. The value is the server time of the update.

Errors: 400 for invalid requests (every problem in one message), 404 for an unknown `taskId`, 409 for a transition that is not allowed (or a concurrent update that won), 500 on a Mongo failure. Success is 200 (totoms 2.5.0 always answers 200).

### POST /tasks/{taskId}/events
**Used for:** agents pushing what they do while they work on a task, in small batches (about every 500 ms), so it can be followed live and read back later. Events are harness-agnostic: each agent maps its harness's output to the kinds below. Full behaviour, event kinds, storage and decisions: [docs/features/F03-agent-reasoning-stream.md](../features/F03-agent-reasoning-stream.md).

**Request & Response:** `PostTaskEventsRequest` and `PostTaskEventsResponse` in [`src/dlg/PostTaskEvents.ts`](../../src/dlg/PostTaskEvents.ts). Event kinds and their fields in [`src/model/AgentEvent.ts`](../../src/model/AgentEvent.ts).

```json
// Request
{
  "events": [
    { "runId": "5f0c…", "seq": 41, "ts": "2026-12-07T10:15:02.120Z", "kind": "thinking", "text": "The issue asks for…" },
    { "runId": "5f0c…", "seq": 42, "ts": "2026-12-07T10:15:03.004Z", "kind": "tool_call", "toolCallId": "toolu_01…", "name": "Read", "input": { "file_path": "src/index.ts" } }
  ]
}

// Response
{ "appended": 2, "duplicates": 0, "lastEntryId": "1733566503004-0" }
```

Kinds: `run.started`, `thinking`, `text`, `tool_call`, `tool_result`, `notice`, `run.ended`. Fields that don't belong to the event's kind are rejected.

Rules: 1–200 events per batch, each event at most 32 KB serialized, and events of the same `runId` with strictly increasing `seq` within the batch (gaps are allowed). The 512 KB body limit in the spec isn't reachable yet: totoms parses JSON bodies with body-parser's default limit of 100 KB, so a larger body is refused with 413 before it gets here.

Events whose `seq` is not above the last accepted `seq` of their run are dropped and counted in `duplicates`, so a retried batch is harmless. `lastEntryId` is `null` when nothing was appended.

Errors: 400 for invalid requests (every problem in one message, nothing appended; agents don't retry), 404 for an unknown `taskId`, 500 when Valkey is unavailable (nothing appended; agents may retry). Success is 200. Requires the scope `task:events:write`.

**Archive:** when the batch contains a `run.ended` event, once the append has succeeded the whole task stream is written to `events.json` in the task's folder (see [concept.md](../concept.md)), overwriting the previous one, so it holds every run of the task so far. A failing archive is logged and does not fail the request: the stream stays in Valkey for 7 days. A run that never sends `run.ended` (e.g. an OOM-killed pod) is not archived (F03 OQ-01).

### GET /tasks/{taskId}/stream
**Used for:** following an agent live (the dashboard). Late joiners get everything from the start, and a client that reconnects with `Last-Event-ID` gets no gap and no duplicate. Spec: [F03 §4.3 and §5.2](../features/F03-agent-reasoning-stream.md).

**Request & Response:** `GetTaskEventStreamRequest` in [`src/dlg/GetTaskEventStream.ts`](../../src/dlg/GetTaskEventStream.ts). The response is `text/event-stream`; each event is one frame:

```
id: 1733566503004-0
event: agent-event
data: {"runId":"5f0c…","seq":42,"ts":"2026-12-07T10:15:03.004Z","kind":"tool_call","toolCallId":"toolu_01…","name":"Read","input":{"file_path":"src/index.ts"}}

```

- `id` is the stream entry id. A client that reconnects sends the last one it saw in the `Last-Event-ID` header and receives only later events. Without it, the stream starts from the beginning.
- `: ping` comment lines are sent every 15 s when the stream is idle.
- A task with no events yet is not an error: the server waits for the first one.
- `run.ended` does not close the stream: the client decides when to stop. A stream whose keys have expired in Valkey is not replayed here (use `GET /tasks/{taskId}/events`).
- Each connected client holds one Valkey connection, released when the client disconnects.
- Auth: the standard Toto JWT in the `Authorization` header, **header only**. The browser's `EventSource` can't set headers, so a fetch-based SSE client is needed. There is no query-string token (it would end up in logs). No scope is defined for this endpoint, so API keys are refused: only user tokens can follow a stream.
- Errors: 400 for a malformed `Last-Event-ID`. An unknown `taskId` is answered with a 500 by totoms 2.6.0 instead of the specified 404 (see TD-08 in the feature spec).

#### Following a stream by hand
Placeholders: `$APE_TASKS_URL` is the service's base URL and `$TOKEN` is a **user** JWT (API keys are refused).

**curl**

```bash
curl -N -H "Authorization: Bearer $TOKEN" "$APE_TASKS_URL/apetasks/tasks/<taskId>/stream"
```

- `-N` turns off curl's output buffering, so frames show up as they arrive.
- To resume, add `-H "Last-Event-ID: <last id seen>"`. Only later events are sent.
- You see `agent-event` frames (`id:` / `event:` / `data:`), and a `: ping` comment every 15 s when the stream is idle.
- The stream stays open after `run.ended`. Stop it with Ctrl-C.

**Postman**

Postman (v10.10 or later) shows `text/event-stream` responses live, according to [Postman's announcement](https://blog.postman.com/support-for-server-sent-events/) and its [response docs](https://learning.postman.com/docs/sending-requests/response-data/responses/). This has **not** been checked in a real Postman client against this endpoint yet. If it doesn't work for you, use curl.

1. Create a `GET` request to `{{url}}/apetasks/tasks/<taskId>/stream`.
2. Add the header `Authorization: Bearer {{token}}`.
3. Optional: add `Last-Event-ID: <last id seen>` to receive only later events.
4. Send. Postman detects the event stream and lists the events in the response section, where you can open and search them. No other setup is needed.
5. Cancel the request to stop. Postman is for inspecting a stream, not following long runs: prefer curl for those.

**What can go wrong**

- Unknown `taskId`: answered with a 500, not a 404 (totoms 2.6.0). See TD-08 in [F03](../features/F03-agent-reasoning-stream.md).
- Bad or missing token: the request may hang instead of answering 401/403, because totoms 2.6.0 doesn't handle the auth rejection (TD-08). If it hangs, check the token first.
- API key: refused, because no scope is defined for this endpoint (TD-11).
- Malformed `Last-Event-ID`: 400.

Update this list when totoms is fixed.

### GET /tasks/{taskId}/events
**Used for:** reading what an agent did after the fact (post-mortem of a failed or odd run), and for clients that prefer polling over SSE. Spec: [F03 §3 and §4.5](../features/F03-agent-reasoning-stream.md).

**Request & Response:** `GetTaskEventsRequest` and `GetTaskEventsResponse` in [`src/dlg/GetTaskEvents.ts`](../../src/dlg/GetTaskEvents.ts).

`GET /apetasks/tasks/{taskId}/events?after={entryId}&limit={n}`

| Param | Required | Rule |
|---|---|---|
| `after` | no | An entry id (`{ms}-{seq}`). Only events after it are returned. Absent: from the beginning. |
| `limit` | no | Integer from 1 to 1000. Default 500. |

```json
// Response
{
  "source": "live",
  "events": [ { "entryId": "1733566502120-0", "runId": "5f0c…", "seq": 41, "ts": "2026-12-07T10:15:02.120Z", "kind": "thinking", "text": "The issue asks for…" } ],
  "next": "1733566502120-0"
}
```

- Events are oldest first. `next` is the entry id of the last returned event, to pass as `after` in the next call, or `null` when there is nothing after the cursor.
- Read order: if the task's stream exists in Valkey, it is read (`source: "live"`). Otherwise, if `events.json` exists in the task's GCS folder, it is read (`source: "archive"`). Otherwise the answer is `events: []`, with `source: "archive"`.
- Archived events keep their entry ids, so a cursor stays valid when the source changes from `live` to `archive`.
- Errors: 400 for an invalid `after` or `limit`, 404 for an unknown `taskId`, 500 when Valkey or GCS is unavailable. Success is 200.
- Auth: the standard Toto JWT. No scope is defined for this endpoint.

## GitHub
A read-only proxy over the **public** repos and open issues of the GitHub owner (`nicolasances`), so that ape-ui doesn't need a GitHub token. Full behaviour: [docs/features/github-proxy.md](../features/github-proxy.md).

| Method | Endpoint | Description |
| ------ | -------- | ----------- |
| GET | `/github/repos` | The public repos most recently pushed to, or (with `name`) those whose name contains a text. |
| GET | `/github/repos/{name}` | One public repo by its exact name. |
| GET | `/github/repos/{name}/issues` | The open issues of a public repo, newest first, without pull requests. |
| GET | `/github/issues` | The newest open issues in the owner's public repos or created by the owner. |

Common rules: auth is the standard Toto JWT, no scope. `limit` is optional, an integer from 1 to 100. Errors: 400 for invalid parameters (every problem in one message), 404 for an unknown or private repo, 502 when GitHub fails (generic message). Success is 200. **Request & Response:** the `GetGitHub*Request` and `GetGitHub*Response` interfaces in [`src/dlg/`](../../src/dlg/); the `GitHubRepo` and `GitHubRepoIssue` shapes in [`src/model/`](../../src/model/).

### GET /github/repos
**Used for:** the repo picker of ape-ui's New coding task page: the 6 repos most recently pushed to, and search as you type.

`GET /apetasks/github/repos?name=erra&limit=8`

| Param | Required | Rule |
|---|---|---|
| `name` | no | Trimmed, not empty. Repos whose name contains it, any position, ignoring case. |
| `limit` | no | 1 to 100. Default 6 without `name`, 8 with `name`. |

```json
// Response
{ "repos": [ { "owner": "nicolasances", "name": "toto-terra", "description": "Terraform for Toto", "cloneURL": "https://github.com/nicolasances/toto-terra.git", "webURL": "https://github.com/nicolasances/toto-terra", "defaultBranch": "main", "pushedAt": "2026-12-20T10:00:00Z" } ] }
```

### GET /github/repos/{name}
**Used for:** restoring the selected repo from `?repo=` when ape-ui's page reloads.

Response `{ "repo": { ... } }` (same fields as above). 404 if there is no such public repo.

### GET /github/repos/{name}/issues
**Used for:** the issue picker once a repo is chosen.

`limit`: default 50. Response:

```json
{ "issues": [ { "number": 3, "title": "Task tiles on the dashboard", "webURL": "https://github.com/nicolasances/ape-ui/issues/3", "createdAt": "2026-12-13T08:00:00Z", "author": "nicolasances", "repo": { "owner": "nicolasances", "name": "ape-ui", "cloneURL": "...", "webURL": "...", "defaultBranch": "main", "pushedAt": "..." }, "isPullRequest": false } ] }
```

404 if the repo is unknown or private.

### GET /github/issues
**Used for:** the "latest issues" shortcut of ape-ui's page.

`limit`: default 10. Same response shape as the issues of a repo.
