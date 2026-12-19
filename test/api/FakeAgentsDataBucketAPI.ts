import { ArchivedEvent } from "../../src/model/AgentEvent";
import { WriteEventsFileInput } from "../../src/api/AgentsDataBucketAPI";

/**
 * In-memory stand-in for AgentsDataBucketAPI, for the events.json files.
 */
export class FakeAgentsDataBucketAPI {

    eventsFiles: { [path: string]: ArchivedEvent[] } = {};      // Written events.json files, by "{bucketPrefix}/{taskId}".
    writeFailWith?: Error;                                      // If set, writeEventsFile fails with this error.
    readFailWith?: Error;                                       // If set, readEventsFile fails with this error.

    async writeEventsFile(input: WriteEventsFileInput): Promise<string> {

        if (this.writeFailWith) throw this.writeFailWith;

        this.eventsFiles[`${input.bucketPrefix}/${input.taskId}`] = input.events;

        return `gs://b/${input.bucketPrefix}/${input.taskId}/events.json`;
    }

    async readEventsFile(input: { bucketPrefix: string, taskId: string }): Promise<ArchivedEvent[] | null> {

        if (this.readFailWith) throw this.readFailWith;

        return this.eventsFiles[`${input.bucketPrefix}/${input.taskId}`] ?? null;
    }
}
