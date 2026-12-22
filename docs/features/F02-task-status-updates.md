# Feature: `POST /tasks/{taskId}/updates` — agents report task status

![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square)

> Status: implemented (issue #7). Written 2026-11-29.
> Builds on [`POST /tasks`](./post-tasks.md) and changes it (§4.1). Reverses the "no status
> tracking, no Mongo" decision in [concept §1.4 and §8](../concept.md#8-not-doing-and-why).

## 1. Purpose & Scope

Today `ape-tasks` is fire-and-forget: once a task is queued, nothing in the service knows whether
the agent picked it up, failed, or opened a PR. The only trace is in GCS, per task folder.

This feature gives agents one endpoint to report where a task is, and makes `ape-tasks` keep a
record of every task in MongoDB:

- `POST /tasks` creates the task record (status `REQUESTED`) when it queues the task.
- The agent then posts updates as the task moves through its workflow:
  `STARTED` → `COMPLETED` or `ERRORED`.
- Each update carries a payload whose shape depends on the status and, for `COMPLETED`, on the
  agent type (e.g. a coding agent reports the PR it opened).
- The record keeps the current status and the full history of updates.

The point is to have, in one place, the truth about each task: queued, running, failed (and why),
or done (and what it produced), so that a later read/list feature can expose it.

**Out of scope**:
- Reading task status: `GET /tasks/{taskId}` and filtering by status. `GET /tasks` (listing by time range) is
  [a separate feature](./get-tasks.md), which also adds `startedAt` / `endedAt` to the record.
- Publishing events (`taskStarted`, `taskCompleted`, …) on the message bus.
- The `agent-coder` change that calls this endpoint (an issue in the `agent-coder` repo).
- How `agent-coder` obtains a Toto token (prerequisite, see §5 and OQ-01).
- Timeouts / stuck-task detection (e.g. `STARTED` for hours with no follow-up).
- Backfilling records for tasks created before this feature. Updates for them get 404.
- Agent types other than `agent-coder`.

## 2. Key Endpoints

**Summary of Endpoints:**

| Endpoint Type (event or API) | Method (if API) | URL Path (if API) | Description |
|---|---|---|---|
| API | POST | `/apetasks/tasks/{taskId}/updates` | **New.** An agent reports a status change for a task, with a status-specific payload. |
| API | POST | `/apetasks/tasks` | **Modified.** Also creates the task record in Mongo (status `REQUESTED`). Request and response unchanged. |

### Endpoint: POST `/apetasks/tasks/{taskId}/updates`

**Description:**
Records a status update for an existing task. The request mirrors the `{ type, payload }` envelope
of `POST /tasks`: a `status` and a status-specific `payload`.

```json
{
  "status": "COMPLETED",
  "payload": {
    "timestamp": "2026-11-29T14:03:12Z",
    "info": {
      "issueURL": "https://github.com/nicolasances/ape-tasks/issues/7",
      "repoURL": "https://github.com/nicolasances/ape-tasks.git",
      "prURL": "https://github.com/nicolasances/ape-tasks/pull/8",
      "summary": "Implemented the endpoint; skipped the README update, see PR description."
    }
  }
}
```

**Envelope:**

| Field | Required | Rule |
|---|---|---|
| `status` | yes | One of `STARTED`, `ERRORED`, `COMPLETED`. (`REQUESTED` is set by the service only and is rejected here.) |
| `payload` | yes | JSON object. Its schema depends on `status`. |

Any other top-level field → 400. The agent does **not** send its type: it is read from the task record.

**Payload per status:**

| Status | Field | Required | Rule |
|---|---|---|---|
| `STARTED` | `timestamp` | yes | ISO 8601 string with a timezone (e.g. `Z` or `+01:00`). When the agent started. |
| `ERRORED` | `timestamp` | yes | As above. When the error happened. |
| | `errorCode` | yes | Non-blank string, e.g. `CLONE_FAILED`. Free-form for now (OQ-02). |
| | `errorMessage` | yes | Non-blank string. |
| `COMPLETED` | `timestamp` | yes | As above. When the agent finished. |
| | `info` | yes | JSON object. Its schema depends on the task's `agentType` (below). |

**`info` for `agentType: agent-coder`:**

| Field | Required | Rule |
|---|---|---|
| `issueURL` | yes | Non-blank string. The GitHub issue the agent implemented. Not parsed, not compared with the task record. |
| `repoURL` | yes | Non-blank string. The repository. Not parsed, not compared with the task record. |
| `prURL` | yes | Non-blank string. The PR the agent opened. Not parsed. |
| `summary` | no | If present, non-blank string. Free-text notes from the agent. |

Unknown fields in `payload` or `info` → 400.

**Responses:**

| Case | Status | Body / message |
|---|---|---|
| Update accepted | 200 (see §5, totoms always answers 200) | `{ "taskId": "2026.11.29-3f9a1c7e", "status": "COMPLETED" }` |
| Validation problems (envelope, payload, `info`) | 400 | All problems in one message, e.g. `Invalid request: payload.errorCode is required; Unknown field: payload.info.pr` |
| `status` not one of the three | 400 | `Unsupported status "DONE". Supported: STARTED, ERRORED, COMPLETED` |
| No task with this `taskId` | 404 | `Task 2026.11.29-3f9a1c7e not found` |
| Transition not allowed from the current status | 409 | `Task 2026.11.29-3f9a1c7e is COMPLETED, cannot move to STARTED` |
| Mongo failure | 500 | Nothing stored. |

**Expected Use Case:**
An agent (v1: `agent-coder`, running as a KEDA job on GKE) calls this endpoint at the edges of a
run: `STARTED` when it pulls the task and begins work, then `COMPLETED` with the PR it opened, or
`ERRORED` with a code and message if the run fails. Pub/Sub may redeliver a task after an infra
failure, so the same task can report `STARTED` more than once, or `ERRORED` and then `STARTED`
again. The caller is the agent's runtime, authenticated with a Toto token.

### Endpoint: POST `/apetasks/tasks` (modified)

**Description:**
Behaviour as in [post-tasks.md](./post-tasks.md), plus: after the Task File is written and before
the Task Message is published, the service creates the task record in Mongo with status
`REQUESTED`. Request and response bodies don't change.

**Expected Use Case:**
Unchanged (the user starting a task via curl). The record it now creates is what agent updates
are applied to.

## 4. Business Logic

### 4.1 Task record (created by `POST /tasks`)

- One document per task, in collection `tasks`, keyed by `taskId`.
- Fields at creation:
  - `taskId`: the minted id.
  - `taskType`: the request's `type` (e.g. `coding`).
  - `agentType`: from the task-type registry entry (`coding` → `agent-coder`). Never taken from the caller.
  - `taskFile`: the `gs://` URI of the Task File.
  - `status`: `REQUESTED`.
  - `createdAt`: server time.
  - `updates`: empty list.
  - Also, optional: `repoURL`, `issueURL`, `issueNumber`, `issueTitle` (see [get-tasks.md §4.1](./get-tasks.md)).
- The task-type registry gains an `agentType` per entry. `coding` → `agent-coder`.
- Order inside `POST /tasks`: **write Task File → insert record → publish Task Message**.
  - Write-before-publish still holds.
  - The record must exist before publishing, otherwise a fast agent's `STARTED` could hit a 404.
  - Task File write fails → 500, nothing inserted, nothing published (as today).
  - Insert fails → 500, nothing published. An orphan `task.json` is left in GCS, which is
    harmless (same as the existing publish-failure case).
  - Publish fails silently (existing totoms gap) → the record stays `REQUESTED` forever, which is
    the truth.

### 4.2 Applying an update (`POST /tasks/{taskId}/updates`)

1. **Validate the request** without the record: envelope (`status`, `payload`, no extra fields)
   and the status's payload fields (`timestamp`, `errorCode`, `errorMessage`, presence and type
   of `info`). Any problem → one 400 listing all of them, and stop.
