// OpenCode Go plan limits from https://opencode.ai/inference/go/v1/usage, keyed by OpenCode's own login.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, exec, home, theme } from "herdr";

const URL = "https://opencode.ai/inference/go/v1/usage";
const METERS = [
  { key: "rolling", label: "5ч", tint: "ansi6" },
  { key: "weekly", label: "нед", tint: "ansi5" },
  { key: "monthly", label: "мес", tint: "muted" },
];

function untilText(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m >= 1440) return `${Math.floor(m / 1440)}д ${Math.floor((m % 1440) / 60)}ч`;
  if (m >= 60) return `${Math.floor(m / 60)}ч ${m % 60}м`;
  return `${m}м`;
}

export function parseUsage(usage, now) {
  return METERS.flatMap(({ key, label, tint }) => {
    const m = usage?.[key];
    if (m?.percent == null) return [];
    const resets = Date.parse(m.resetsAt);
    const expired = resets <= now;
    return [{ key, label, tint, pct: expired ? 0 : Math.round(m.percent), resetIn: expired || isNaN(resets) ? null : resets - now }];
  });
}

// OpenCode keeps its /connect login in opencode.db (table credential), which a mod can't open itself.
const READ_TOKEN = `import sqlite3,sys,json
c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)
r=c.execute("select value from credential where integration_id='opencode' and active=1 order by time_updated desc").fetchone()
print(json.loads(r[0]).get('access','') if r else '')`;

export default class OpencodeGoLimits extends View {
  init(_props, cx) {
    this.rows = [];
    this.note = "OpenCode Go: загрузка…";
    if (checking()) return;
    cx.timer.every(60000, (cx) => this.refresh(cx));
    this.refresh(cx);
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      try {
        const db = await exec("python", ["-c", READ_TOKEN, `${home()}/.local/share/opencode/opencode.db`])
          .catch(() => { throw new Error("OpenCode Go: нужен python, чтобы прочитать вход OpenCode"); });
        const key = db.stdout.trim();
        if (!key) throw new Error("OpenCode Go: нет входа, выполните /connect в OpenCode");
        const res = await fetch(URL, { headers: { Authorization: `Bearer ${key}` } });
        if (res.status === 401) throw new Error("OpenCode Go: ключ не принят");
        if (res.status === 403) throw new Error("OpenCode Go: нет подписки на этот ключ");
        if (!res.ok) throw new Error(`OpenCode Go: HTTP ${res.status}`);
        this.rows = parseUsage((await res.json()).usage, Date.now());
        this.note = null;
      } catch (e) {
        // shortcut: last good rows stay shown after any error, the reason shows only when there are none; clear rows on 401/403 if stale bars confuse.
        this.note = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const tone = (p) => (p >= 90 ? t.blocked : p >= 70 ? t.ansi3 : t.working);
    // The left border separates this group from the Claude Code limits beside it.
    const root = h_flex().id("root").size_full().items_center().justify_end().gap(14).px(12).text_size(12)
      .border_l(1).border_color(t.border);
    if (!this.rows.length) return root.child(div().text_color(t.dim).child(this.note ?? "OpenCode Go: нет данных"));
    return root
      .child(div().text_color(t.foreground).font_semibold().child("OpenCode Go"))
      .children(this.rows.map((r) =>
        h_flex().id(`go-${r.key}`).gap(6).items_center()
          .child(div().text_color(t[r.tint]).child(r.label))
          .child(div().w(56).h(5).rounded(3).bg(t.raised)
            .child(div().h_full().rounded(3).bg(tone(r.pct)).w(Math.max(2, 0.56 * Math.min(r.pct, 100)))))
          .child(div().text_color(tone(r.pct)).font_semibold().child(`${r.pct}%`))
          .when(r.resetIn != null, (el) => el.child(div().text_color(t.dim).child(`↻ ${untilText(r.resetIn)}`)))));
  }
}
