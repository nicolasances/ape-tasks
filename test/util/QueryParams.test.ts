import assert from "assert";
import { parseLimit, parseOptionalText } from "../../src/util/QueryParams";

describe("parseLimit", () => {

    it("returns the default when there is no limit", () => {

        const problems: string[] = [];

        assert.strictEqual(parseLimit({ raw: undefined, defaultLimit: 6, problems }), 6);
        assert.deepStrictEqual(problems, []);
    });

    it("returns the limit as a number", () => {

        const problems: string[] = [];

        assert.strictEqual(parseLimit({ raw: "25", defaultLimit: 6, problems }), 25);
        assert.deepStrictEqual(problems, []);
    });

    for (const raw of ["0", "101", "-1", "1.5", "abc", "", " 5", "1e1", ["1", "2"]]) {

        it(`reports ${JSON.stringify(raw)} as a problem`, () => {

            const problems: string[] = [];

            parseLimit({ raw, defaultLimit: 6, problems });

            assert.strictEqual(problems.length, 1);
            assert.match(problems[0], /limit must be an integer from 1 to 100/);
        });
    }
});

describe("parseOptionalText", () => {

    it("returns undefined when the parameter is absent", () => {

        const problems: string[] = [];

        assert.strictEqual(parseOptionalText({ raw: undefined, parameterName: "name", problems }), undefined);
        assert.deepStrictEqual(problems, []);
    });

    it("trims the text", () => {

        const problems: string[] = [];

        assert.strictEqual(parseOptionalText({ raw: "  erra ", parameterName: "name", problems }), "erra");
    });

    it("reports an empty text as a problem", () => {

        const problems: string[] = [];

        parseOptionalText({ raw: "   ", parameterName: "name", problems });

        assert.deepStrictEqual(problems, ["name must not be empty"]);
    });

    it("reports a repeated parameter as a problem", () => {

        const problems: string[] = [];

        parseOptionalText({ raw: ["a", "b"], parameterName: "name", problems });

        assert.deepStrictEqual(problems, ["name must be a single text"]);
    });
});