2. **Load the record.** Unknown `taskId` → 404.
3. **Validate `info`** (`COMPLETED` only) against the schema of the record's `agentType`. Any
   problem → one 400 listing all of them.
4. **Check the transition** from the record's current `status`:

   | From | Allowed to |
   |---|---|
   | `REQUESTED` | `STARTED`, `ERRORED` |
   | `STARTED` | `STARTED`, `COMPLETED`, `ERRORED` |
   | `ERRORED` | `STARTED` |
   | `COMPLETED` | — (terminal) |

   Not allowed → 409, nothing stored.
5. **Store the update** atomically: set `status` to the new status and append
   `{ status, payload, receivedAt }` to `updates`, **only if** the current status is still one the
   transition allows. If the conditional write matches nothing (a concurrent update changed the
   status in between), answer 409. This keeps two concurrent updates from both passing the check.
   The same write sets `startedAt` / `endedAt` for the latest run: `STARTED` sets `startedAt` and removes `endedAt`,
   `COMPLETED` and `ERRORED` set `endedAt` (the value is `receivedAt`). See [get-tasks.md §4.2](./get-tasks.md).
6. **Respond** 200 `{ taskId, status }`.

### 4.3 Rules

- `receivedAt` is server time, stored next to the agent's `timestamp`, so clock skew between agent
  and service is visible. Neither is used to order updates: order is the order of acceptance.
