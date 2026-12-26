// Pure helpers for the Pull requests panel: no herdr imports, so node tests can load them.

export const FIELDS = "number,title,author,headRefName,baseRefName,isDraft,state,reviewDecision,mergeable,mergeStateStatus,isCrossRepository,url,statusCheckRollup";

const PASS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const FAIL = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"]);

// One entry per check run or commit status, as "pass" | "fail" | "pending".
export function checks(pr) {
  return (pr.statusCheckRollup ?? []).map((c) => {
    const raw = c.__typename === "StatusContext" ? c.state : c.status === "COMPLETED" ? c.conclusion : "PENDING";
    return { name: c.name ?? c.context ?? "check", result: PASS.has(raw) ? "pass" : FAIL.has(raw) ? "fail" : "pending" };
  });
}

export function checkSummary(list) {
  if (!list.length) return null;
  if (list.some((c) => c.result === "fail")) return "fail";
  if (list.some((c) => c.result === "pending")) return "pending";
  return "pass";
}

// Why GitHub would refuse a merge now, or null when it can merge. No admin bypass on purpose.
export function mergeBlock(pr) {
  if (pr.state !== "OPEN") return "Not open";
  if (pr.isDraft) return "Draft";
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return "Has conflicts";
  if (pr.mergeStateStatus === "BLOCKED") {
    if (pr.reviewDecision === "REVIEW_REQUIRED") return "Review required";
    if (pr.reviewDecision === "CHANGES_REQUESTED") return "Changes requested";
    return "Blocked by branch rules";
  }
  if (pr.mergeStateStatus === "BEHIND") return "Branch is behind base";
  if (pr.mergeable === "UNKNOWN" || pr.mergeStateStatus === "UNKNOWN") return "GitHub is still checking";
  return null;
}

// Merge methods the repository allows, squash first.
export function mergeMethods(repo) {
  return [["squash", repo?.squashMergeAllowed], ["merge", repo?.mergeCommitAllowed], ["rebase", repo?.rebaseMergeAllowed]]
    .filter(([, on]) => on).map(([m]) => m);
}

// The Head branch can be deleted from here only when it lives in this repository and still exists.
export function canDeleteBranch(pr, branches) {
  return !pr.isCrossRepository && branches.has(pr.headRefName);
}

// REST path for a branch ref; each segment encoded, slashes kept.
export const refPath = (branch) => `repos/{owner}/{repo}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`;

// A gh failure as one line the panel can show.
export function ghError(r) {
  const text = `${r?.stderr ?? ""}\n${r?.stdout ?? ""}`;
  if (/auth login|not logged in|authentication/i.test(text)) return "gh is not logged in here: run gh auth login";
  if (/no git remotes|none of the git remotes|not a github/i.test(text)) return "No GitHub remote in this repository";
  return text.split("\n").map((l) => l.trim()).find(Boolean) ?? "gh failed";
}
