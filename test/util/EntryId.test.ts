import assert from "assert";
import { ENTRY_ID_FORMAT, isEntryIdAfter } from "../../src/util/EntryId";

describe("EntryId", () => {

    it("accepts {ms}-{seq} and rejects anything else", () => {

        assert.ok(ENTRY_ID_FORMAT.test("1733566502120-0"));
        assert.ok(!ENTRY_ID_FORMAT.test("1733566502120"));
        assert.ok(!ENTRY_ID_FORMAT.test("abc-1"));
    });

    it("orders by milliseconds first, numerically", () => {

        assert.ok(isEntryIdAfter("1000-0", "999-5"));
        assert.ok(!isEntryIdAfter("999-5", "1000-0"));
    });

    it("orders by sequence within the same millisecond, numerically", () => {

        assert.ok(isEntryIdAfter("1000-10", "1000-9"));
        assert.ok(!isEntryIdAfter("1000-9", "1000-10"));
    });

    it("is strict: an id is not after itself", () => {

        assert.ok(!isEntryIdAfter("1000-1", "1000-1"));
    });

    it("everything is after 0-0", () => {

        assert.ok(isEntryIdAfter("0-1", "0-0"));
    });
});
