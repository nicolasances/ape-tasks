import assert from "assert";
import { TimedCache } from "../../src/util/TimedCache";

describe("TimedCache", () => {

    it("loads the value on the first call", async () => {

        const cache = new TimedCache<string>({ ttlMs: 1000, clock: () => 0 });

        const value = await cache.get(async () => "a");

        assert.strictEqual(value, "a");
    });

    it("serves the cached value until the ttl has passed", async () => {

        let now = 0;
        let loads = 0;
        const cache = new TimedCache<number>({ ttlMs: 1000, clock: () => now });
        const loader = async () => ++loads;

        await cache.get(loader);
        now = 999;
        const cached = await cache.get(loader);

        assert.strictEqual(cached, 1);
        assert.strictEqual(loads, 1);
    });

    it("loads again once the ttl has passed", async () => {

        let now = 0;
        let loads = 0;
        const cache = new TimedCache<number>({ ttlMs: 1000, clock: () => now });
        const loader = async () => ++loads;

        await cache.get(loader);
        now = 1000;
        const reloaded = await cache.get(loader);

        assert.strictEqual(reloaded, 2);
    });

    it("shares one load between concurrent callers", async () => {

        let loads = 0;
        const cache = new TimedCache<number>({ ttlMs: 1000, clock: () => 0 });
        const loader = async () => { loads++; await new Promise(resolve => setTimeout(resolve, 5)); return loads; };

        const values = await Promise.all([cache.get(loader), cache.get(loader), cache.get(loader)]);

        assert.deepStrictEqual(values, [1, 1, 1]);
        assert.strictEqual(loads, 1);
    });

    it("does not cache a failed load, and the next call tries again", async () => {

        let loads = 0;
        const cache = new TimedCache<number>({ ttlMs: 1000, clock: () => 0 });
        const loader = async () => { if (++loads === 1) throw new Error("boom"); return loads; };

        await assert.rejects(cache.get(loader), /boom/);
        const value = await cache.get(loader);

        assert.strictEqual(value, 2);
    });

    it("makes every concurrent caller fail when the shared load fails", async () => {

        const cache = new TimedCache<number>({ ttlMs: 1000, clock: () => 0 });
        const loader = async () => { await new Promise(resolve => setTimeout(resolve, 5)); throw new Error("boom"); };

        const results = await Promise.allSettled([cache.get(loader), cache.get(loader)]);

        assert.deepStrictEqual(results.map(result => result.status), ["rejected", "rejected"]);
    });
});
