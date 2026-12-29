// Pure helpers for the Issues panel: no herdr imports, so node tests can load them.

export const FIELDS = "number,title,author,assignees,labels,state,stateReason,body,url,closedByPullRequestsReferences,parent,subIssues,subIssuesSummary,blockedBy";

export const listArgs = (state, mine, limit = 100) =>
  ["issue", "list", "--state", state, "--limit", String(limit), "--json", FIELDS, ...(mine ? ["--assignee", "@me"] : [])];

// The first lines of an Issue's Markdown.
export function excerpt(body, lines = 10) {
  const all = (body ?? "").replace(/\r/g, "").trim().split("\n");
  return all.slice(0, lines).join("\n").trimEnd();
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

// Issue numbers named in commit subjects, as in "feat: … (#79)".
// shortcut: subjects only, read commit bodies too if tickets start being named only there.
export const commitNumbers = (log) => new Set([...log.matchAll(/#(\d+)\b/g)].map((m) => Number(m[1])));

// A Spec not yet split into Tickets is known only by its title or by the to-spec template.
const looksLikeSpec = (issue) => /^(спека|spec)(?![\p{L}\p{N}])/iu.test(issue.title ?? "") || /^## Problem Statement\s*$/m.test(issue.body ?? "");

const repoOf = (url) => (url ?? "").replace(/\/issues\/\d+$/, "");

// The first state that fits, in the order of GLOSSARY.md. Null when all we know is that the Ticket is open.
export function ticketStatus(ticket, inBranch) {
  if (ticket.state === "CLOSED") return { id: "done", label: ticket.stateReason === "NOT_PLANNED" ? "Not planned" : "Done" };
  if (inBranch) return { id: "branch", label: "In branch" };
  if (!ticket.blockedBy) return null;
  if (ticket.assignees?.length) return { id: "progress", label: "In progress" };
  const blockers = ticket.blockedBy.nodes.filter((b) => b.state === "OPEN");
  if (blockers.length) return { id: "blocked", label: `Blocked #${blockers[0].number}${blockers.length > 1 ? ` +${blockers.length - 1}` : ""}` };
  return { id: "ready", label: "Ready" };
}

// Splits the listed Issues into Specs with their Tickets and the rest. `context` holds Issues outside
// the filter, for the details of closed Tickets and parents. Keyed by url: a sub-issue may live in another repository.
export function groupIssues(issues, context, commits, mine) {
  const listed = new Set(issues.map((i) => i.url));
  const known = new Map([...context, ...issues].map((i) => [i.url, i]));
  const repo = repoOf(issues[0]?.url);
  const specs = new Map(), others = [];
  const specFor = (issue) => {
    if (!specs.has(issue.url)) specs.set(issue.url, { issue: known.get(issue.url) ?? issue, listedTickets: [] });
    return specs.get(issue.url);
  };
  for (const issue of issues) {
    if (issue.subIssues?.totalCount || (!issue.parent && looksLikeSpec(issue))) specFor(issue);
    if (issue.parent) specFor(issue.parent).listedTickets.push(issue);
    else if (!specs.has(issue.url)) others.push(issue);
  }
  const withStatus = (ticket) => ({ issue: ticket, status: ticketStatus(ticket, repoOf(ticket.url) === repo && commits.has(ticket.number)) });
  return {
    others,
    specs: [...specs.values()].map(({ issue, listedTickets }) => {
      const all = (issue.subIssues?.nodes ?? []).map((n) => withStatus(known.get(n.url) ?? n));
      const whole = listed.has(issue.url) && !mine;
      return {
        issue,
        tickets: whole ? all : listedTickets.map(withStatus),
        total: issue.subIssuesSummary?.total ?? null,
        done: issue.subIssuesSummary?.completed ?? 0,
        inBranch: all.filter((x) => x.status?.id === "branch").length,
        expanded: issue.state === "OPEN" || !whole,
      };
    }),
  };
}
