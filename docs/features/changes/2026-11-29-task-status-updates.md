# Change: agents report task status; tasks are recorded in Mongo   (2026-11-29)

## What changed
- **New: [F02 — task status updates](../F02-task-status-updates.md).** Agents post `STARTED`, `ERRORED` and `COMPLETED` updates with status-specific payloads. `ape-tasks` keeps each task's current status and its update history.
- **[`POST /tasks`](../post-tasks.md):** it also creates the task record in Mongo (`status: REQUESTED`, `taskType`, `agentType`) between the Task File write and the publish. Request and response are unchanged.
- **Task-type registry:** each entry gains an `agentType` (`coding` → `agent-coder`).

## Why
The service was fire-and-forget: nothing recorded whether a task was picked up, failed or produced a PR. This change keeps one record per task so that the outcome is known in one place, and so that a later read/list feature can expose it. It reverses the "no status, no Mongo" decision in concept §1.4 and §8.

## Impact (add / modify / remove)
- **Add:** endpoint `POST /tasks/{taskId}/updates`; `TasksStore` and `Task` model; Mongo configuration (secrets, DB, `tasks` collection); per-agent-type `info` validation.
- **Modify:** `POST /tasks` flow (record insert, new 500 case on insert failure); task-type registry (`agentType`); service config (`getMongoSecretNames()` no longer `null`).
- **Remove:** nothing. The concept doc statements "no status tracking" and "no Mongo" become obsolete and must be rewritten.

## Behavior to verify
- `POST /tasks` creates a `REQUESTED` record after the Task File write and before the publish. If the insert fails, the response is 500 and nothing is published.
- Updates follow the transition table in F02 §4.2. Invalid transitions → 409, unknown task → 404, invalid payloads → one 400 listing every problem.
- An accepted update sets `status` and appends `{ status, payload, receivedAt }` to `updates`, atomically with respect to the current status.

## Affected feature files
- [F02-task-status-updates.md](../F02-task-status-updates.md) (new)
- [post-tasks.md](../post-tasks.md) (behaviour change described in F02 §4.1; the file itself is updated during implementation)
