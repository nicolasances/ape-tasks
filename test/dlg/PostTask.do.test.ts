import assert from "assert";
import { Request } from "express";
import { MessageDestination, TotoControllerConfig, TotoMessage, TotoMessageBus } from "totoms";
import { AgentsDataBucketAPI, WriteTaskFileInput } from "../../src/api/AgentsDataBucketAPI";
import { GitHubAPI } from "../../src/api/GitHubAPI";
import { PostTask } from "../../src/dlg/PostTask";
import { TasksStore } from "../../src/store/TasksStore";
import { FakeTasksStore } from "../store/FakeTasksStore";

/**
 * Fake bucket that records the Task Files written, and the order of operations in a shared log.
 */
class FakeAgentsDataBucket {

    writes: WriteTaskFileInput[] = [];      // Task Files written, in order.
    log: string[];                          // Shared log of operations ("write", "publish").
    failWith?: Error;                       // If set, every write fails with this error.

    constructor({ log, failWith }: { log: string[], failWith?: Error }) {

        this.log = log;
        this.failWith = failWith;
    }

    /**
     * Records the write, or fails if configured to.
     */
    async writeTaskFile(input: WriteTaskFileInput): Promise<string> {

        if (this.failWith) throw this.failWith;

        this.writes.push(input);
        this.log.push("write");

        return `gs://pid-agents-data/${input.bucketPrefix}/${input.taskId}/task.json`;
    }
}

/**
 * Fake message bus that records published messages, and the order of operations in a shared log.
 */
class FakeMessageBus {

    published: { destination: MessageDestination, message: TotoMessage }[] = [];      // Messages published, in order.
    log: string[];                                                                    // Shared log of operations ("write", "publish").

    constructor({ log }: { log: string[] }) {

        this.log = log;
    }

    /**
     * Records the published message.
     */
    async publishMessage(destination: MessageDestination, message: TotoMessage): Promise<void> {

        this.published.push({ destination, message });
        this.log.push("publish");
    }
}

/**
 * Runs a request through parseRequest and do, like the totoms controller does.
 */
async function postTask(delegate: PostTask, body: any) {

    return delegate.processRequest(delegate.parseRequest({ body } as Request));
}

