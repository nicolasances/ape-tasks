/**
 * Keeps one value in memory for a limited time.
 *
 * Rules:
 * - the value is loaded by the caller's loader, on the first call and again once the ttl has passed.
 * - concurrent callers share one load.
 * - a failed load is not cached: every caller waiting on it fails, and the next call tries again.
 */
export class TimedCache<T> {

    private ttlMs: number;                      // How long a loaded value is served.
    private clock: () => number;                // Current time in milliseconds.
    private value?: { loadedAt: number; data: T };      // The cached value, if any.
    private pendingLoad?: Promise<T>;           // The load in progress, shared by the callers that arrive meanwhile.

    /**
     * @param {TimedCacheInput} input - the ttl and, for tests, the clock
     */
    constructor({ ttlMs, clock }: TimedCacheInput) {

        this.ttlMs = ttlMs;
        this.clock = clock ?? Date.now;
    }

    /**
     * Returns the cached value, loading it first if there is none or it has expired.
     *
     * @param {() => Promise<T>} loader - loads a fresh value
     *
     * @returns {Promise<T>} the value
     */
    async get(loader: () => Promise<T>): Promise<T> {

        if (this.value && this.clock() - this.value.loadedAt < this.ttlMs) return this.value.data;

        if (!this.pendingLoad) {

            this.pendingLoad = this.load(loader);
        }

        return this.pendingLoad;
    }

    /**
     * Runs the loader, stores its value and, on success or failure, ends the shared load.
     *
     * @param {() => Promise<T>} loader - loads a fresh value
     *
     * @returns {Promise<T>} the loaded value
     */
    private async load(loader: () => Promise<T>): Promise<T> {

        try {

            const data = await loader();

            this.value = { loadedAt: this.clock(), data };

            return data;

        } finally {

            this.pendingLoad = undefined;
        }
    }
}

interface TimedCacheInput {
    ttlMs: number;                  // How long a loaded value is served, in milliseconds.
    clock?: () => number;           // Current time in milliseconds. Defaults to Date.now.
}
