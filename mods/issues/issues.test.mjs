// node mods/issues/issues.test.mjs
import assert from "node:assert/strict";
import { commitNumbers, excerpt, groupIssues } from "./issues.js";

const url = (n, repo = "o/r") => `https://github.com/${repo}/issues/${n}`;
const stub = (n, state = "OPEN", repo) => ({ number: n, state, title: `T${n}`, url: url(n, repo) });
const issue = (n, extra = {}) => ({ ...stub(n), assignees: [], blockedBy: { nodes: [] }, parent: null, subIssues: { nodes: [], totalCount: 0 }, subIssuesSummary: { total: 0, completed: 0 }, ...extra });
const spec = (n, nodes, extra = {}) => issue(n, { subIssues: { nodes, totalCount: nodes.length }, subIssuesSummary: { total: nodes.length, completed: nodes.filter((x) => x.state === "CLOSED").length }, ...extra });

const commits = commitNumbers("feat: a (#3)\nMerge branch\nfix: b (#3, #9)");
assert.deepEqual([...commits], [3, 9]);

const parent = stub(1);
const nodes = [stub(2, "CLOSED"), stub(3), stub(4), stub(5), stub(6), stub(9, "OPEN", "o/other")];
const open = [
  issue(6, { parent, blockedBy: { nodes: [stub(2, "CLOSED")] } }),
  issue(5, { parent, blockedBy: { nodes: [stub(2, "CLOSED"), stub(3), stub(4)] } }),
  issue(4, { parent, assignees: [{ login: "me" }] }),
  issue(3, { parent }),
  spec(1, nodes),
  issue(7),
  issue(8, { title: "Спека: без тикетов" }),
  issue(10, { title: "Specific bug" }),
];
const { specs, others } = groupIssues(open, [], commits, false);
assert.deepEqual(specs.map((s) => s.issue.number), [1, 8]);
assert.deepEqual(others.map((i) => i.number), [7, 10]);
assert.deepEqual(specs[0].tickets.map((x) => x.status?.label ?? null), ["Done", "In branch", "In progress", "Blocked #3 +1", "Ready", null]);
assert.deepEqual([specs[0].done, specs[0].inBranch, specs[0].total, specs[1].total], [1, 1, 6, 0]);

// Mine: the whole Spec's progress, only the listed Tickets.
const mine = groupIssues([open[2]], [open[4]], commits, true).specs[0];
assert.deepEqual([mine.tickets.map((x) => x.issue.number), mine.total, mine.expanded], [[4], 6, true]);

// An open Ticket of a closed Spec stays visible, even when the Spec's details are unknown.
const orphan = groupIssues([issue(4, { parent: stub(1, "CLOSED") })], [], new Set(), false).specs[0];
assert.deepEqual([orphan.issue.number, orphan.tickets.length, orphan.total, orphan.expanded], [1, 1, null, true]);
assert.deepEqual([excerpt(null), excerpt("a\r\n\r\nb\n", 2), excerpt("a\r\n\r\nb\n", Infinity)], ["", "a", "a\n\nb"]);
console.log("ok");
