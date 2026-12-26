import assert from "node:assert/strict";
import { test } from "node:test";
import { checks, checkSummary, mergeBlock, mergeMethods, canDeleteBranch, refPath, ghError } from "../mods/pull-requests/pr.js";

test("check runs and commit statuses fold into pass, fail or pending", () => {
  const list = checks({ statusCheckRollup: [
    { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: "" },
    { __typename: "StatusContext", context: "ci/legacy", state: "FAILURE" },
  ] });
  assert.deepEqual(list.map((c) => [c.name, c.result]), [["build", "pass"], ["lint", "pending"], ["ci/legacy", "fail"]]);
  assert.equal(checkSummary(list), "fail");
  assert.equal(checkSummary(list.slice(0, 2)), "pending");
  assert.equal(checkSummary(list.slice(0, 1)), "pass");
  assert.equal(checkSummary(checks({})), null);
});

test("merge is blocked with a reason, and allowed when GitHub says it can merge", () => {
  const open = { state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" };
  assert.equal(mergeBlock(open), null);
  assert.equal(mergeBlock({ ...open, mergeStateStatus: "UNSTABLE" }), null);
  assert.equal(mergeBlock({ ...open, state: "MERGED" }), "Not open");
  assert.equal(mergeBlock({ ...open, isDraft: true }), "Draft");
  assert.equal(mergeBlock({ ...open, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }), "Has conflicts");
  assert.equal(mergeBlock({ ...open, mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" }), "Review required");
  assert.equal(mergeBlock({ ...open, mergeStateStatus: "BLOCKED" }), "Blocked by branch rules");
  assert.equal(mergeBlock({ ...open, mergeStateStatus: "BEHIND" }), "Branch is behind base");
  assert.equal(mergeBlock({ ...open, mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }), "GitHub is still checking");
});

test("merge methods follow repo settings with squash first", () => {
  assert.deepEqual(mergeMethods({ squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: false }), ["squash", "merge"]);
  assert.deepEqual(mergeMethods({ mergeCommitAllowed: true }), ["merge"]);
  assert.deepEqual(mergeMethods(null), []);
});

test("only existing same-repo Head branches can be deleted, ref paths are encoded", () => {
  const branches = new Set(["feat/x"]);
  assert.equal(canDeleteBranch({ headRefName: "feat/x", isCrossRepository: false }, branches), true);
  assert.equal(canDeleteBranch({ headRefName: "feat/x", isCrossRepository: true }, branches), false);
  assert.equal(canDeleteBranch({ headRefName: "gone", isCrossRepository: false }, branches), false);
  assert.equal(refPath("feat/a b#1"), "repos/{owner}/{repo}/git/refs/heads/feat/a%20b%231");
});

test("gh errors become one readable line", () => {
  assert.equal(ghError({ stderr: "To get started with GitHub CLI, please run:  gh auth login" }), "gh is not logged in here: run gh auth login");
  assert.equal(ghError({ stderr: "\n  GraphQL: Pull request is not mergeable\nmore" }), "GraphQL: Pull request is not mergeable");
  assert.equal(ghError({}), "gh failed");
});
