# Features

| Feature | Description | Status |
| ------- | ----------- | ------ |
| [`POST /tasks`](./post-tasks.md) | Start an agent task with a `{ type, payload }` request. Only `coding` tasks (`agent-coder`) for now. | ![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square) |
| [`POST /tasks/{taskId}/updates`](./F02-task-status-updates.md) | Agents report task status (`STARTED`, `ERRORED`, `COMPLETED`). Tasks are recorded in Mongo, and `POST /tasks` creates the record. | ![Status](https://img.shields.io/badge/status-implemented-brightgreen?style=flat-square) |
