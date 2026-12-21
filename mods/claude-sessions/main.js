// Restore Claude Code sessions in tabs that lost them (reboot, core crash). Opened from the palette.

import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, closeOverlay, exec, hc, notify, props, theme } from "herdr";

function ago(ms) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 60) return `${m} мин назад`;
  if (m < 1440) return `${Math.floor(m / 60)} ч назад`;
  return `${Math.floor(m / 1440)} дн назад`;
}

export default class ClaudeSessions extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.rows = null;
    this.error = null;
    this.checked = new Set();
    this.pick = new Map();
    this.open = new Set();
    this.sending = false;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [`${appHome()}/mods/claude-sessions/scan.mjs`], { timeout: 60000 });
        if (r.code !== 0) throw new Error(r.stderr || `код ${r.code}`);
        this.rows = JSON.parse(r.stdout);
        for (const row of this.rows) if (row.recorded) this.checked.add(row.address);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  restore(cx) {
    const jobs = (this.rows ?? []).filter((r) => this.checked.has(r.address)).map((r) => [r, r.choices[this.pick.get(r.address) ?? 0]]);
    if (!jobs.length || this.sending) return;
    this.sending = true;
    cx.notify();
    // Close only after sending: closing the dialog ends this copy and its tasks.
    cx.spawn(async () => {
      const failed = [];
      for (const [r, s] of jobs) {
        const res = await hc(["send", r.address, `claude --resume ${s.id}`]).catch((e) => ({ code: 1, stderr: String(e) }));
        if (res.code !== 0) failed.push(r.where);
      }
      notify(failed.length
        ? { level: "error", title: "Не все сессии восстановлены", body: failed.join(", ") }
        : { title: "Сессии Claude восстановлены", body: `Вкладок: ${jobs.length}` });
      this.close();
    });
  }

  render(cx) {
    const t = theme();
    const button = (id, label, primary, onClick) =>
      h_flex().id(id).h(30).px(14).items_center().rounded(8).border_1().border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
        .cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick).child(label);

    const toggle = (r, cx) => {
      this.checked.has(r.address) ? this.checked.delete(r.address) : this.checked.add(r.address);
      cx.notify();
    };
    const box = (on) => div().mt(2).size(16).flex_none().rounded(4).border_1().border_color(on ? t.solid : t.input).bg(on ? t.solid : t.popover)
      .flex().items_center().justify_center().text_size(11).text_color(t.solid_foreground).child(on ? "✓" : "");

    const choice = (r, c, k, picked) =>
      h_flex().id(`pick-${r.address}-${k}`).gap(8).px(8).py(5).rounded(6).items_center().cursor_pointer()
        .bg(picked ? t.raised : t.popover).hover((st) => st.bg(t.raised))
        .on_click((_e, cx) => {
          this.pick.set(r.address, k);
          this.checked.add(r.address);
          this.open.delete(r.address);
          cx.stop_propagation();
          cx.notify();
        })
        .child(div().w(14).flex_none().text_color(t.solid).child(picked ? "●" : "○"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(c.title))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(ago(c.mtime)));

    const row = (r) => {
      const on = this.checked.has(r.address);
      const i = this.pick.get(r.address) ?? 0;
      const s = r.choices[i];
      const expanded = this.open.has(r.address);
      return v_flex().px(10).py(8).rounded(8).gap(6)
        .child(h_flex().id(`row-${r.address}`).gap(10).items_start().cursor_pointer()
          .on_click((_e, cx) => toggle(r, cx))
          .child(box(on))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(h_flex().gap(8).items_center()
              .child(div().font_semibold().text_color(t.foreground).child(r.where))
              .child(div().text_size(11).text_color(r.recorded ? t.working : t.ansi3).child(r.recorded ? "записано" : "угадано")))
            .child(div().text_color(t.foreground).truncate().child(s.title))
            .child(div().text_size(11).text_color(t.dim).truncate().child(`${r.cwd} · ${ago(s.mtime)}`)))
          .when(r.choices.length > 1, (el) => el.child(
            h_flex().id(`more-${r.address}`).flex_none().px(8).h(24).items_center().rounded(6).text_size(11).cursor_pointer()
              .text_color(t.foreground).border_1().border_color(t.input).hover((st) => st.bg(t.raised))
              .on_click((_e, cx) => {
                expanded ? this.open.delete(r.address) : this.open.add(r.address);
                cx.stop_propagation();
                cx.notify();
              })
              .child(expanded ? "Свернуть" : `Другие сессии (${r.choices.length})`))))
        .when(expanded, (el) => el.child(v_flex().ml(26).gap(2).children(r.choices.map((c, k) => choice(r, c, k, k === i)))));
    };

    let body;
    if (this.error) body = div().text_color(t.blocked).child(`Не удалось найти сессии: ${this.error}`);
    else if (!this.rows) body = div().text_color(t.muted).child("Ищу вкладки и сессии…");
    else if (!this.rows.length) body = div().text_color(t.muted).child("Нет вкладок, где пропала сессия Claude.");
    else body = v_flex().gap(2).children(this.rows.map(row));

    return v_flex()
      .id("claude-sessions")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") this.close();
        else if (e.key === "enter") this.restore(cx);
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(16).gap(12).rounded(8).bg(t.popover).text_size(13)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Восстановить сессии Claude"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(12).text_color(t.muted).child("«Записано» помнит хук. «Угадано» это последняя сессия папки вкладки, проверьте перед восстановлением."))
      .child(div().id("list").flex_1().min_h(0).overflow_y_scrollbar().child(body))
      .child(h_flex().justify_end().gap(8).text_size(12)
        .child(button("cancel", "Отмена", false, () => this.close()))
        .child(button("restore", this.sending ? "Отправляю…" : `Восстановить (${this.checked.size})`, true, (_e, cx) => this.restore(cx))));
  }
}