- `STARTED → STARTED` is accepted and recorded (redelivery). It is not deduplicated.
- `ERRORED` is not terminal: a redelivered run can report `STARTED` and then `COMPLETED`.
- Payloads are stored as received (after validation). URLs are not parsed or checked against the
  record: `agent-coder` owns their meaning, as in `POST /tasks`.
- The `info` schema is chosen by `agentType`. Adding an agent type means adding its `info` validator
  next to its registry entry. An `agentType` with no `info` validator is a server error, not a 400.
- All Mongo access is in a `TasksStore`, and the record is a `Task` model with `fromBSON` / `toBSON`
  (per `AGENTS.md`).

### 4.4 Documentation to update with the implementation

- [concept.md](../concept.md): §1.4 and §8 (status tracking and Mongo are no longer "not doing"),
  §4.5 (Mongo config), §9 (the status idea now uses Mongo, not GCS).
- [api-endpoints.md](../interfaces/api-endpoints.md): new endpoint.
- [post-tasks.md](./post-tasks.md): the record insert in §3 and the new failure case.
- [README](../../README.md): the table of contents.

## 5. Technical Decisions

| # | Decision | Rationale |
|---|----------|-----------|
| TD-01 | Store task status in **MongoDB**, not GCS. | A later feature will list and filter tasks by status, and that is awkward over GCS objects. Reverses concept §8. |
| TD-02 | `POST /tasks` creates the record (`REQUESTED`), not the agent's first update. | Unknown `taskId` → 404 instead of ghost records. Tasks that never start are visible. The agent type comes from the server, not the caller. |
| TD-03 | Two fields, `taskType` and `agentType`; `agentType` selects the `info` schema. | Leaves room for several agents per task type, or one agent for several task types. |
| TD-04 | Current status plus an embedded `updates` history in the same document. | A task has few updates. One read gives the state and the timeline. |
| TD-05 | `POST /tasks/{taskId}/updates` with `{ status, payload }`. | Mirrors the `POST /tasks` envelope. Each update is an event that is recorded, hence POST on a collection. |
| TD-06 | Explicit transition table, 409 on violations, `ERRORED` retryable. | The stored `status` must be trustworthy. Pub/Sub redelivery means a task can legitimately start again after an error. |
| TD-07 | Conditional (atomic) update on the expected current status. | Concurrent updates can't both pass the transition check. |
| TD-08 | Insert the record **after** the Task File write and **before** the publish. | Keeps write-before-publish. Avoids a `REQUESTED` record with no Task File when GCS fails. The record exists before any agent can report on it. |
| TD-09 | Standard Toto JWT auth on the new endpoint. | Same as every other endpoint. How `agent-coder` gets a token is a prerequisite, not part of this feature. |
| TD-10 | 200, not 201/204, on success. | totoms 2.5.0 always answers 200 (same known gap as `POST /tasks`). |

