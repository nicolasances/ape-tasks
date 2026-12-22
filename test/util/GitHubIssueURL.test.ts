import assert from "assert";
import { parseGitHubIssueURL } from "../../src/util/GitHubIssueURL";

describe("parseGitHubIssueURL", () => {

    it("extracts owner, repo and number from a GitHub issue URL", () => {

        assert.deepStrictEqual(parseGitHubIssueURL("https://github.com/nicolasances/ape-ui/issues/3"), { owner: "nicolasances", repo: "ape-ui", issueNumber: 3 });
    });

    it("accepts dots, dashes and underscores in the repo name", () => {

        assert.deepStrictEqual(parseGitHubIssueURL("https://github.com/a-b/my_repo.v2/issues/120"), { owner: "a-b", repo: "my_repo.v2", issueNumber: 120 });
    });

    it("returns null for a URL that is not a GitHub issue URL", () => {

        assert.strictEqual(parseGitHubIssueURL("https://github.com/a/b/pull/3"), null);
        assert.strictEqual(parseGitHubIssueURL("https://gitlab.com/a/b/issues/3"), null);
        assert.strictEqual(parseGitHubIssueURL("https://github.com/a/b/issues/abc"), null);
        assert.strictEqual(parseGitHubIssueURL("https://github.com/a/b/issues/3/extra"), null);
        assert.strictEqual(parseGitHubIssueURL("https://evil.com/https://github.com/a/b/issues/3"), null);
        assert.strictEqual(parseGitHubIssueURL("not a url"), null);
    });
});
