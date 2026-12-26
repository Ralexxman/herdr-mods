import assert from "node:assert/strict";
import { test } from "node:test";
import { accountProblem, parseUsage } from "../mods/ai-limits/agy-usage.js";

const now = Date.parse("2026-12-21T20:40:00Z");
const usage = (...buckets) => ({ command: { data: { groups: [{ name: "Gemini Models", buckets }] } } });

test("remaining quota is shown as used, five hours first", () => {
  const rows = parseUsage(usage(
    { window: "weekly", remaining_fraction: 0.7526, reset_time: "2026-12-22T20:40:00Z" },
    { window: "5h", reset_time: "2026-12-21T21:40:00Z" },
  ), now);
  assert.deepEqual(rows.map((r) => [r.label, r.pct, r.resetIn]), [["5 часов", 100, 3600000], ["Неделя", 25, 86400000]]);
});

test("a window past its reset counts as unused", () => {
  const [row] = parseUsage(usage({ window: "5h", remaining_fraction: 0.1, reset_time: "2026-12-21T20:00:00Z" }), now);
  assert.deepEqual([row.pct, row.resetIn], [0, null]);
});

test("an answer without quota gives no rows", () => {
  assert.deepEqual(parseUsage({ status: "ERROR" }, now), []);
  assert.deepEqual(parseUsage(usage(), now), []);
});

test("numbers are trusted only when agy is logged into aisw's active account", () => {
  assert.equal(accountProblem({ profile: "a", expected: "a@x.y", live: "a@x.y" }), null);
  assert.match(accountProblem({ profile: "a", expected: "a@x.y", live: "b@x.y" }), /b@x\.y.*aisw a/);
  assert.match(accountProblem({ profile: "a", expected: "a@x.y", live: null }), /Нет входа/);
  assert.match(accountProblem({ profile: null, expected: null, live: "b@x.y" }), /нет активного/);
});
