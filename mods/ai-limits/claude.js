// Claude Code plan limits from the last statusline payload (~/.claude/statusline-tee.cmd writes it).

import { home, readTextFile } from "herdr";

const WINDOWS = [
  { key: "five_hour", label: "5 часов" },
  { key: "seven_day", label: "Неделя" },
  { key: "seven_day_opus", label: "Opus" },
  { key: "seven_day_sonnet", label: "Sonnet" },
];

const toMs = (t) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t));

export class Claude {
  name = "Claude Code";
  every = 15000;
  limits = {};

  async refresh() {
    try {
      const text = await readTextFile(`${home()}/.claude/statusline-last.json`);
      // Claude Code omits a window it has no fresh data for, so keep the last one seen until its resets_at.
      for (const [k, w] of Object.entries(JSON.parse(text || "{}")?.rate_limits ?? {})) if (w) this.limits[k] = w;
    } catch {}
    if (!this.rows(Date.now()).length) throw new Error("Лимиты появятся после ответа");
  }

  rows(now) {
    return WINDOWS.flatMap(({ key, label }) => {
      const w = this.limits[key];
      const used = w?.used_percentage ?? w?.utilization;
      if (used == null) return [];
      const resets = w.resets_at == null ? NaN : toMs(w.resets_at);
      const expired = resets <= now;
      return [{ label, pct: expired ? 0 : Math.round(used), resetIn: expired || isNaN(resets) ? null : resets - now }];
    });
  }
}
