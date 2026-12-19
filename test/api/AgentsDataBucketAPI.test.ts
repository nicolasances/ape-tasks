import assert from "assert";
import { Storage } from "@google-cloud/storage";
import { AgentsDataBucketAPI } from "../../src/api/AgentsDataBucketAPI";

/**
 * Fake GCS client: records the bucket, object path, data and options of each save.
 */
function fakeStorage(saves: any[]): Storage {

    return {
        bucket: (bucketName: string) => ({
            file: (path: string) => ({
                save: async (data: string, options: any) => { saves.push({ bucketName, path, data, options }); },
            }),
        }),
    } as unknown as Storage;
}

describe("AgentsDataBucketAPI.writeTaskFile", () => {

    it("writes task.json as JSON to {projectId}-agents-data/{prefix}/{taskId}/ and returns its gs:// URI", async () => {

        const saves: any[] = [];
        const bucketAPI = new AgentsDataBucketAPI({ projectId: "totoexperiments", storage: fakeStorage(saves) });

        const taskFile = await bucketAPI.writeTaskFile({ bucketPrefix: "coder", taskId: "t-1", content: { taskId: "t-1", repoURL: "r", issueURL: "i" } });

        assert.strictEqual(taskFile, "gs://totoexperiments-agents-data/coder/t-1/task.json");
        assert.strictEqual(saves.length, 1);
        assert.strictEqual(saves[0].bucketName, "totoexperiments-agents-data");
        assert.strictEqual(saves[0].path, "coder/t-1/task.json");
        assert.deepStrictEqual(JSON.parse(saves[0].data), { taskId: "t-1", repoURL: "r", issueURL: "i" });
        assert.strictEqual(saves[0].options.contentType, "application/json");
    });

    it("refuses to be created without a project id", () => {

        assert.throws(() => new AgentsDataBucketAPI({ projectId: "", storage: fakeStorage([]) }), /GCP_PID/);
    });
});

describe("AgentsDataBucketAPI events.json", () => {

    const events = [{ entryId: "1733566502120-0", runId: "run-1", seq: 0, ts: "2026-12-07T10:15:02.120Z", kind: "thinking", text: "hm" }];

    it("writes the events as a JSON array to {prefix}/{taskId}/events.json, overwriting it", async () => {

        const saves: any[] = [];
        const bucketAPI = new AgentsDataBucketAPI({ projectId: "totoexperiments", storage: fakeStorage(saves) });

        const uri = await bucketAPI.writeEventsFile({ bucketPrefix: "coder", taskId: "t-1", events });

        assert.strictEqual(uri, "gs://totoexperiments-agents-data/coder/t-1/events.json");
        assert.strictEqual(saves[0].path, "coder/t-1/events.json");
        assert.deepStrictEqual(JSON.parse(saves[0].data), events);
        assert.strictEqual(saves[0].options.contentType, "application/json");
    });

    it("reads the events back from events.json", async () => {

        const storage = { bucket: () => ({ file: () => ({ exists: async () => [true], download: async () => [Buffer.from(JSON.stringify(events))] }) }) } as unknown as Storage;

        const read = await new AgentsDataBucketAPI({ projectId: "p", storage }).readEventsFile({ bucketPrefix: "coder", taskId: "t-1" });

        assert.deepStrictEqual(read, events);
    });

    it("answers null when there is no events.json", async () => {

        const storage = { bucket: () => ({ file: () => ({ exists: async () => [false] }) }) } as unknown as Storage;

        const read = await new AgentsDataBucketAPI({ projectId: "p", storage }).readEventsFile({ bucketPrefix: "coder", taskId: "t-1" });

        assert.strictEqual(read, null);
    });
});
