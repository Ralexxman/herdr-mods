// Pure helpers for the agy limits: no herdr imports, so node tests can load them.

const METERS = [
  { window: "5h", label: "5ч", tint: "ansi6" },
  { window: "weekly", label: "нед", tint: "ansi5" },
];

// agy reports what remains; the bars beside it show what is used, so this does too.
export function parseUsage(json, now) {
  // shortcut: only the first model group (Gemini, the only one agy returns today); add a meter per group if a plan returns more.
  const buckets = json?.command?.data?.groups?.[0]?.buckets ?? [];
  return METERS.flatMap(({ window, label, tint }) => {
    const b = buckets.find((b) => b.window === window);
    if (!b?.reset_time) return [];
    // agy's JSON omits empty fields, so a missing fraction means nothing remains.
    const resets = Date.parse(b.reset_time);
    const expired = resets <= now;
    return [{ key: window, label, tint, pct: expired ? 0 : Math.round((1 - (b.remaining_fraction ?? 0)) * 100), resetIn: expired || isNaN(resets) ? null : resets - now }];
  });
}

// Why agy's numbers would not belong to aisw's active account, or null when they do.
export function accountProblem({ profile, expected, live }) {
  if (!profile) return "Antigravity: в aisw нет активного аккаунта";
  if (!live) return "Antigravity: нет входа";
  if (live !== expected) return `Antigravity: вход ${live}, а в aisw ${profile}`;
  return null;
}
