// agy (Antigravity CLI) limits from `agy usage`, shown only while agy is logged into aisw's active account.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, checking, exec, home, theme } from "herdr";
import { accountProblem, parseUsage } from "./usage.js";

const USAGE_EVERY = 5 * 60000;

function untilText(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m >= 1440) return `${Math.floor(m / 1440)}д ${Math.floor((m % 1440) / 60)}ч`;
  if (m >= 60) return `${Math.floor(m / 60)}ч ${m % 60}м`;
  return `${m}м`;
}

export default class AgyLimits extends View {
  init(_props, cx) {
    this.usage = null;
    this.account = null;
    this.askedAt = 0;
    this.busy = false;
    this.note = "Antigravity: загрузка…";
    if (checking()) return;
    // The account is cheap to check, so a switch in aisw shows soon; `agy usage` starts a whole agy, so it runs rarely.
    cx.timer.every(15000, (cx) => this.refresh(cx));
    this.refresh(cx);
  }

  async readAccount() {
    const r = await exec("python", [`${appHome()}/mods/agy-limits/account.py`])
      .catch(() => { throw new Error("Antigravity: нужен python, чтобы узнать аккаунт"); });
    if (r.code) throw new Error("Antigravity: не удалось прочитать аккаунт aisw");
    const account = JSON.parse(r.stdout);
    const problem = accountProblem(account);
    if (problem || account.live !== this.account) {
      this.usage = null;
      this.askedAt = 0;
      this.account = problem ? null : account.live;
    }
    if (problem) throw new Error(problem);
  }

  refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await this.readAccount();
        if (Date.now() - this.askedAt >= USAGE_EVERY) {
          this.askedAt = Date.now();
          // Without its own log file every call would leave a new one in agy's log folder.
          const r = await exec("agy", ["--log-file", `${home()}/.gemini/antigravity-cli/log/herdr-limits.log`, "usage", "--json"])
            .catch(() => { throw new Error("Antigravity: команда не ответила"); });
          const usage = r.code ? null : JSON.parse(r.stdout);
          if (!parseUsage(usage, Date.now()).length) throw new Error("Antigravity: лимиты не получены");
          // The account may have been switched while agy was answering.
          const asked = this.account;
          await this.readAccount();
          if (this.account === asked) this.usage = usage;
        }
        this.note = "Antigravity: загрузка…";
      } catch (e) {
        this.note = String(e?.message ?? e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const tone = (p) => (p >= 90 ? t.blocked : p >= 70 ? t.ansi3 : t.working);
    const root = h_flex().id("root").size_full().items_center().justify_end().gap(14).px(12).text_size(12)
      .border_l(1).border_color(t.border);
    const rows = parseUsage(this.usage, Date.now());
    if (!rows.length) return root.child(div().text_color(t.dim).child(this.note));
    return root
      .child(div().text_color(t.foreground).font_semibold().child("Antigravity"))
      .children(rows.map((r) =>
        h_flex().id(`agy-${r.key}`).gap(6).items_center()
          .child(div().text_color(t[r.tint]).child(r.label))
          .child(div().w(32).h(5).rounded(3).bg(t.raised)
            .child(div().h_full().rounded(3).bg(tone(r.pct)).w(Math.max(2, 0.32 * Math.min(r.pct, 100)))))
          .child(div().text_color(tone(r.pct)).font_semibold().child(`${r.pct}%`))
          .when(r.resetIn != null, (el) => el.child(div().text_color(t.dim).child(`↻ ${untilText(r.resetIn)}`)))));
  }
}
