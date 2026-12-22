import { getHyperscalerConfiguration, SupportedHyperscalers, TotoMicroservice, TotoMicroserviceConfiguration } from 'totoms';
import { ControllerConfig } from "./Config";
import { GetGitHubIssues } from './dlg/GetGitHubIssues';
import { GetGitHubRepo } from './dlg/GetGitHubRepo';
import { GetGitHubRepoIssues } from './dlg/GetGitHubRepoIssues';
import { GetGitHubRepos } from './dlg/GetGitHubRepos';
import { GetTaskEventStream } from './dlg/GetTaskEventStream';
import { GetTaskEvents } from './dlg/GetTaskEvents';
import { GetTasks } from './dlg/GetTasks';
import { PostTask } from './dlg/PostTask';
import { PostTaskEvents } from './dlg/PostTaskEvents';
import { PostTaskUpdate } from './dlg/PostTaskUpdate';

const config: TotoMicroserviceConfiguration = {
    serviceName: "ape-tasks",
    basePath: '/apetasks',
    environment: {
        hyperscaler: process.env.HYPERSCALER as SupportedHyperscalers || "gcp",
        hyperscalerConfiguration: getHyperscalerConfiguration()
    },
    customConfiguration: ControllerConfig,
    apiConfiguration: {
        apiEndpoints: [
            { method: 'POST', path: '/tasks', delegate: PostTask },
            { method: 'GET', path: '/tasks', delegate: GetTasks },
            { method: 'POST', path: '/tasks/:taskId/updates', delegate: PostTaskUpdate, options: { scopes: ["task:update"] } },
            { method: 'POST', path: '/tasks/:taskId/events', delegate: PostTaskEvents, options: { scopes: ["events:write"] } },
            { method: 'GET', path: '/tasks/:taskId/events', delegate: GetTaskEvents },
            { method: 'GET', path: '/github/repos', delegate: GetGitHubRepos },
            { method: 'GET', path: '/github/repos/:name', delegate: GetGitHubRepo },
            { method: 'GET', path: '/github/repos/:name/issues', delegate: GetGitHubRepoIssues },
            { method: 'GET', path: '/github/issues', delegate: GetGitHubIssues },
        ],
        streamEndpoints: [
            { method: 'GET', path: '/tasks/:taskId/stream', delegate: GetTaskEventStream, options: { sseEndpoint: true } },
        ],
        apiOptions: { noCorrelationId: true }
    },
    messageBusConfiguration: {
        topics: [
            // Logical names must match the `topic` of the entries in src/util/TaskTypes.ts. The secret holds the Pub/Sub topic name (nicolasances/toto-terra#59).
            { logicalName: "agentCoderTasks", secret: "agent_coder_tasks_topic_name" },
        ],
    },
};

TotoMicroservice.init(config).then(microservice => {
    microservice.start();
});
