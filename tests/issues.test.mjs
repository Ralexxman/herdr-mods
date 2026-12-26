import assert from "node:assert/strict";
import { test } from "node:test";
import { listArgs, excerpt, sameRepo, ghError } from "../mods/issues/issues.js";

test("Mine narrows any Issue state to issues assigned to me", () => {
  assert.deepEqual(listArgs("closed", false).slice(0, 4), ["issue", "list", "--state", "closed"]);
  assert.ok(!listArgs("open", false).includes("--assignee"));
  assert.deepEqual(listArgs("all", true).slice(-2), ["--assignee", "@me"]);
});

test("excerpt keeps the first lines and marks the rest", () => {
  assert.equal(excerpt(null), "");
  assert.equal(excerpt("  \r\n "), "");
  assert.equal(excerpt("a\r\nb\n"), "a\nb");
  assert.equal(excerpt("1\n2\n3\n4\n5\n6\n7"), "1\n2\n3\n4\n5\n6\n…");
});

test("only a Linked pull request of the Issue's own repository opens in the PRs tab", () => {
  const issue = { url: "https://github.com/o/r/issues/5" };
  assert.equal(sameRepo(issue, { url: "https://github.com/o/r/pull/7" }), true);
  assert.equal(sameRepo(issue, { url: "https://github.com/o/r2/pull/7" }), false);
  assert.equal(sameRepo(issue, { url: "https://github.com/x/r/pull/7" }), false);
  assert.equal(sameRepo({}, { url: "https://github.com/o/r/pull/7" }), false);
});

test("gh failures become one readable line", () => {
  assert.equal(ghError({ stderr: "the 'o/r' repository has disabled issues" }), "Issues are disabled in this repository");
  assert.equal(ghError({ stderr: "To get started with GitHub CLI, please run:  gh auth login" }), "gh is not logged in here: run gh auth login");
  assert.equal(ghError({ stderr: "\n  boom\n" }), "boom");
  assert.equal(ghError({}), "gh failed");
});
