import { StreamEntry } from "../../src/store/TaskEventsStore";

/**
 * In-memory stand-in for TaskEventsReader. Answers readAfter with scripted batches, then blocks like an idle XREAD until closed.
 */
export class FakeTaskEventsReader {

    reads: string[] = [];                               // The entry id each readAfter call was made after, in order.
    closeCount = 0;                                     // Number of times close was called.
    batches: StreamEntry[][];                           // Scripted answers: one batch per call. An empty batch is a timeout.

    private unblock?: () => void;                       // Releases the readAfter call currently blocked, if any.

    constructor(batches: StreamEntry[][]) {

        this.batches = batches;
    }

    async readAfter(afterEntryId: string): Promise<StreamEntry[]> {

        this.reads.push(afterEntryId);

        const batch = this.batches.shift();

        if (batch) return batch;

        await new Promise<void>(resolve => { this.unblock = resolve; });

        return [];
    }

    close(): void {

        this.closeCount++;
        this.unblock?.();
    }
}
