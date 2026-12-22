import { Request } from "express";
import { MessageDestination, TotoControllerConfig, TotoDelegate, TotoMessage, TotoMessageBus, UserContext, ValidationError } from "totoms";
import { AgentsDataBucketAPI } from "../api/AgentsDataBucketAPI";
import { GitHubAPI } from "../api/GitHubAPI";
import { EVENTS } from "../evt/Events";
import { findTaskType, supportedTaskTypes } from "../util/TaskTypes";
import { newTaskId } from "../util/TaskId";
import { GitHubIssue, parseGitHubIssueURL } from "../util/GitHubIssueURL";
import { Task } from "../model/Task";
import { TasksStore } from "../store/TasksStore";
import { ControllerConfig } from "../Config";

const ALLOWED_ENVELOPE_FIELDS = ["type", "payload"];
const TASK_REQUESTED = EVENTS.taskRequested;

/**
 * POST /tasks: starts an agent task.
 *
 * The request says which kind of task it is (type) and carries the task-specific data (payload).
 * See docs/features/post-tasks.md.
 */
export class PostTask extends TotoDelegate<PostTaskRequest, PostTaskResponse> {

    private bucketAPI?: AgentsDataBucketAPI;        // Client for the agents-data bucket. Created on first use unless one is injected.
    private tasksStore?: TasksStore;                // Store of the task records. Created on first use unless one is injected.
    private githubAPI?: GitHubAPI;                  // Client for GitHub, to read the issue title. Created on first use unless one is injected.

    /**
     * The constructor signature is dictated by totoms, which instantiates delegates with (messageBus, config).
     *
     * @param {TotoMessageBus} messageBus - the totoms message bus, used to publish the Task Message
     * @param {TotoControllerConfig} config - the service configuration
     * @param {PostTaskDependencies} dependencies - optional collaborators, for tests. Default to real ones.
     */
    constructor(messageBus: TotoMessageBus, config: TotoControllerConfig, dependencies?: PostTaskDependencies) {

        super(messageBus, config);

        this.bucketAPI = dependencies?.bucketAPI;
        this.tasksStore = dependencies?.tasksStore;
        this.githubAPI = dependencies?.githubAPI;
    }

    /**
     * Starts the task.
     *
     * Steps:
     * - mints a taskId (YYYY.MM.DD-hash, see newTaskId)
     * - writes the Task File to the agents-data bucket, under the task type's prefix
     * - reads the issue title from GitHub, best effort: any failure is logged and the task is created without a title
     * - inserts the task record (status REQUESTED, with repoURL, issueURL, issueNumber and issueTitle) in Mongo, so that it exists before any agent can report on it
     * - only then publishes the Task Message (type taskRequested, data { taskId }) on the task type's topic
     *
     * If the Task File write or the record insert fails, the error propagates (500) and nothing is published.
     * Known gap: totoms 2.5.0 swallows publish errors, so a failed publish still returns success.
     *
     * @param {PostTaskRequest} req - the validated request
     * @param {UserContext} userContext - the caller
     *
     * @returns {PostTaskResponse} the minted taskId and the location of the Task File
     */
    async do(req: PostTaskRequest, userContext?: UserContext): Promise<PostTaskResponse> {

        const taskType = findTaskType(req.type)!;
        const taskId = newTaskId(new Date());

        const taskFile = await this.getBucketAPI().writeTaskFile({ bucketPrefix: taskType.bucketPrefix, taskId, content: taskType.toTaskFile(taskId, req.payload) });

        const issue = parseGitHubIssueURL(req.payload.issueURL);
        const issueTitle = issue ? await this.findIssueTitle(issue) : undefined;

        await (await this.getTasksStore()).insertTask(new Task({ taskId, taskType: req.type, agentType: taskType.agentType, taskFile, status: "REQUESTED", createdAt: new Date(), updates: [], repoURL: req.payload.repoURL, issueURL: req.payload.issueURL, issueNumber: issue?.issueNumber, issueTitle }));

        const message: TotoMessage = { timestamp: new Date().toISOString(), cid: this.cid ?? taskId, id: taskId, type: TASK_REQUESTED, msg: `Task ${taskId} of type ${req.type} requested`, data: { taskId } };

        await this.messageBus.publishMessage(new MessageDestination({ topic: taskType.topic }), message);

        return { taskId, taskFile };
    }

