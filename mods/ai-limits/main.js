// One status-bar button; resting the pointer on it opens a card with the limits of every AI plan.

import { View, div, svg } from "gpui-kit";
import { HoverCard, h_flex, v_flex } from "gpui-base";
import { checking, theme } from "herdr";
import { Agy } from "./agy.js";
import { Claude } from "./claude.js";
import { OpencodeGo } from "./opencode-go.js";

const BAR = 110;

function untilText(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m >= 1440) return `${Math.floor(m / 1440)}д ${Math.floor((m % 1440) / 60)}ч`;
  if (m >= 60) return `${Math.floor(m / 60)}ч ${m % 60}м`;
  return `${m}м`;
}

export default class AiLimits extends View {
  init(_props, cx) {
    this.sources = [new Claude(), new OpencodeGo(), new Agy()].map((source) => ({ source, note: "Загрузка…", busy: false }));
    if (checking()) return;
    for (const s of this.sources) {
      cx.timer.every(s.source.every, (cx) => this.refresh(s, cx));
      this.refresh(s, cx);
    }
  }

  refresh(s, cx) {
    if (s.busy) return;
    s.busy = true;
    cx.spawn(async (cx) => {
      try {
        await s.source.refresh();
        s.note = null;
      } catch (e) {
        s.note = String(e?.message ?? e);
      }
      s.busy = false;
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const now = Date.now();
    const tone = (p) => (p >= 90 ? t.blocked : p >= 70 ? t.ansi3 : t.working);

    const meter = (r) => h_flex().gap(10).items_center()
      .child(div().w(72).flex_none().text_color(t.muted).child(r.label))
      .child(div().w(BAR).h(6).flex_none().rounded(3).bg(t.hover)
        .child(div().h_full().rounded(3).bg(tone(r.pct)).w(Math.max(3, (BAR * Math.min(r.pct, 100)) / 100))))
      .child(div().w(40).flex_none().text_right().font_semibold().text_color(tone(r.pct)).child(`${r.pct}%`))
      .child(div().w(76).flex_none().text_right().text_color(t.dim).child(r.resetIn == null ? "" : `↻ ${untilText(r.resetIn)}`));

    const section = ({ source, note }, i) => v_flex().gap(7).px(14).py(11)
      .when(i > 0, (el) => el.border_t(1).border_color(t.border))
      .child(div().font_semibold().text_color(t.foreground).child(source.name))
      .children(source.rows(now).map(meter))
      .when(Boolean(note), (el) => el.child(div().text_color(t.dim).child(note)));

    const button = h_flex().id("ai-limits").h(20).px(8).gap(6).items_center().rounded(5).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .child(svg("mods/ai-limits/gauge.svg").size(13))
      .child("Лимиты");

    return h_flex().size_full().px(8).items_center().justify_end().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8)
      .child(HoverCard.new("ai-limits-card").anchor("bottom_right").open_delay(100).close_delay(150)
        .trigger(button)
        .content(v_flex().w(358).mb(6).bg(t.popover).border(1).border_color(t.border).rounded(10).shadow_lg().text_size(12)
          .children(this.sources.map(section))));
  }
}
