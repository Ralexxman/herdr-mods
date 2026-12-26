// Pure helpers for the Issues panel: no herdr imports, so node tests can load them.

export const FIELDS = "number,title,author,assignees,labels,state,stateReason,body,url,closedByPullRequestsReferences";

export const listArgs = (state, mine) =>
  ["issue", "list", "--state", state, "--limit", "100", "--json", FIELDS, ...(mine ? ["--assignee", "@me"] : [])];

// The first lines of an Issue's text, with "…" when there is more.
export function excerpt(body, lines = 6) {
  const all = (body ?? "").replace(/\r/g, "").trim().split("\n");
  if (!all[0]) return "";
  return all.length > lines ? all.slice(0, lines).join("\n") + "\n…" : all.join("\n");
}

// A Linked pull request opens in the PRs tab only when it lives in the Issue's own repository.
export function sameRepo(issue, ref) {
  const repo = (issue.url ?? "").replace(/\/issues\/\d+$/, "");
  return Boolean(repo) && (ref.url ?? "").startsWith(`${repo}/pull/`);
}

// A gh failure as one line the panel can show.
export function ghError(r) {
  const text = `${r?.stderr ?? ""}\n${r?.stdout ?? ""}`;
  if (/auth login|not logged in|authentication/i.test(text)) return "gh is not logged in here: run gh auth login";
  if (/no git remotes|none of the git remotes|not a github/i.test(text)) return "No GitHub remote in this repository";
  if (/disabled issues/i.test(text)) return "Issues are disabled in this repository";
  return text.split("\n").map((l) => l.trim()).find(Boolean) ?? "gh failed";
}
