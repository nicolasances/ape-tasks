# API Endpoints

All paths are relative to the service's base path `/apetasks`.

- [Tasks](#tasks)
  - [POST /tasks](#post-tasks)
  - [POST /tasks/{taskId}/updates](#post-taskstaskidupdates)

## Tasks
| Method | Endpoint | Description |
| ------ | -------- | ----------- |
| POST | `/tasks` | Starts an agent task: writes the Task File and publishes the Task Message on the agent's queue. Also creates the task record in Mongo (`REQUESTED`). |
| POST | `/tasks/{taskId}/updates` | An agent reports a status change (`STARTED`, `ERRORED`, `COMPLETED`) for a task. |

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

Errors: 400 for invalid requests (every problem in one message), 404 for an unknown `taskId`, 409 for a transition that is not allowed (or a concurrent update that won), 500 on a Mongo failure. Success is 200 (totoms 2.5.0 always answers 200).
