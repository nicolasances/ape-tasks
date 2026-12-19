import { Storage } from "@google-cloud/storage";
import { ArchivedEvent } from "../model/AgentEvent";

/**
 * Client for the agents-data bucket (gs://{GCP_PID}-agents-data), where agents read their Task Files.
 * The only place in ape-tasks that talks to the bucket.
 */
export class AgentsDataBucketAPI {

    private bucketName: string;         // Name of the agents-data bucket: {projectId}-agents-data.
    private storage: Storage;           // GCS client.

    /**
     * @param {AgentsDataBucketAPIInput} input - the GCP project id and, optionally, the GCS client to use (defaults to a new Storage client)
     */
    constructor({ projectId, storage }: AgentsDataBucketAPIInput) {

        if (!projectId) throw new Error("No GCP project id provided: is the GCP_PID environment variable set?");

        this.bucketName = `${projectId}-agents-data`;
        this.storage = storage ?? new Storage();
    }

    /**
     * Writes a Task File as JSON to {bucketPrefix}/{taskId}/task.json.
     *
     * @param {WriteTaskFileInput} input - where to write the Task File and its content
     *
     * @returns {string} the gs:// URI of the written Task File
     */
    async writeTaskFile({ bucketPrefix, taskId, content }: WriteTaskFileInput): Promise<string> {

        const path = `${bucketPrefix}/${taskId}/task.json`;

        await this.storage.bucket(this.bucketName).file(path).save(JSON.stringify(content), { contentType: "application/json", resumable: false });

        return `gs://${this.bucketName}/${path}`;
    }

    /**
     * Writes the archive of a task's events as a JSON array to {bucketPrefix}/{taskId}/events.json, overwriting the previous archive.
     *
     * @param {WriteEventsFileInput} input - where to write the archive and the events in it
     *
     * @returns {string} the gs:// URI of the written file
     */
    async writeEventsFile(input: WriteEventsFileInput): Promise<string> {

        const path = eventsFilePath(input);

        await this.storage.bucket(this.bucketName).file(path).save(JSON.stringify(input.events), { contentType: "application/json", resumable: false });

        return `gs://${this.bucketName}/${path}`;
    }

    /**
     * Reads the archive of a task's events.
     *
     * @param {EventsFileLocation} input - the task whose archive is read
     *
     * @returns {Promise<ArchivedEvent[] | null>} the archived events, or null if the task has no archive
     */
    async readEventsFile(input: EventsFileLocation): Promise<ArchivedEvent[] | null> {

        const file = this.storage.bucket(this.bucketName).file(eventsFilePath(input));

        const [exists] = await file.exists();

        if (!exists) return null;

        const [content] = await file.download();

        return JSON.parse(content.toString("utf8"));
    }
}

/**
 * @param {EventsFileLocation} location - the task
 *
 * @returns {string} the path of the task's events.json in the bucket
 */
function eventsFilePath(location: EventsFileLocation): string {

    return `${location.bucketPrefix}/${location.taskId}/events.json`;
}

export interface AgentsDataBucketAPIInput {
    projectId: string;          // GCP project id (GCP_PID). The bucket is {projectId}-agents-data.
    storage?: Storage;          // Optional GCS client. Defaults to a new Storage client with application default credentials.
}

export interface WriteTaskFileInput {
    bucketPrefix: string;       // Folder of the agent in the bucket, e.g. "coder".
    taskId: string;             // Id of the task: the Task File goes under {bucketPrefix}/{taskId}/.
    content: any;               // Content of task.json, serialized as JSON.
}

export interface EventsFileLocation {
    bucketPrefix: string;       // Folder of the agent in the bucket, e.g. "coder".
    taskId: string;             // Id of the task: events.json is under {bucketPrefix}/{taskId}/.
}

export interface WriteEventsFileInput extends EventsFileLocation {
    events: ArchivedEvent[];    // Every event of the task so far, with its entry id, in stream order.
}