describe("PostTask.do", () => {

    const codingBody = { type: "coding", payload: { repoURL: "https://github.com/a/b.git", issueURL: "https://github.com/a/b/issues/3" } };

    it("writes the Task File under the coder/ prefix with exactly agent-coder's TaskSpec", async () => {

        const log: string[] = [];
        const bucket = new FakeAgentsDataBucket({ log });
        const delegate = new PostTask(new FakeMessageBus({ log }) as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: bucket as unknown as AgentsDataBucketAPI, tasksStore: new FakeTasksStore({ log }) as unknown as TasksStore });

        const response = await postTask(delegate, codingBody);

        assert.strictEqual(bucket.writes.length, 1);
        assert.strictEqual(bucket.writes[0].bucketPrefix, "coder");
        assert.strictEqual(bucket.writes[0].taskId, response.taskId);
        assert.deepStrictEqual(bucket.writes[0].content, { taskId: response.taskId, repoURL: "https://github.com/a/b.git", issueURL: "https://github.com/a/b/issues/3" });
    });

    it("writes baseBranch in the Task File when it is sent", async () => {

        const log: string[] = [];
        const bucket = new FakeAgentsDataBucket({ log });
        const delegate = new PostTask(new FakeMessageBus({ log }) as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: bucket as unknown as AgentsDataBucketAPI, tasksStore: new FakeTasksStore({ log }) as unknown as TasksStore });

        await postTask(delegate, { type: "coding", payload: { repoURL: "r", issueURL: "i", baseBranch: "develop" } });

        assert.strictEqual(bucket.writes[0].content.baseBranch, "develop");
    });

    it("publishes a taskRequested message with the taskId on the agentCoderTasks topic", async () => {

        const log: string[] = [];
        const bus = new FakeMessageBus({ log });
        const delegate = new PostTask(bus as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: new FakeAgentsDataBucket({ log }) as unknown as AgentsDataBucketAPI, tasksStore: new FakeTasksStore({ log }) as unknown as TasksStore });

        const response = await postTask(delegate, codingBody);

        assert.strictEqual(bus.published.length, 1);
        assert.strictEqual(bus.published[0].destination.topic, "agentCoderTasks");
        assert.strictEqual(bus.published[0].message.type, "taskRequested");
        assert.strictEqual(bus.published[0].message.id, response.taskId);
        assert.deepStrictEqual(bus.published[0].message.data, { taskId: response.taskId });
    });

    it("writes the Task File, then inserts the task record, then publishes the message", async () => {

        const log: string[] = [];
        const delegate = new PostTask(new FakeMessageBus({ log }) as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: new FakeAgentsDataBucket({ log }) as unknown as AgentsDataBucketAPI, tasksStore: new FakeTasksStore({ log }) as unknown as TasksStore });

        await postTask(delegate, codingBody);

        assert.deepStrictEqual(log, ["write", "insert", "publish"]);
    });

    it("responds with the minted taskId (YYYY.MM.DD-hash) and the Task File URI", async () => {

        const log: string[] = [];
        const delegate = new PostTask(new FakeMessageBus({ log }) as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: new FakeAgentsDataBucket({ log }) as unknown as AgentsDataBucketAPI, tasksStore: new FakeTasksStore({ log }) as unknown as TasksStore });

        const response = await postTask(delegate, codingBody);

        assert.match(response.taskId, /^\d{4}\.\d{2}\.\d{2}-[0-9a-f]{8}$/);
        assert.strictEqual(response.taskFile, `gs://pid-agents-data/coder/${response.taskId}/task.json`);
    });

    it("mints a different taskId for each request", async () => {

        const log: string[] = [];
        const delegate = new PostTask(new FakeMessageBus({ log }) as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: new FakeAgentsDataBucket({ log }) as unknown as AgentsDataBucketAPI, tasksStore: new FakeTasksStore({ log }) as unknown as TasksStore });

        const first = await postTask(delegate, codingBody);
        const second = await postTask(delegate, codingBody);

        assert.notStrictEqual(first.taskId, second.taskId);
    });

    it("fails and publishes nothing when the Task File write fails", async () => {

        const log: string[] = [];
        const bus = new FakeMessageBus({ log });
        const delegate = new PostTask(bus as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: new FakeAgentsDataBucket({ log, failWith: new Error("403 Forbidden") }) as unknown as AgentsDataBucketAPI, tasksStore: new FakeTasksStore({ log }) as unknown as TasksStore });

        await assert.rejects(postTask(delegate, codingBody), /403 Forbidden/);

        assert.strictEqual(bus.published.length, 0);
    });

    it("inserts a REQUESTED task record with the agentType taken from the registry", async () => {

        const log: string[] = [];
        const store = new FakeTasksStore({ log });
        const delegate = new PostTask(new FakeMessageBus({ log }) as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: new FakeAgentsDataBucket({ log }) as unknown as AgentsDataBucketAPI, tasksStore: store as unknown as TasksStore });

        const response = await postTask(delegate, codingBody);

        assert.strictEqual(store.tasks.length, 1);
        assert.strictEqual(store.tasks[0].taskId, response.taskId);
        assert.strictEqual(store.tasks[0].taskType, "coding");
        assert.strictEqual(store.tasks[0].agentType, "agent-coder");
        assert.strictEqual(store.tasks[0].taskFile, response.taskFile);
        assert.strictEqual(store.tasks[0].status, "REQUESTED");
        assert.ok(store.tasks[0].createdAt instanceof Date);
        assert.deepStrictEqual(store.tasks[0].updates, []);
    });

    it("fails and publishes nothing when the task record insert fails", async () => {

        const log: string[] = [];
        const bus = new FakeMessageBus({ log });
        const delegate = new PostTask(bus as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: new FakeAgentsDataBucket({ log }) as unknown as AgentsDataBucketAPI, tasksStore: new FakeTasksStore({ log, failWith: new Error("mongo down") }) as unknown as TasksStore });

        await assert.rejects(postTask(delegate, codingBody), /mongo down/);

        assert.strictEqual(bus.published.length, 0);
    });

    it("inserts no task record when the Task File write fails", async () => {

        const log: string[] = [];
        const store = new FakeTasksStore({ log });
        const delegate = new PostTask(new FakeMessageBus({ log }) as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: new FakeAgentsDataBucket({ log, failWith: new Error("403 Forbidden") }) as unknown as AgentsDataBucketAPI, tasksStore: store as unknown as TasksStore });

        await assert.rejects(postTask(delegate, codingBody), /403 Forbidden/);

        assert.strictEqual(store.tasks.length, 0);
    });

    describe("what the task is about", () => {

        /**
         * Fake GitHub client that answers with a title, or fails if configured to. Records the issues looked up.
         */
        class FakeGitHubAPI {

            lookups: any[] = [];            // Issues looked up, in order.
            title: string = "Task tiles on the dashboard";
            failWith?: Error;               // If set, every lookup fails with this error.

            async findIssueTitle(issue: any): Promise<string> {

                this.lookups.push(issue);

                if (this.failWith) throw this.failWith;

                return this.title;
            }
        }

        function newDelegate(log: string[], store: FakeTasksStore, github: FakeGitHubAPI, bus: FakeMessageBus = new FakeMessageBus({ log })) {

            return new PostTask(bus as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: new FakeAgentsDataBucket({ log }) as unknown as AgentsDataBucketAPI, tasksStore: store as unknown as TasksStore, githubAPI: github as unknown as GitHubAPI });
        }

        it("stores repoURL, issueURL, issueNumber and issueTitle on the record", async () => {

            const log: string[] = [];
            const store = new FakeTasksStore({ log });

            await postTask(newDelegate(log, store, new FakeGitHubAPI()), codingBody);

            assert.strictEqual(store.tasks[0].repoURL, "https://github.com/a/b.git");
            assert.strictEqual(store.tasks[0].issueURL, "https://github.com/a/b/issues/3");
            assert.strictEqual(store.tasks[0].issueNumber, 3);
            assert.strictEqual(store.tasks[0].issueTitle, "Task tiles on the dashboard");
        });

        it("looks the title up for the owner, repo and number of the issue URL", async () => {

            const log: string[] = [];
            const github = new FakeGitHubAPI();

            await postTask(newDelegate(log, new FakeTasksStore({ log }), github), codingBody);

            assert.deepStrictEqual(github.lookups, [{ owner: "a", repo: "b", issueNumber: 3 }]);
        });

        it("still records and publishes the task, without a title, when the lookup fails", async () => {

            const log: string[] = [];
            const store = new FakeTasksStore({ log });
            const bus = new FakeMessageBus({ log });
            const github = new FakeGitHubAPI();
            github.failWith = new Error("GitHub answered 503");

            await postTask(newDelegate(log, store, github, bus), codingBody);

            assert.strictEqual(store.tasks.length, 1);
            assert.strictEqual(store.tasks[0].issueTitle, undefined);
            assert.strictEqual(store.tasks[0].issueNumber, 3);
            assert.strictEqual(bus.published.length, 1);
        });

        it("records the task without number and title, and makes no lookup, when issueURL is not a GitHub issue URL", async () => {

            const log: string[] = [];
            const store = new FakeTasksStore({ log });
            const github = new FakeGitHubAPI();

            await postTask(newDelegate(log, store, github), { type: "coding", payload: { repoURL: "r", issueURL: "https://gitlab.com/a/b/issues/3" } });

            assert.strictEqual(github.lookups.length, 0);
            assert.strictEqual(store.tasks[0].issueNumber, undefined);
            assert.strictEqual(store.tasks[0].issueTitle, undefined);
            assert.strictEqual(store.tasks[0].issueURL, "https://gitlab.com/a/b/issues/3");
        });

        it("looks the title up before the record is inserted, and leaves the Task File unchanged", async () => {

            const log: string[] = [];
            const bucket = new FakeAgentsDataBucket({ log });
            const github = new FakeGitHubAPI();
            const originalLookup = github.findIssueTitle.bind(github);
            github.findIssueTitle = async (issue: any) => { log.push("lookup"); return originalLookup(issue); };
            const delegate = new PostTask(new FakeMessageBus({ log }) as unknown as TotoMessageBus, {} as TotoControllerConfig, { bucketAPI: bucket as unknown as AgentsDataBucketAPI, tasksStore: new FakeTasksStore({ log }) as unknown as TasksStore, githubAPI: github as unknown as GitHubAPI });

            const response = await postTask(delegate, codingBody);

            assert.ok(log.indexOf("lookup") < log.indexOf("insert"));
            assert.deepStrictEqual(bucket.writes[0].content, { taskId: response.taskId, repoURL: "https://github.com/a/b.git", issueURL: "https://github.com/a/b/issues/3" });
        });
    });
});
