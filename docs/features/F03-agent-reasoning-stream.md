# Feature: Agent reasoning stream: live and recorded harness events per task

![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square)

> Status: implemented. Written 2026-12-07. `POST /events` implemented ([#11](https://github.com/nicolasances/ape-tasks/issues/11)); `GET /stream` implemented ([#12](https://github.com/nicolasances/ape-tasks/issues/12)); the archive and `GET /events` implemented ([#13](https://github.com/nicolasances/ape-tasks/issues/13)).
> Infrastructure prerequisite: [toto-terra-gke#21](https://github.com/nicolasances/toto-terra-gke/issues/21) (GKE-hosted Valkey).
> Independent of [F02 task status updates](./F02-task-status-updates.md): this feature never reads or writes task status.

## 1. Purpose & Scope

While an agent works on a task, its harness (today Claude Code, run by `agent-coder`) produces a
stream of reasoning, text, tool calls and tool results. Today that stream only exists:

- in the agent pod's stdout, gone with the pod, and
- in `trace.json`, which `agent-coder` uploads to GCS **once the run has ended**.

So nobody can follow what an agent is doing while it does it. This feature makes `ape-tasks` the
place where that stream lives:

- Agents push **harness-agnostic events** to `ape-tasks` in small batches while they run.
- `ape-tasks` appends them to a **Valkey stream** per task (Redis Streams commands).
- A client (the future dashboard) **follows a task live over SSE**, and can join late or
  reconnect without losing or repeating events.
- When a run ends, the stream is **archived to GCS** (`events.json`), so finished runs can be
  read after the stream has expired from Valkey.

This is one of the two dashboard features. The other, the **task overview** (`GET /tasks`: what is
queued, running, done or failed, read from the Mongo `tasks` collection), is a separate feature.
The overview never reads events, and this feature never reads or writes task status.

**Out of scope**:
- The task overview (`GET /tasks`). Separate feature.
- The dashboard UI.
- The `agent-coder` change that produces and sends events (an issue in the `agent-coder` repo).
  §4.6 states the contract it has to follow.
- Token-level streaming ("token deltas"). Events are whole blocks: a finished thinking block, a
  finished text block, a tool call. See §8.
- Steering or stopping an agent from the dashboard.
- Searching across runs.
- Replacing `trace.json`. It stays the raw, harness-specific archive written by the agent.

## 2. Core Concepts

| Term | Definition |
|---|---|
| **Agent event** | One harness-agnostic record of something the agent did: a thinking block, a text block, a tool call, a tool result, a run start or end. Produced by the agent's harness adapter, never raw harness JSON. |
| **Run** | One execution of a task by one agent pod. Pub/Sub redelivery can make a task have several runs. Identified by a `runId` (UUID) the agent mints at start. |
| **Seq** | A counter per run, starting at 0 and increasing by one for each event. Used to drop duplicates when a batch is retried, and to make gaps visible. |
| **Task stream** | The Valkey stream `task:{taskId}:events`: all events of all runs of a task, in order of acceptance. |
| **Entry id** | The id Valkey assigns to each stream entry (`<ms>-<n>`, always increasing). Used as the SSE event id and as the `after` cursor. |
| **Archive** | `events.json` in the task's GCS folder: a copy of the task stream written when a run ends. |

## 3. Key Endpoints

**Summary of Endpoints:**

| Endpoint Type (event or API) | Method (if API) | URL Path (if API) | Description |
|---|---|---|---|
| API | POST | `/apetasks/tasks/{taskId}/events` | **New.** An agent appends a batch of events to the task stream. |
| API | GET | `/apetasks/tasks/{taskId}/events` | **New.** Reads a task's events after a cursor, from Valkey, or from the GCS archive once the stream has expired. |
| API (SSE) | GET | `/apetasks/tasks/{taskId}/stream` | **New.** Follows a task's events live, as Server-Sent Events. |

### Endpoint: POST `/apetasks/tasks/{taskId}/events`

**Description:**
Appends a batch of events, in order, to the task stream.

```json
{
  "events": [
    { "runId": "5f0c…", "seq": 41, "ts": "2026-12-07T10:15:02.120Z", "kind": "thinking", "text": "The issue asks for…" },
    { "runId": "5f0c…", "seq": 42, "ts": "2026-12-07T10:15:03.004Z", "kind": "tool_call", "toolCallId": "toolu_01…", "name": "Read", "input": { "file_path": "src/index.ts" } }
  ]
}
```

**Rules:**

| Rule | Detail |
|---|---|
| Batch size | 1–200 events, request body ≤ 512 KB. |
| Event size | Each event serialized ≤ 32 KB. The agent truncates large content (§4.6). |
| Event shape | As in §5.1. Unknown `kind`, missing or wrong-type fields → 400. |
| Ordering in a batch | Events of the same `runId` must have strictly increasing `seq`. |
| Task | Must exist (task record in Mongo, read only to check existence). |

Validation is all-or-nothing: any problem → one 400 listing every problem, and nothing is
appended. The agent does not retry a 400.

**Implementation notes (#11):**
- Fields that don't belong to the event's kind, and top-level fields other than `events`, are
  rejected (400), as in F02.
- **Body limit: 100 KB in practice, not 512 KB.** totoms parses JSON with body-parser's default
  limit, so a larger body gets a 413 before validation runs. Agents must keep batches under
  100 KB until totoms lets the limit be raised.
- `lastEntryId` is `null` when every event of the batch was a duplicate.
- The Valkey client is created on first use, not at startup: a missing or unreachable Valkey only
  fails the event endpoints (500), never `POST /tasks` or `/updates`.

**Responses:**

| Case | Status | Body / message |
|---|---|---|
| Batch accepted | 200 (totoms always answers 200) | `{ "appended": 2, "duplicates": 0, "lastEntryId": "1733566503004-0" }` |
| Validation problems | 400 | `Invalid request: events[1].kind "foo" is not supported; events[3].seq must be an integer` |
| No task with this `taskId` | 404 | `Task 2026.12.07-3f9a1c7e not found` |
| Valkey unavailable | 500 | Nothing appended. The agent may retry (5xx only). |

**Auth:** Toto JWT with scope `task:events:write` (separate from `task:update`).

**Expected Use Case:**
`agent-coder`'s harness turns each line of the CLI's output into zero or more events, queues them,
and a background thread POSTs a batch about every 500 ms. Sending events never blocks or fails
the run.

### Endpoint: GET `/apetasks/tasks/{taskId}/events?after={entryId}&limit={n}`

**Description:**
Returns the task's events after the cursor, oldest first. Used to rebuild a run after the fact
(post-mortem), and by clients that prefer polling.

| Param | Required | Rule |
|---|---|---|
| `after` | no | An entry id. Absent → from the beginning. |
| `limit` | no | 1–1000, default 500. |

```json
{
  "source": "live",
  "events": [ { "entryId": "1733566502120-0", "runId": "5f0c…", "seq": 41, "ts": "…", "kind": "thinking", "text": "…" } ],
  "next": "1733566503004-0"
}
```

- `source` is `live` when read from Valkey and `archive` when read from GCS `events.json`.
  Archived events keep their entry ids, so cursors stay valid across the switch.
- `next` is the last returned entry id, or `null` when there is nothing after the cursor.
- Unknown task → 404. A known task with no events yet → 200 with `events: []`.

**Auth:** standard Toto JWT.

### Endpoint: GET `/apetasks/tasks/{taskId}/stream` (SSE)

**Description:**
Follows the task stream live. Each event is sent as:

```
id: 1733566502120-0
event: agent-event
data: {"runId":"5f0c…","seq":41,"ts":"…","kind":"thinking","text":"…"}

```

- **Catch-up then tail.** The server first sends everything after `Last-Event-ID` (header), or
  from the beginning if absent, then blocks on new entries (`XREAD BLOCK`) and sends them as
  they arrive.
- **Heartbeat.** A comment line (`: ping`) every 15 s, so idle connections aren't dropped as dead.
- **Not ended by the run.** A `run.ended` event does not close the stream, because a
  redelivered run may follow. The client decides when to stop.
- **Reconnects are expected.** The Gateway cuts responses after 3600 s (toto-terra-gke#21), and
  networks drop connections. The client reconnects with the last `id` it received as
  `Last-Event-ID`, and gets neither gaps nor duplicates.
- **A task with no stream yet** (e.g. still `REQUESTED`) is not an error: the server just
  waits. Unknown task → 404 before streaming starts.
- **Expired streams are not replayed here.** Use `GET /events` (archive) for those.

**Auth:** standard Toto JWT, in the `Authorization` header. The browser's built-in
`EventSource` cannot send headers, so the dashboard must use a fetch-based SSE client. Tokens in
the query string are deliberately not supported (they end up in logs).

**Expected Use Case:**
I open a task in the dashboard while the agent is working: I see what it has done so far, then
new thinking and tool calls appear as they happen.

## 4. Business Logic

### 4.1 Storage layout in Valkey

| Key | Type | Content | TTL |
|---|---|---|---|
| `task:{taskId}:events` | Stream | One entry per event, single field `e` = event JSON (without `entryId`). | 7 days, reset on every append |
| `task:{taskId}:runs` | Hash | `runId` → last accepted `seq`. | 7 days, reset on every append |

The TTL is sliding: a task that stops receiving events disappears 7 days after its last event,
whether its run ended cleanly or not. Valkey runs with `maxmemory-policy allkeys-lru`
(toto-terra-gke#21): under memory pressure the least recently used task streams (old, finished,
already archived) are evicted first.

### 4.2 Appending a batch (`POST /events`)

1. **Validate** the request without touching storage (§3 rules). Any problem → 400, stop.
2. **Check the task exists** (Mongo `tasks`, read-only). Unknown → 404.
3. **Append atomically** with one Lua script per batch. For each event in order:
   - skip it if its `seq` ≤ the `runId`'s last accepted `seq` (a retried batch), and count it
     as a duplicate;
   - otherwise `XADD task:{taskId}:events * e <json>` and record the `seq` in `task:{taskId}:runs`.
   - Then `EXPIRE` both keys to 7 days.
   - Running it as one script means two batches can't interleave or both pass the duplicate check.
4. **If the batch contains a `run.ended` event**, schedule the archive (§4.4) once the append
   has succeeded. A failing archive does not fail the request.
5. **Respond** 200 `{ appended, duplicates, lastEntryId }`.

Seq gaps (e.g. 41 then 45, because the agent dropped events under pressure) are accepted. The gap
stays visible to readers and is not filled in.

### 4.3 Live delivery (`GET /stream`)

- Each SSE client gets **its own Valkey connection** (`duplicate()` of the main client), because
  `XREAD BLOCK` holds its connection while it waits.
- Loop: `XREAD BLOCK 15000 COUNT 100 STREAMS task:{taskId}:events <lastId>`. Send each entry. On
  timeout, send a heartbeat and loop.
- When the client disconnects (`req.on('close')`), stop the loop and close the connection. totoms'
  `streamGET` doesn't tell the delegate about disconnects (see TD-08), so the delegate must
  watch for it itself, otherwise connections leak.

### 4.4 Archive to GCS

- Triggered by a `run.ended` event (§4.2 step 4).
- `XRANGE` the whole task stream, and write it as a JSON array of events (with `entryId`) to
  `gs://{GCP_PID}-agents-data/{agentFolder}/{taskId}/events.json`, next to `task.json` and
  `trace.json` (`agentFolder` comes from the task type registry, `coder` for `agent-coder`).
- Overwritten at each `run.ended`, so the archive always holds every run of the task so far.
- Best-effort: a failure is logged. The stream stays in Valkey for 7 days, so the next
  `run.ended` (if any) or a manual re-run can still archive it (OQ-01).

### 4.5 Reading (`GET /events`)

1. If `task:{taskId}:events` exists → `XRANGE` after the cursor, `source: live`.
2. Else, if `events.json` exists in GCS → filter it after the cursor, `source: archive`.
3. Else → `events: []` (the task exists but never sent events, or its stream expired unarchived). `source` is `archive` in this case, the last place looked at.

### 4.6 Contract for agents (implemented in `agent-coder`, not here)

- The harness adapter maps the CLI's output to the event kinds in §5.1. Raw harness JSON never
  reaches `ape-tasks`, so each new harness only adds its own mapping.
- **The agent is responsible for redaction**: tokens, secrets and `.env` contents must be
  masked before they are sent. `ape-tasks` stores content as received and doesn't inspect it.
- Large content (mostly `tool_result`) is truncated to stay under the 32 KB event limit, with
  `truncated: true`.
- `run.started` is the first event of a run and `run.ended` the last.
- Sending happens in a background thread, through a bounded queue. When the queue is full, new
  events are dropped (seq gaps show it). 5xx and network errors are retried with backoff; 4xx are
  not retried. **Streaming never blocks the run and never changes its exit code**, the same rule
  as `trace.json`.
- Every event sent for a run is also part of `trace.json`, which remains the complete record if
  the live stream has gaps.

## 5. Data Models

### 5.1 Agent event

Common fields:

| Field | Type | Rule |
|---|---|---|
| `runId` | string | Required, non-blank. Minted by the agent at the start of the run. |
| `seq` | integer | Required, ≥ 0. Increases by one per event within the run. |
| `ts` | string | Required, ISO 8601 with timezone. When the agent produced the event. |
| `kind` | string | Required. One of the kinds below. |

Fields per `kind`:

| `kind` | Fields | Meaning |
|---|---|---|
| `run.started` | `agentType` (string), `harness` (string, e.g. `claude-code`), `model` (string, optional) | The agent started working on the task. |
| `thinking` | `text` (string) | A complete reasoning block. |
| `text` | `text` (string) | A complete message to the user. |
| `tool_call` | `toolCallId` (string), `name` (string), `input` (object) | The agent called a tool. |
| `tool_result` | `toolCallId` (string), `isError` (boolean), `content` (string), `truncated` (boolean, optional) | The result of a tool call. |
| `notice` | `level` (`info` \| `warn` \| `error`), `text` (string) | Something from the harness or runner worth showing that isn't the model's output (e.g. "timed out, stopping the agent"). |
| `run.ended` | `exitCode` (integer), `outcome` (string, e.g. `pr_opened`, `no_change`, `failed`, `timeout`), `usage` (object, optional) | The run finished, whatever the outcome. |

### 5.2 SSE message

`id` = entry id, `event` = `agent-event`, `data` = the event JSON (§5.1).

## 6. Technical Decisions

| # | Decision | Rationale |
|---|----------|-----------|
| TD-01 | **Valkey Streams** (Redis Streams commands), self-hosted in GKE (toto-terra-gke#21), as the live store. | Streams are an append-only log that readers consume from an id, which is exactly SSE's `Last-Event-ID` model: late joiners, reconnects and multiple viewers come for free. Valkey is BSD-licensed and protocol-compatible with Redis. |
| TD-02 | **Not Mongo** for events. | The self-hosted Mongo is not a replica set, so there are no change streams. Live delivery would mean polling it, and event volume would grow the database for data that is only "hot" for a few days. |
| TD-03 | **Not an in-memory buffer in ape-tasks.** | It would work with today's `replicas = 1`, but it is lost on restart, has to be written by hand, and ties ape-tasks to one replica forever. |
| TD-04 | **Not GCS-only** (agents writing chunks, ape-tasks tailing the bucket). | 1–3 s latency, a list call per watched task every second, and many small objects per run. GCS is used for the archive only. |
| TD-05 | **ape-tasks is the only Valkey client.** Agents POST over HTTP. | Agents keep a single HTTP dependency (already needed for F02). Validation, auth and the event format live in one place. Valkey stays reachable from ape-tasks only (NetworkPolicy). |
| TD-06 | **Block-level events, no token deltas.** | Blocks arrive fast enough to feel live. Deltas would multiply the event count by roughly 100 for no post-mortem value. |
| TD-07 | **Harness-agnostic event kinds**, mapped by each harness adapter. | More agent types are coming. The dashboard and this service must not depend on Claude Code's output format. |
| TD-08 | **SSE through totoms `streamGET(..., { sseEndpoint: true })`**, with the delegate watching for client disconnects itself. | totoms already supports streamed responses. It doesn't propagate disconnects, so the delegate must, or Valkey connections leak. **Checked (totoms 2.6.0):** `apiConfiguration.streamEndpoints` registers a `streamGET` route, so the controller is not needed (`{ method: 'GET', path, delegate, options: { sseEndpoint: true } }`). Limits found: the delegate's `do()` gets only what `parseRequest(req)` returned, so the disconnect is watched there, on `req.res` (on `req` itself, `close` fires as soon as the request is read); and `streamGET` answers any error other than code 400 with a 500, so an unknown task is a 500 here, not the 404 of SC-04, and a rejected token (401/403) isn't caught by `streamGET`. Both need a fix in totoms. |
| TD-09 | **Duplicates dropped by `(runId, seq)` in one Lua script per batch.** | Agents retry on 5xx, so a batch can arrive twice. Server-assigned entry ids can't detect that by themselves. |
| TD-10 | **Sliding 7-day TTL plus `allkeys-lru`**, with GCS as the long-term archive. | Valkey stays small and self-cleaning. Nothing in it needs to live long. |
| TD-11 | **Header auth only for SSE**; the dashboard uses a fetch-based SSE client. | `EventSource` can't send headers, and query-string tokens end up in logs. |
| TD-12 | **Separate scope `task:events:write`** for appending. | An agent that can report status doesn't automatically get to write the stream, and vice versa. |

**Configuration and infrastructure (prerequisites):**

| Item | Owner |
|---|---|
| Valkey StatefulSet, Service, NetworkPolicy (ape-tasks only), K8s Secret for `requirepass` | `toto-terra-gke` ([#21](https://github.com/nicolasances/toto-terra-gke/issues/21)) |
| `REDIS_HOST=valkey`, `REDIS_PORT=6379` in `ape-tasks-config` | `toto-terra-gke` (#21) |
| `GCPBackendPolicy` with `timeoutSec: 3600` on the ape-tasks Service | `toto-terra-gke` (#21) |
| Secret `ape-tasks-redis-password` in each env project, readable by ape-tasks' workload identity and by the toto-terra-gke Terraform SA | `toto-terra` ([#71](https://github.com/nicolasances/toto-terra/issues/71)) |
| ape-tasks can read and overwrite objects in the agents-data bucket (today `objectCreator` only), for `events.json` | `toto-terra` ([#71](https://github.com/nicolasances/toto-terra/issues/71)) |
| `ControllerConfig` reads `REDIS_HOST` / `REDIS_PORT` from env and the password from Secret Manager | `ape-tasks` |
| Scope `task:events:write` in the agent's token | `toto-ms-auth` / agent token setup (same open point as F02 OQ-01) |

## 7. Key User Stories

| # | As a user, I want to… | So that… |
|---|---|---|
| US-01 | open a running task and see its reasoning and tool calls appear as they happen | I understand what the agent is doing without waiting for the PR |
| US-02 | open a task halfway through a run and see everything since the start, then the live tail | I don't miss the beginning |
| US-03 | lose my connection or reload the page and continue where I was | I see no gaps and no duplicates |
| US-04 | read the full event history of a finished run, also weeks later | I can do a post-mortem of a failed or odd run |
| US-05 | see the same kinds of events for every agent type | the dashboard doesn't need a view per harness |

## 8. Not Doing (and Why)

- **Token deltas.** Block-level is live enough. See TD-06.
- **Mongo change streams, in-memory fan-out, GCS tailing, Pub/Sub event bus.** See TD-02 to TD-05.
  Pub/Sub would decouple agents from ape-tasks' uptime, but adds a hop and infrastructure that one
  user doesn't need.
- **Reading or writing task status.** That's F02 and the overview feature. Keeping them apart
  means the overview stays a cheap Mongo query and this feature can be replaced without
  touching task status.
- **Server-side redaction.** The agent knows what's a secret in its own context. The service
  would only be guessing.
- **High availability of Valkey.** One replica, with GCS as the archive. Losing the live buffer
  during a Valkey restart is acceptable for a personal dashboard.
- **Query-string auth for SSE.** See TD-11.

## 9. Success Criteria

| # | Criterion | Notes |
|---|-----------|-------|
| SC-01 | A valid batch is appended in order. The response gives `appended`, `duplicates` and `lastEntryId`. | |
| SC-02 | Re-sending the same batch appends nothing and reports every event as a duplicate. | Store test against a real Valkey (container), or reasoning in review. |
| SC-03 | Invalid batches (shape, unknown kind, sizes, non-increasing seq) → one 400 listing every problem. Nothing is appended. | Table-driven unit tests. |
| SC-04 | Unknown task → 404 on all three endpoints. | |
| SC-05 | `GET /stream` with no `Last-Event-ID` sends all existing events, then new ones within 1 s of being appended. | |
| SC-06 | `GET /stream` with `Last-Event-ID` sends only later events: no gap, no duplicate. | |
| SC-07 | Heartbeats are sent every 15 s on an idle stream. A client disconnect releases its Valkey connection. | Check the connection count in Valkey. |
| SC-08 | A `run.ended` event leads to `events.json` in the task's GCS folder, containing every event with its entry id. | |
| SC-09 | `GET /events` reads Valkey while the stream exists and GCS afterwards, with the same cursors. | |
| SC-10 | All Valkey access is in a `TaskEventsStore`, all GCS access in the bucket API class (`AGENTS.md`). | |
| SC-11 | In dev, with `agent-coder` sending events: a dashboard-like client (e.g. curl with `-N`) follows a real run from start to `run.ended`. | Needs the `agent-coder` side. |
| SC-12 | [api-endpoints.md](../interfaces/api-endpoints.md), the features [README](./README.md) and [concept.md](../concept.md) are updated. | |

## 10. Open Questions

| # | Question | Notes |
|---|----------|-------|
| OQ-01 | What archives a run that never sends `run.ended` (pod OOM-killed, evicted)? | Options: archive also when F02 receives `ERRORED`/`COMPLETED` (couples the features, internally only), a periodic sweep of streams idle for more than X hours, or accept that only `trace.json` exists for those (if even that was written). |
| OQ-02 | Should ape-tasks accept events for a task whose status is `COMPLETED`? | This proposal says yes (it doesn't read status, TD-12). The alternative is to reject them, which needs F02 data. |
| OQ-03 | Exact truncation limit for `tool_result` content in the agent. | 32 KB per event is the server limit. 8 KB of content is probably enough to understand a run. |
| OQ-04 | Should `usage` in `run.ended` have a fixed schema (tokens, cost)? | Free-form object for now. Fix it once a second harness reports usage. |
| OQ-05 | Is storing redacted reasoning and tool output in Valkey and GCS acceptable for repos beyond my own? | Fine for a personal tool on my own repos. Before other teams' repos are used, check against DR's IT- og informationssikkerhedshåndbog. |

## 11. Ideas for Future Versions

- **Dashboard "follow all"**: one SSE connection that multiplexes the streams of all running tasks (needs `XREAD` on several keys).
- **Search across runs**: index archived `events.json` (e.g. tool names, errors) to answer "which runs failed on `npm test`?".
- **Steering**: a channel back to the agent (answer a question, stop a run), using the same task-scoped auth.
- **Cost view**: aggregate `run.ended.usage` per task, repo and agent type.
- **Scale-out**: with Valkey holding the state, `ape-tasks` can run with `replicas > 1` without changes to this feature.