    /**
     * Reads the title of the issue. Best effort: a failure (secret, network, timeout, error status) is logged and gives no title.
     *
     * @param {GitHubIssue} issue - the issue
     *
     * @returns {Promise<string | undefined>} the title, or undefined if it could not be read
     */
    private async findIssueTitle(issue: GitHubIssue): Promise<string | undefined> {

        try {

            return await this.getGitHubAPI().findIssueTitle(issue);

        } catch (error) {

            console.error(`Could not read the title of issue ${issue.owner}/${issue.repo}#${issue.issueNumber}, the task is created without it: ${(error as Error).message}`);

            return undefined;
        }
    }

    /**
     * Returns the GitHub client, creating it on first use.
     *
     * @returns {GitHubAPI} the GitHub client
     */
    private getGitHubAPI(): GitHubAPI {

        if (!this.githubAPI) this.githubAPI = new GitHubAPI({ tokenProvider: () => (this.config as ControllerConfig).getGitHubToken() });

        return this.githubAPI;
    }

    /**
     * Returns the agents-data bucket client, creating it from GCP_PID on first use.
     * Created lazily so that a missing GCP_PID fails the request rather than the service start.
     *
     * @returns {AgentsDataBucketAPI} the bucket client
     */
    private getBucketAPI(): AgentsDataBucketAPI {

        if (!this.bucketAPI) this.bucketAPI = new AgentsDataBucketAPI({ projectId: process.env.GCP_PID ?? "" });

        return this.bucketAPI;
    }

    /**
     * Returns the tasks store, creating it from the service config on first use.
     *
     * @returns {Promise<TasksStore>} the tasks store
     */
    private async getTasksStore(): Promise<TasksStore> {

        if (!this.tasksStore) {

            const config = this.config as ControllerConfig;
            const db = await config.getMongoDb(config.getDBName());

            this.tasksStore = new TasksStore(db, config);
        }

        return this.tasksStore;
    }

    /**
     * Validates the request envelope and the payload, and extracts them.
     *
     * Rules:
     * - type and payload are required, payload must be an object. Other top-level fields are rejected.
     * - type must be a supported task type. If it isn't, the payload is not validated.
     * - the payload is validated by the task type's validator.
     * - all problems are reported together in one ValidationError (400).
     *
     * @param {Request} req - the HTTP request
     *
     * @returns {PostTaskRequest} the validated type and payload
     */
    parseRequest(req: Request): PostTaskRequest {

        const body = req.body ?? {};
        const type = body.type;
        const payload = body.payload;

        const problems: string[] = [];

        if (type === undefined) problems.push("type is required");
        else if (typeof type !== "string") problems.push("type must be a string");

        const isPayloadObject = typeof payload === "object" && payload !== null && !Array.isArray(payload);

        if (!isPayloadObject) problems.push("payload is required and must be an object");

        for (const field of Object.keys(body)) {
            if (!ALLOWED_ENVELOPE_FIELDS.includes(field)) problems.push(`Unknown field: ${field}`);
        }

        if (typeof type === "string") {

            const taskType = findTaskType(type);

            if (!taskType) problems.push(`Unsupported task type "${type}". Supported types: ${supportedTaskTypes().join(", ")}`);
            else if (isPayloadObject) problems.push(...taskType.validatePayload(payload));
        }

        if (problems.length > 0) throw new ValidationError(400, `Invalid request: ${problems.join("; ")}`);

        return { type, payload };
    }
}

interface PostTaskDependencies {
    bucketAPI?: AgentsDataBucketAPI;        // Client for the agents-data bucket. Defaults to one built from the GCP_PID environment variable.
    tasksStore?: TasksStore;                // Store of the task records. Defaults to one on the service database.
    githubAPI?: GitHubAPI;                  // Client for GitHub. Defaults to one reading the token from the service secrets.
}

interface PostTaskRequest {
    type: string;           // The task type, e.g. "coding". Always a supported type once parsed.
    payload: any;           // The task-specific data, validated against the task type's rules.
}

interface PostTaskResponse {
    taskId: string;         // The id minted for the task.
    taskFile: string;       // The gs:// URI of the Task File written for the agent.
}