**Configuration and infrastructure (prerequisites):**

| Item | Owner |
|---|---|
| Mongo credentials secrets, and `getMongoSecretNames()` returning them; DB name (proposed `apetasks`), collection `tasks` | `toto-terra` (secrets), `ape-tasks` (config) |
| `ape-tasks` workload identity can read the Mongo secrets (GKE principal and Cloud Run SA) | `toto-terra` |
| `agent-coder` can obtain a Toto token to call `ape-tasks` | `agent-coder` / `toto-terra-gke` (OQ-01) |

## 6. Success Criteria

| # | Criterion | Notes |
|---|-----------|-------|
| SC-01 | `POST /tasks` creates a `tasks` record with `taskId`, `taskType`, `agentType: agent-coder`, `taskFile`, `status: REQUESTED`, `createdAt`, empty `updates`. Request and response unchanged. | |
| SC-02 | `POST /tasks` inserts the record after the Task File write and before the publish. An insert failure → 500 and nothing published. | Unit test with mocked bucket, store and bus. |
| SC-03 | A valid `STARTED` / `ERRORED` / `COMPLETED` update returns 200 `{ taskId, status }`, sets `status` and appends `{ status, payload, receivedAt }` to `updates`. | |
| SC-04 | Every allowed transition in §4.2 is accepted. Every other one → 409 and nothing stored. `COMPLETED` is terminal. | Table-driven unit tests. |
| SC-05 | Unknown `taskId` → 404. | |
| SC-06 | Missing / blank / wrong-type fields, unknown fields (envelope, `payload`, `info`), an invalid status, a timestamp that isn't ISO 8601 with a timezone → one 400 listing every problem. | |
| SC-07 | `agent-coder` `info`: `issueURL`, `repoURL`, `prURL` required, `summary` optional. | |
| SC-08 | Two concurrent updates from the same status can't both be applied where the table allows only one outcome. The losing one gets 409. | Store-level test, or reasoning in review if a real Mongo isn't available in tests. |
| SC-09 | All Mongo access is in `TasksStore`. The record is a `Task` model with `fromBSON` / `toBSON`. | `AGENTS.md`. |
| SC-10 | In dev (once the prerequisites are in place): a `POST /tasks` followed by `STARTED` and `COMPLETED` updates leaves a record with status `COMPLETED` and two entries in `updates`. | Can be done with curl before `agent-coder` is wired. |
| SC-11 | The docs in §4.4 are updated. | |

## 7. Open Questions

| # | Question | Notes |
|---|----------|-------|
| OQ-01 | How does `agent-coder` get a Toto token? | Service-account token from `toto-ms-auth` mounted as a secret, or something else. Blocks the end-to-end use, not this feature's implementation. |
| OQ-02 | Should `errorCode` values come from a defined list? | Free-form for now. Worth aligning with `agent-coder`'s own failure categories once it reports them. |
| OQ-03 | Should the task record also store the request `payload` (e.g. `repoURL`, `issueURL`)? | **Resolved** (issue #19): `POST /tasks` stores `repoURL`, `issueURL`, `issueNumber` and `issueTitle` as flat fields, not the whole payload. See [get-tasks.md §4.1](./get-tasks.md). |
| OQ-04 | Can a task with an existing record be re-queued (a new `POST /tasks` for the same issue)? | Today that mints a new `taskId`, so it's a new record. Recorded only to keep the duplicate question (concept A-04) visible. |
