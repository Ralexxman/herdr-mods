// Claude Code plan limits from the last statusline payload (~/.claude/statusline-tee.cmd writes it).

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { home, readTextFile, theme } from "herdr";

const WINDOWS = [
  { key: "five_hour", label: "5ч", tint: "ansi6" },
  { key: "seven_day", label: "нед", tint: "ansi5" },
  { key: "seven_day_opus", label: "нед Opus", tint: "ansi5" },
  { key: "seven_day_sonnet", label: "нед Sonnet", tint: "ansi5" },
];

const toMs = (t) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t));

function untilText(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m >= 1440) return `${Math.floor(m / 1440)}д ${Math.floor((m % 1440) / 60)}ч`;
  if (m >= 60) return `${Math.floor(m / 60)}ч ${m % 60}м`;
  return `${m}м`;
}

export function parseLimits(limits, now) {
  return WINDOWS.flatMap(({ key, label, tint }) => {
    const w = limits[key];
    const used = w?.used_percentage ?? w?.utilization;
    if (used == null) return [];
    const resets = w.resets_at == null ? NaN : toMs(w.resets_at);
    const expired = resets <= now;
    return [{ key, label, tint, pct: expired ? 0 : Math.round(used), resetIn: expired || isNaN(resets) ? null : resets - now }];
  });
}

export default class ClaudeLimits extends View {
  init(_props, cx) {
    this.rows = [];
    this.limits = {};
    this.file = `${home()}/.claude/statusline-last.json`;
    cx.timer.every(15000, (cx) => this.refresh(cx));
    this.refresh(cx);
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(this.file);
        // Claude Code omits a window it has no fresh data for, so keep the last one seen until its resets_at.
        for (const [k, w] of Object.entries(JSON.parse(text || "{}")?.rate_limits ?? {})) if (w) this.limits[k] = w;
        this.rows = parseLimits(this.limits, Date.now());
      } catch {}
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const tone = (p) => (p >= 90 ? t.blocked : p >= 70 ? t.ansi3 : t.working);
    const root = h_flex().id("root").size_full().items_center().justify_end().gap(14).px(12).text_size(12);
    if (!this.rows.length) return root.child(div().text_color(t.dim).child("Claude: лимиты появятся после ответа"));
    return root.child(div().text_color(t.foreground).font_semibold().child("Claude Code")).children(this.rows.map((r) =>
      h_flex().id(`lim-${r.key}`).gap(6).items_center()
        .child(div().text_color(t[r.tint]).child(r.label))
        .child(div().w(56).h(5).rounded(3).bg(t.raised)
          .child(div().h_full().rounded(3).bg(tone(r.pct)).w(Math.max(2, 0.56 * Math.min(r.pct, 100)))))
        .child(div().text_color(tone(r.pct)).font_semibold().child(`${r.pct}%`))
        .when(r.resetIn != null, (el) => el.child(div().text_color(t.dim).child(`↻ ${untilText(r.resetIn)}`)))));
  }
}
