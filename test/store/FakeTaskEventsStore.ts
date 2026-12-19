import { AgentEvent, ArchivedEvent } from "../../src/model/AgentEvent";
import { FakeTaskEventsReader } from "./FakeTaskEventsReader";
import { isEntryIdAfter } from "../../src/util/EntryId";
import { AppendEventsInput, AppendEventsResult } from "../../src/store/TaskEventsStore";

/**
 * In-memory stand-in for TaskEventsStore. Mimics the duplicate check on (runId, seq) and the entry ids.
 */
export class FakeTaskEventsStore {

    streams: { [taskId: string]: { entryId: string, event: AgentEvent }[] } = {};      // Appended entries, by task.
    lastSeqs: { [key: string]: number } = {};                                           // Last accepted seq, by "taskId/runId".
    failWith?: Error;                                                                   // If set, appendEvents fails with this error.
    readFailWith?: Error;                                                               // If set, findAllEvents fails with this error.

    reader: FakeTaskEventsReader = new FakeTaskEventsReader([]);                        // The reader handed out by openReader.

    private counter = 0;                                                                // Used to mint increasing entry ids.

    async appendEvents(input: AppendEventsInput): Promise<AppendEventsResult> {

        if (this.failWith) throw this.failWith;

        const stream = this.streams[input.taskId] ?? (this.streams[input.taskId] = []);
        const result: AppendEventsResult = { appended: 0, duplicates: 0, lastEntryId: null };

        for (const event of input.events) {

            const key = `${input.taskId}/${event.runId}`;

            if (key in this.lastSeqs && event.seq <= this.lastSeqs[key]) {
                result.duplicates++;
                continue;
            }

            const entryId = `1733566500000-${this.counter++}`;

            stream.push({ entryId, event });
            this.lastSeqs[key] = event.seq;
            result.appended++;
            result.lastEntryId = entryId;
        }

        return result;
    }

    async findAllEvents(taskId: string): Promise<ArchivedEvent[]> {

        if (this.readFailWith) throw this.readFailWith;

        return (this.streams[taskId] ?? []).map(entry => ({ entryId: entry.entryId, ...entry.event }));
    }

    async findEventsAfter(input: { taskId: string, afterEntryId: string, limit: number }): Promise<ArchivedEvent[] | null> {

        if (this.readFailWith) throw this.readFailWith;

        if (!(input.taskId in this.streams)) return null;

        return (await this.findAllEvents(input.taskId)).filter(e => isEntryIdAfter(e.entryId, input.afterEntryId)).slice(0, input.limit);
    }

    async openReader(input: { taskId: string }): Promise<FakeTaskEventsReader> {

        return this.reader;
    }
}
