// Tailscale Host: check and open this PC for incoming SSH / Herdr connections
// from your phone or other machines in your tailnet.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { exec, home, appHome, readTextFile, writeTextFile, theme, props, closeOverlay, checking, window } from "herdr";
import {
  parseTailscaleSelf,
  activeAuthorizedKeys,
  appendAuthorizedKey,
  buildConnectInfo,
  computeHostReadiness,
} from "./helpers.js";

const I = (name) => `mods/workspace-chrome/${name}.svg`;

async function runTailscale(args) {
  const bins = window()?.platform === "macos"
    ? ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]
    : ["tailscale"];
  let last = null;
  for (const bin of bins) {
    last = await exec(bin, args).catch(() => null);
    if (last && (last.code === 0 || last.stdout?.trim().startsWith("{"))) return last;
  }
  return last;
}

export default class TailscaleHost extends View {
  init(_props, cx) {
    this.platform = window()?.platform ?? "windows";
    this.loading = true;
    this.busy = null; // "enable" | "disable" | "key" | null
    this.pendingAction = null; // "enable" | "disable" | null (when background job is running)
    this.ts = null;
    this.sys = null;
    this.authKeysText = null;
    this.authKeyCount = 0;
    this.user = "";
    this.error = null;
    this.notice = null;
    this.copied = null;

    this.keyValue = "";
    this.keyInput = InputState.new({ placeholder: "ssh-ed25519 AAAA... phone-key" });
    this.keyInput.on("change", (_e, cx) => { this.keyValue = this.keyInput.value(); cx.notify(); });
    this.keyInput.on("submit", (_e, cx) => this.addKey(cx));
    this.keyFocused = false;
    this.keyInput.on("focus", (_e, cx) => { this.keyFocused = true; cx.notify(); });
    this.keyInput.on("blur", (_e, cx) => { this.keyFocused = false; cx.notify(); });

    this.handle = cx.focus_handle();

    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.refresh();
      cx.notify();
    });
    cx.timer.every(2500, (cx) => {
      if (this.busy || window()?.visible === false) return;
      cx.spawn(async (cx) => {
        await this.refresh();
        cx.notify();
      });
    });
  }

  scriptPath() {
    return `${appHome().replace(/\\/g, "/")}/mods/tailscale-host/win-ssh.ps1`;
  }

  async refresh() {
    const [tsRes, authText] = await Promise.all([
      runTailscale(["status", "--json"]),
      readTextFile(`${home()}/.ssh/authorized_keys`).catch(() => null),
    ]);

    this.ts = tsRes ? parseTailscaleSelf(tsRes.stdout) : { status: "missing" };
    this.authKeysText = authText;
    this.authKeyCount = activeAuthorizedKeys(authText).length;

    const wasInstalling = Boolean(this.sys?.installing);
    if (this.platform === "windows") {
      const r = await exec("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", this.scriptPath(), "-Action", "status",
      ]).catch((e) => ({ code: 1, stderr: String(e), stdout: "" }));
      try {
        this.sys = JSON.parse(r.stdout || "{}");
        this.user = this.sys.user || this.user;
        if ((wasInstalling || this.pendingAction) && !this.sys.installing) {
          const action = this.pendingAction;
          this.pendingAction = null;
          if (this.sys.installError) {
            this.error = this.sys.installError;
            this.notice = null;
          } else {
            const check = computeHostReadiness(this.platform, this.ts, this.sys);
            if (check.ready) {
              this.notice = "ПК открыт для подключений внутри Tailscale (порт 22 доступен только для сети Tailscale).";
            } else if (action === "disable") {
              this.notice = "Входящий SSH-доступ закрыт.";
            }
          }
        }
      } catch {
        this.sys = null;
      }
    } else {
      const [idRes, prefsRes, sshdRes, hcRes] = await Promise.all([
        exec("id", ["-un"]).catch(() => null),
        runTailscale(["debug", "prefs"]),
        exec("sh", ["-c", "pgrep -x sshd >/dev/null 2>&1 || ss -lnt 2>/dev/null | grep -q ':22 ' || lsof -iTCP:22 -sTCP:LISTEN >/dev/null 2>&1"]).catch(() => null),
        exec("sh", ["-c", "command -v hc"]).catch(() => null),
      ]);
      let tailscaleSsh = Boolean(this.ts?.tailscaleSshSelf);
      try {
        const prefs = JSON.parse(prefsRes?.stdout || "{}");
        if (typeof prefs.RunSSH === "boolean") tailscaleSsh = prefs.RunSSH;
      } catch {}
      this.user = (idRes?.stdout ?? "").trim() || this.user;
      this.sys = {
        tailscaleSsh,
        sshdRunning: sshdRes?.code === 0,
        hcAvailable: hcRes?.code === 0 && Boolean(hcRes?.stdout?.trim()),
      };
    }
    this.loading = false;
  }

  runAction(action, cx) {
    if (this.busy) return;
    this.busy = action;
    this.error = null;
    this.notice = null;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        if (this.platform === "windows") {
          const r = await exec(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", this.scriptPath(), "-Action", action],
          ).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
          let parsed = null;
          try { parsed = JSON.parse((r.stdout || "").trim().split(/\r?\n/).pop() || "{}"); } catch {}
          if (parsed?.ok && parsed?.pending) {
            this.pendingAction = action;
            this.notice = action === "enable"
              ? "Установка OpenSSH Server запущена в фоне. Окно обновится автоматически."
              : "Отключение доступа выполняется в фоне…";
          } else if (parsed?.ok) {
            this.pendingAction = null;
            this.notice = action === "enable"
              ? "ПК открыт для подключений внутри Tailscale (порт 22 доступен только для сети Tailscale)."
              : "Входящий SSH-доступ закрыт.";
          } else {
            this.pendingAction = null;
            this.error = parsed?.error || (r.stderr || r.stdout || "Не удалось выполнить настройку.").trim();
          }
        } else {
          const r = await runTailscale(["set", action === "enable" ? "--ssh" : "--ssh=false"]);
          if (r?.code === 0) {
            this.notice = action === "enable" ? "Tailscale SSH включён." : "Tailscale SSH выключен.";
          } else {
            const flag = action === "enable" ? "--ssh" : "--ssh=false";
            const msg = (r?.stderr || r?.stdout || "").trim();
            this.error = msg
              ? `${msg} Try in terminal: sudo tailscale set ${flag}`
              : `Run in terminal: sudo tailscale set ${flag}`;
          }
        }
        await this.refresh();
      } finally {
        this.busy = null;
        cx.notify();
      }
    });
  }

  addKey(cx) {
    if (this.busy) return;
    const raw = this.keyValue.trim();
    if (!raw) return;
    this.busy = "key";
    this.error = null;
    this.notice = null;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const keyPath = `${home()}/.ssh/authorized_keys`;
        const current = await readTextFile(keyPath).catch(() => null);
        const res = appendAuthorizedKey(current, raw);
        if (!res.ok) {
          this.error = res.error;
          return;
        }
        if (!res.changed) {
          this.notice = "Этот ключ уже есть в ~/.ssh/authorized_keys.";
          this.keyInput.set_value("");
          this.keyValue = "";
          return;
        }
        if (current === null) {
          if (this.platform === "windows") {
            await exec("powershell.exe", [
              "-NoProfile", "-NonInteractive", "-Command",
              'New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\\.ssh" | Out-Null',
            ]).catch(() => null);
          } else {
            await exec("mkdir", ["-p", `${home()}/.ssh`]).catch(() => null);
          }
        }
        await writeTextFile(keyPath, res.nextText, current);
        this.keyInput.set_value("");
        this.keyValue = "";
        this.notice = "Ключ добавлен в ~/.ssh/authorized_keys.";
        await this.refresh();
      } catch (e) {
        this.error = `Не удалось записать ключ: ${String(e)}`;
      } finally {
        this.busy = null;
        cx.notify();
      }
    });
  }

  copy(id, value, cx) {
    if (!value) return;
    cx.write_to_clipboard(value);
    this.copied = id;
    cx.notify();
  }

  close() {
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    if (e.key === "escape") { this.close(); cx.stop_propagation(); }
  }

  copyBtn(t, id, value) {
    const active = this.copied === id;
    return div()
      .id(`th-copy-${id}`).px(9).h(24).flex().items_center().rounded(6)
      .bg(t.raised).border_1().border_color(t.input).text_size(11.5).text_color(active ? t.ansi2 : t.foreground)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.copy(id, value, cx))
      .child(active ? "Скопировано" : "Копировать");
  }

  infoRow(t, id, label, value) {
    return h_flex().gap(8).items_center().py(2)
      .child(div().w(74).flex_none().text_size(12).text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(value || "—"))
      .when(Boolean(value), (el) => el.child(this.copyBtn(t, id, value)));
  }

  render() {
    const t = theme();
    const readiness = computeHostReadiness(this.platform, this.ts, this.sys);
    const conn = buildConnectInfo(this.ts, this.user);
    let tone = t.blocked;
    if (readiness.level === "ready") tone = t.ansi2;
    else if (readiness.level === "partial") tone = t.ansi3;
    const statusText = this.loading ? "Проверяю Tailscale и SSH…" : readiness.summary;
    const checkIcon = (c) => (c.ok ? "✓" : c.warn ? "!" : "✕");
    const checkColor = (c) => (c.ok ? t.ansi2 : c.warn ? t.ansi3 : t.blocked);

    const enableBusy = this.busy === "enable" || Boolean(this.sys?.installing);
    let enableLabel = "Открыть ПК для Tailscale";
    if (this.sys?.installing) enableLabel = "Устанавливаю…";
    else if (this.busy === "enable") enableLabel = "Запускаю…";
    return v_flex()
      .id("tailscale-host")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .w_full().min_h(0).p(18).gap(12).bg(t.popover).text_color(t.foreground)
      .child(
        h_flex().items_center().gap(8)
          .child(svg(I("server")).size(16).text_color(t.muted))
          .child(div().flex_1().text_size(15).font_semibold().child("Доступ к этому ПК в Tailscale"))
          .child(div().id("th-refresh").px(7).py(2).rounded(5).text_size(11.5).text_color(t.muted)
            .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.spawn(async (cx) => { await this.refresh(); cx.notify(); }); })
            .child("Обновить"))
          .child(div().id("th-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim)
            .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => this.close()).child("Esc")),
      )
      .child(
        v_flex().p(12).gap(8).rounded(10).bg(t.surface).border_1().border_color(t.border)
          .child(
            h_flex().gap(8).items_center()
              .child(div().size(8).rounded_full().bg(this.loading ? t.dim : tone))
              .child(div().flex_1().text_size(13).font_semibold().child(statusText)),
          )
          .when(!this.loading && readiness.checks.length > 0, (el) =>
            el.child(
              v_flex().gap(4).pt(2).children(
                readiness.checks.map((c) =>
                  h_flex().gap(8).items_center().text_size(12)
                    .child(div().w(14).flex_none().text_color(checkColor(c)).child(checkIcon(c)))
                    .child(div().text_color(t.foreground).child(c.label))
                    .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(c.detail ? `— ${c.detail}` : "")),
                ),
              ),
            ),
          )
          .when(!this.loading && this.ts?.status === "ok", (el) =>
            el.child(
              v_flex().pt(4).gap(6)
                .child(
                  h_flex().gap(8).items_center()
                    .when(!readiness.ready, (btn) =>
                      btn.child(
                        div().id("th-enable").h(32).px(14).flex().items_center().gap(6).rounded(8)
                          .bg(t.solid).text_color(t.solid_foreground).text_size(12.5).font_medium()
                          .cursor_pointer().hover((s) => s.opacity(0.88))
                          .when(enableBusy, (s) => s.child(svg(I("spinner")).size(12).spin(900)))
                          .on_click((_e, cx) => { if (!enableBusy) this.runAction("enable", cx); })
                          .child(enableLabel),
                      ),
                    )
                    .when(readiness.level === "ready" || readiness.level === "partial", (btn) =>
                      btn.child(
                        div().id("th-disable").h(32).px(12).flex().items_center().gap(6).rounded(8)
                          .bg(t.raised).border_1().border_color(t.input).text_color(t.foreground).text_size(12)
                          .cursor_pointer().hover((s) => s.bg(t.hover))
                          .when(this.busy === "disable", (s) => s.child(svg(I("spinner")).size(12).spin(900)))
                          .on_click((_e, cx) => this.runAction("disable", cx))
                          .child(this.busy === "disable" ? "Закрываю…" : "Закрыть доступ"),
                      ),
                    ),
                )
                .when(this.platform === "windows" && !readiness.ready, (hint) =>
                  hint.child(div().text_size(11.5).text_color(t.dim).child("Откроет UAC: установит OpenSSH Server, разрешит порт 22 только для Tailscale (100.64.0.0/10) и настроит authorized_keys.")),
                ),
            ),
          ),
      )
      .when(Boolean(this.error), (el) =>
        el.child(div().p(10).rounded(8).bg(`${t.blocked}18`).border_1().border_color(`${t.blocked}50`)
          .text_size(12).text_color(t.blocked).child(TextView.html("th-error", `<span>${String(this.error).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</span>`).selectable(true))),
      )
      .when(Boolean(this.notice), (el) =>
        el.child(div().p(10).rounded(8).bg(`${t.ansi2}18`).border_1().border_color(`${t.ansi2}50`)
          .text_size(12).text_color(t.ansi2).child(this.notice)),
      )
      .when(this.ts?.status === "ok", (el) =>
        el.child(
          v_flex().p(12).gap(4).rounded(10).bg(t.surface).border_1().border_color(t.border)
            .child(div().pb(2).text_size(12).font_semibold().text_color(t.muted).child("Данные для подключения (телефон / другой ПК)"))
            .child(this.infoRow(t, "ip", "Address", conn.ip))
            .when(Boolean(conn.dns), (r) => r.child(this.infoRow(t, "dns", "MagicDNS", conn.dns)))
            .child(this.infoRow(t, "user", "User", conn.user))
            .child(this.infoRow(t, "port", "Port", String(conn.port)))
            .when(Boolean(conn.hcCmd), (r) => r.child(this.infoRow(t, "hc", "С ПК", conn.hcCmd)))
            .child(div().pt(4).text_size(11.5).line_height("16px").text_color(t.dim)
              .child(this.platform === "windows"
                ? "На телефоне введите Address, User и Port (22). При подключении используйте пароль Windows или вставьте SSH-ключ ниже."
                : "На телефоне или другом ПК используйте Address, User и Port (22). Если включён Tailscale SSH, ключ не нужен.")),
        ),
      )
      .child(
        v_flex().p(12).gap(8).rounded(10).bg(t.surface).border_1().border_color(t.border)
          .child(
            h_flex().items_center().justify_between()
              .child(div().text_size(12).font_semibold().text_color(t.muted).child("SSH-ключ в ~/.ssh/authorized_keys"))
              .child(div().text_size(11.5).text_color(t.dim).child(`Ключей: ${this.authKeyCount}`)),
          )
          .child(
            h_flex().gap(8)
              .child(
                Input.new(this.keyInput).flex_1().h(32).px(10).items_center().rounded(8).border_1()
                  .border_color(this.keyFocused ? t.accent : t.input)
                  .bg(t.background).text_size(12.5).text_color(t.foreground),
              )
              .child(
                div().id("th-add-key").h(32).px(12).flex().items_center().rounded(8)
                  .bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium()
                  .when(!this.keyValue.trim() || this.busy === "key", (s) => s.opacity(0.4))
                  .cursor_pointer().on_click((_e, cx) => this.addKey(cx))
                  .child("Добавить ключ"),
              ),
          ),
      );
  }
}
