# Features

| Feature | Description | Status |
| ------- | ----------- | ------ |
| [`POST /tasks`](./post-tasks.md) | Start an agent task with a `{ type, payload }` request. Only `coding` tasks (`agent-coder`) for now. | ![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square) |
| [`POST /tasks/{taskId}/updates`](./F02-task-status-updates.md) | Agents report task status (`STARTED`, `ERRORED`, `COMPLETED`). Tasks are recorded in Mongo, and `POST /tasks` creates the record. | ![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square) |
| [Agent reasoning stream](./F03-agent-reasoning-stream.md) | Agents push harness-agnostic events (`POST /tasks/{taskId}/events`). Clients follow them live over SSE (`GET /tasks/{taskId}/stream`) or read them back (`GET /tasks/{taskId}/events`). Valkey Streams, archived to GCS. | ![Status](https://img.shields.io/badge/status-in%20progress-yellow?style=flat-square) `POST /events` (#11), `GET /stream` (#12) |
