# Features

| Feature | Description | Status |
| ------- | ----------- | ------ |
| [`POST /tasks`](./post-tasks.md) | Start an agent task with a `{ type, payload }` request. Only `coding` tasks (`agent-coder`) for now. | ![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square) |
| [`POST /tasks/{taskId}/updates`](./F02-task-status-updates.md) | Agents report task status (`STARTED`, `ERRORED`, `COMPLETED`). Tasks are recorded in Mongo, and `POST /tasks` creates the record. | ![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square) |
| [`GET /tasks`](./get-tasks.md) | List the tasks created in a time range (`from`, `to`) for the dashboard, with what each task is about (repo, issue, issue title) and when its latest run started and ended. | ![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square) |
| [Agent reasoning stream](./F03-agent-reasoning-stream.md) | Agents push harness-agnostic events (`POST /tasks/{taskId}/events`). Clients follow them live over SSE (`GET /tasks/{taskId}/stream`) or read them back (`GET /tasks/{taskId}/events`). Valkey Streams, archived to GCS. | ![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square) |
| [GitHub proxy](./github-proxy.md) | Read endpoints over the public repos and open issues of the GitHub owner, for ape-ui's New coding task page: `GET /github/repos`, `/github/repos/{name}`, `/github/repos/{name}/issues` and `/github/issues`. | ![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square) |
