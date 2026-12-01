// Add a machine: Tailscale peers + ~/.ssh/config hosts (or type one),
// each added with one click (`hc machine add --install`).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { hc, exec, home, appHome, readTextFile, writeTextFile, theme, props, closeOverlay, shared, setShared, window } from "herdr";

const I = (name) => `mods/workspace-chrome/${name}.svg`;
const shellArg = (target) => /^[a-z0-9_@%+=:,./-]+$/i.test(target) ? target : "'" + target.replace(/'/g, "'\\''") + "'";
const stripDot = (s) => (s ?? "").replace(/\.$/, "");

async function includeFiles(value) {
  const paths = (value.match(/"[^"]*"|\S+/g) ?? [])
    .map((p) => p.replace(/^"|"$/g, ""))
    .map((p) => (p.startsWith("~/") ? `${home()}/${p.slice(2)}` : p.startsWith("/") || /^[a-z]:[\\/]/i.test(p) ? p : `${home()}/.ssh/${p}`));
  const files = [];
  for (const p of paths) {
    if (!/[*?[]/.test(p)) {
      files.push(p);
      continue;
    }
    const glob = /^[a-z]:/i.test(p) ? p.replace(/\\/g, "/") : p;
    const r = await exec("sh", ["-c", 'IFS=; for p in "$@"; do for f in $p; do [ -f "$f" ] && printf "%s\\n" "$f"; done; done', "sh", glob]).catch(() => null);
    files.push(...(r?.stdout ?? "").split("\n").filter(Boolean));
  }
  return files;
}

async function parseConfig(text, hosts = [], depth = 0) {
  let cur = null;
  for (const raw of (text ?? "").split("\n")) {
    const m = raw.trim().match(/^([^\s#=]+)\s*=?\s*(.*)$/);
    if (!m) continue;
    const [key, value] = [m[1].toLowerCase(), m[2].trim()];
    if (key === "host" || key === "match") {
      const names = key === "host" ? value.split(/\s+/).filter((h) => h && !/[*?!]/.test(h) && !hosts.some((x) => x.alias === h || x.aliases.includes(h))) : [];
      cur = names.length ? { alias: names[0], aliases: names.slice(1), hostname: null, user: null } : null;
      if (cur) hosts.push(cur);
    } else if (key === "include" && depth < 16) {
      for (const f of await includeFiles(value)) await parseConfig(await readTextFile(f).catch(() => null), hosts, depth + 1);
    } else if (cur && key === "hostname") cur.hostname = value;
    else if (cur && key === "user") cur.user = value;
  }
  return hosts;
}

async function runTailscale(args) {
  const bins = window()?.platform === "macos"
    ? ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]
    : ["tailscale"];
  let res = null;
  for (const bin of bins) {
    res = await exec(bin, args).catch(() => null);
    if (res && (res.code === 0 || res.stdout?.trim().startsWith("{"))) break;
  }
  return res;
}

const sshBatch = (target, extra = []) => exec("ssh", [
  "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=8", ...extra, target, "exit",
]).catch((e) => ({ code: 255, stdout: "", stderr: String(e) }));

// The Windows host's sshd shows `herdr-user=<name>` before login (tailscale-host sets it up).
async function windowsHostUser(host) {
  const r = await sshBatch(`herdr@${host}`, ["-o", "PreferredAuthentications=publickey"]);
  return `${r.stderr}\n${r.stdout}`.match(/herdr-user=(\S+)/)?.[1] ?? null;
}

async function ownPublicKey() {
  const dir = `${home()}/.ssh`;
  const read = async () => {
    for (const n of ["id_ed25519", "id_ecdsa", "id_rsa"]) {
      const k = (await readTextFile(`${dir}/${n}.pub`).catch(() => null))?.trim();
      if (k) return k;
    }
    return null;
  };
  const existing = await read();
  if (existing) return existing;
  await exec("ssh-keygen", ["-t", "ed25519", "-N", "", "-q", "-f", `${dir}/id_ed25519`]).catch(() => null);
  return read();
}

// One non-interactive `tailscale ssh user@host true`: "ok", "denied" (policy refuses that user),
// { check: url } (Tailscale wants a browser confirmation) or { error }.
async function tailscaleSshProbe(target) {
  const win = window()?.platform === "windows";
  const r = await (win
    ? exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      `${appHome().replace(/\\/g, "/")}/mods/machine-add-tailscale/ts-probe.ps1`, "-Target", target])
    : exec("perl", ["-e", "alarm shift; exec @ARGV or exit 127", "8",
      window()?.platform === "macos" ? "/Applications/Tailscale.app/Contents/MacOS/Tailscale" : "tailscale", "ssh", target, "true"])
  ).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
  const text = `${r.stderr}\n${r.stdout}`;
  const code = win ? Number(text.match(/exit=(\d+)/)?.[1] ?? 1) : r.code;
  if (code === 0) return "ok";
  if (/does not permit/i.test(text)) return "denied";
  const url = text.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0];
  if (url) return { check: url };
  return { error: text.replace(/exit=\d+/, "").trim() || `tailscale ssh exited with ${code}` };
}

function openUrl(url) {
  const p = window()?.platform;
  if (p === "windows") return exec("rundll32.exe", ["url.dll,FileProtocolHandler", url]).catch(() => null);
  return exec(p === "macos" ? "open" : "xdg-open", [url]).catch(() => null);
}

async function readTailscalePeers() {
  const res = await runTailscale(["status", "--json"]);
  if (!res) return { status: "missing", peers: [] };
  let data = null;
  try {
    data = JSON.parse(res.stdout || "{}");
  } catch {
    return { status: "error", message: (res.stderr || res.stdout || "tailscale status failed").trim(), peers: [] };
  }
  if (data.BackendState && data.BackendState !== "Running") {
    return { status: "stopped", state: data.BackendState, peers: [] };
  }
  const peers = Object.values(data.Peer ?? {})
    .filter((p) => p && !/^(ios|android)$/i.test(p.OS ?? ""))
    .map((p) => {
      const dns = stripDot(p.DNSName);
      const ip = (p.TailscaleIPs ?? []).find((x) => !x.includes(":")) ?? (p.TailscaleIPs ?? [])[0] ?? "";
      const name = p.HostName || dns.split(".")[0] || ip;
      return {
        key: `ts:${p.ID || dns || ip || name}`,
        name,
        dns,
        ip,
        os: p.OS || "",
        online: Boolean(p.Online),
        tailscaleSsh: Array.isArray(p.sshHostKeys) && p.sshHostKeys.length > 0,
      };
    })
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return { status: "ok", peers, self: stripDot(data.Self?.DNSName).split(".")[0] || data.Self?.HostName || "herdr" };
}

export default class MachineAddTailscale extends View {
  init(_props, cx) {
    this.hosts = null;
    this.tailscale = null;
    this.added = [];
    this.state = {}; // key -> "adding" | error text
    this.commands = {}; // key -> terminal command to copy on auth/host_key failure
    this.pending = new Map(); // key -> { name, target }
    this.probing = new Set(); // peer keys whose Tailscale SSH user is being found
    this.refreshing = false;

    this.tsUser = typeof shared("tailscale.sshUser") === "string" ? shared("tailscale.sshUser") : "";
    this.tsUserInput = InputState.new({ placeholder: "SSH user (optional)" });
    if (this.tsUser) this.tsUserInput.set_value(this.tsUser);
    this.tsUserFocused = false;
    this.tsUserInput.on("change", (_e, cx) => {
      this.tsUser = this.tsUserInput.value();
      setShared("tailscale.sshUser", this.tsUser);
      cx.notify();
    });
    this.tsUserInput.on("focus", (_e, cx) => { this.tsUserFocused = true; cx.notify(); });
    this.tsUserInput.on("blur", (_e, cx) => { this.tsUserFocused = false; cx.notify(); });

    this.typed = "";
    this.input = InputState.new({ placeholder: "user@host" });
    this.input.on("change", (_e, cx) => { this.typed = this.input.value(); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.add(this.typed, cx));
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());

    this.macs = {};
    this.opened = {};
    this.handle = cx.focus_handle();

    cx.spawn(async (cx) => {
      const [sshText, ts] = await Promise.all([
        readTextFile(`${home()}/.ssh/config`).catch(() => null),
        readTailscalePeers(),
      ]);
      this.hosts = await parseConfig(sshText);
      this.tailscale = ts;
      await this.refresh();
      cx.notify();
    });

    cx.timer.every(3000, (cx) => {
      if ((!this.pending.size && !this.added.length) || this.refreshing) return;
      this.refreshing = true;
      cx.spawn(async (cx) => {
        try {
          await this.refresh();
          cx.notify();
        } finally {
          this.refreshing = false;
        }
      });
    });
  }

  async refresh() {
    const r = await hc(["machine", "ls", "--json"]).catch(() => null);
    try {
      this.added = r?.code === 0 ? (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary) : [];
    } catch {
      this.added = [];
    }
    for (const [key, meta] of this.pending) {
      if (!this.findAdded(meta.candidates)) continue;
      this.pending.delete(key);
      delete this.state[key];
      if (this.typed.trim() === key) {
        this.input.set_value("");
        this.typed = "";
      }
      await this.checkMac(meta.name || key, meta.candidates);
    }
  }

  findAdded(candidates) {
    const list = candidates.filter(Boolean).map((s) => s.toLowerCase());
    return this.added.find((m) =>
      [m.target, m.name, m.host].filter(Boolean).some((v) => list.includes(String(v).toLowerCase())),
    );
  }

  peerCandidates(p) {
    return [p.name, p.dns, p.ip, p.dns?.split(".")[0]];
  }

  matchingSshHost(p) {
    const cands = this.peerCandidates(p).filter(Boolean).map((s) => s.toLowerCase());
    return (this.hosts ?? []).find((h) =>
      [h.alias, h.hostname, ...(h.aliases ?? [])].filter(Boolean).some((v) => cands.includes(v.toLowerCase())),
    );
  }

  addPeer(p, cx) {
    const sshMatch = this.matchingSshHost(p);
    const machineName = !/\s/.test(p.name) ? p.name : (p.dns ? p.dns.split(".")[0] : p.name.replace(/\s+/g, "-"));
    if (sshMatch) {
      this.runAdd(p.key, {
        hcArgs: ["machine", "add", sshMatch.alias, "--install", "--json"],
        copyCmd: `hc machine add ${shellArg(sshMatch.alias)} --install`,
        candidates: [sshMatch.alias, machineName, ...this.peerCandidates(p)],
        name: p.name,
      }, cx);
      return;
    }
    const host = p.dns || p.ip || p.name;
    const user = this.tsUser.trim();
    const target = user ? `${user}@${host}` : host;
    if (p.tailscaleSsh) {
      this.pairTailscaleSsh(p, host, machineName, cx);
    } else if (/^windows$/i.test(p.os)) {
      this.pairWindows(p, host, machineName, cx);
    } else {
      this.runAdd(p.key, {
        hcArgs: ["machine", "add", target, "--name", machineName, "--install", "--json"],
        copyCmd: `hc machine add ${shellArg(target)} --name ${shellArg(machineName)} --install`,
        candidates: [target, machineName, ...this.peerCandidates(p)],
        name: p.name,
      }, cx);
    }
  }

  // Tailscale SSH needs the remote account name, which Tailscale doesn't tell us: try the typed
  // one, the one that worked before, the hostname's first word (Linux installers name hosts
  // `<user>-<model>`) and ours. Policy refuses a wrong name at once; "check" wants a browser.
  pairTailscaleSsh(p, host, machineName, cx) {
    const key = p.key;
    if (this.state[key] === "adding" || this.probing.has(key)) return;
    this.probing.add(key);
    this.state[key] = "adding";
    cx.notify();
    const remembered = shared(`tailscale.sshUser.${p.name}`);
    const users = [...new Set([
      this.tsUser.trim(),
      typeof remembered === "string" ? remembered : "",
      p.name.split(/[-.\s]/)[0].toLowerCase(),
      home().replace(/[\\/]+$/, "").split(/[\\/]/).pop(),
    ].filter((u) => /^[a-z_][a-z0-9._-]*$/i.test(u ?? "") && u !== "root"))];
    const add = (user) => {
      setShared(`tailscale.sshUser.${p.name}`, user);
      delete this.state[key];
      const via = `tailscale ssh ${user}@${host}`;
      this.runAdd(key, {
        hcArgs: ["machine", "add", "--via", via, "--name", machineName, "--install", "--json"],
        copyCmd: `hc machine add --via ${shellArg(via)} --name ${shellArg(machineName)} --install`,
        candidates: [`${user}@${host}`, machineName, ...this.peerCandidates(p)],
        name: p.name,
      }, cx);
    };
    cx.spawn(async (cx) => {
      try { await this.probeUsers(p, host, users, add, cx); } finally { this.probing.delete(key); }
    });
  }

  async probeUsers(p, host, users, add, cx) {
    const key = p.key;
    for (const user of users) {
      let res = await tailscaleSshProbe(`${user}@${host}`);
      if (res === "denied") continue;
      if (res?.check) {
        openUrl(res.check);
        this.state[key] = `Tailscale просит подтвердить вход на ${p.name} как ${user}: страница открыта в браузере. Подключение продолжится само.`;
        this.commands[key] = res.check;
        cx.notify();
        for (let i = 0; i < 40 && res?.check; i++) {
          await new Promise((r) => cx.timer.after(3000, r));
          res = await tailscaleSshProbe(`${user}@${host}`);
        }
        if (res?.check) {
          this.state[key] = `Вход на ${p.name} так и не подтвердили в браузере. Нажмите на машину ещё раз.`;
          return cx.notify();
        }
        this.state[key] = "adding";
      }
      if (res === "ok") return add(user);
      this.state[key] = `Не удалось войти на ${p.name} как ${user}: ${res?.error ?? res}`;
      return cx.notify();
    }
    this.state[key] = `Tailscale не пускает на ${p.name} ни под одним из имён (${users.join(", ")}). Впишите имя пользователя на ${p.name} в поле «SSH user» и нажмите ещё раз.`;
    cx.notify();
  }

  // Windows has no Tailscale SSH: learn the account from the host's sshd banner, Taildrop our
  // public key to it (its Herdr adds the key), then wait until key login works.
  pairWindows(p, host, machineName, cx) {
    const key = p.key;
    if (this.state[key] === "adding") return;
    this.state[key] = "adding";
    cx.notify();
    const fail = (text, command) => {
      this.state[key] = text;
      if (command) this.commands[key] = command;
      cx.notify();
    };
    cx.spawn(async (cx) => {
      const user = (await windowsHostUser(host)) || this.tsUser.trim();
      if (!user) {
        return fail(`${p.name} не сообщает имя пользователя. Откройте на нём Herdr → «Share this PC in Tailscale (SSH)» и нажмите «Включить».`);
      }
      const target = `${user}@${host}`;
      const add = () => {
        delete this.state[key];
        this.runAdd(key, {
          hcArgs: ["machine", "add", target, "--name", machineName, "--install", "--json"],
          copyCmd: `hc machine add ${shellArg(target)} --name ${shellArg(machineName)} --install`,
          candidates: [target, machineName, ...this.peerCandidates(p)],
          name: p.name,
        }, cx);
      };
      if ((await sshBatch(target)).code === 0) return add();

      const pub = await ownPublicKey();
      if (!pub) return fail("Не удалось создать SSH-ключ в ~/.ssh.", `ssh-keygen -t ed25519`);
      const file = `${home()}/.ssh/herdr-ssh-${this.tailscale?.self || "herdr"}.pub`;
      const old = await readTextFile(file).catch(() => null);
      if (old?.trim() !== pub) await writeTextFile(file, `${pub}\n`, old);
      const sent = await runTailscale(["file", "cp", file, `${p.ip || host}:`]);
      if (sent?.code !== 0) {
        const why = (sent?.stderr || sent?.stdout || "tailscale file cp failed").trim();
        return window()?.platform === "linux"
          ? fail(`Tailscale не дал отправить ключ (${why}). Один раз выполните в терминале команду ниже и нажмите ${p.name} ещё раз.`, "sudo tailscale set --operator=$USER")
          : fail(`Не удалось отправить ключ на ${p.name}: ${why}`);
      }
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => cx.timer.after(3000, r));
        if ((await sshBatch(target)).code === 0) return add();
      }
      fail(`${p.name} не принял ключ за минуту. На нём должен быть запущен Herdr, а в «Share this PC» все пункты зелёные.`);
    });
  }

  add(target, cx) {
    target = target.trim();
    if (!target) return;
    this.runAdd(target, {
      hcArgs: ["machine", "add", target, "--install", "--json"],
      copyCmd: `hc machine add ${shellArg(target)} --install`,
      candidates: [target],
      name: target,
    }, cx);
  }

  runAdd(key, { hcArgs, copyCmd, candidates, name }, cx) {
    if (this.state[key] === "adding") return;
    this.pending.delete(key);
    this.commands[key] = copyCmd;
    this.state[key] = "adding";
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await hc(hcArgs).catch((e) => ({ code: 1, stderr: String(e), stdout: "" }));
      let why = null;
      try {
        why = r.code === 0 ? null : (JSON.parse(r.stdout || r.stderr).error ?? { message: (r.stderr || r.stdout).trim() });
      } catch {
        why = { message: (r.stderr || r.stdout || "it didn't answer").trim() };
      }
      if (!why) {
        delete this.state[key];
        if (this.typed.trim() === key) {
          this.input.set_value("");
          this.typed = "";
        }
        await this.refresh();
        await this.checkMac(key, candidates);
      } else if (["hc_missing", "incompatible", "login_needed", "auth_failed", "host_key"].includes(why.kind) || /password|passphrase|host key|permission denied|login/i.test(why.message ?? "")) {
        this.pending.set(key, { name, candidates });
        this.state[key] = `Couldn't add ${name} here: it needs you to answer something (a password, a new host key, or tailscale check). Run \`${copyCmd}\` in a terminal.`;
      } else {
        this.state[key] = why.message || "it didn't work";
      }
      await this.refresh();
      cx.notify();
    });
  }

  async checkMac(key, candidates) {
    const m = this.findAdded(candidates);
    if (!m) return;
    const r = await exec("sh", ["-c", 'uname; command -v herdr-core || echo "$HOME/.local/bin/herdr-core"'], { on: m.name }).catch(() => null);
    const [os, core] = (r?.stdout ?? "").trim().split("\n");
    if (os === "Darwin") this.macs[key] = { name: m.name, core: core ?? "~/.local/bin/herdr-core" };
  }

  logoutCard(t, m) {
    const command = `sudo loginctl enable-linger -- ${shellArg(m.logout_linger_user ?? "<user>")}`;
    return v_flex().id(`ma-logout-${m.name}`).mx(10).mb(8).p(12).gap(8).rounded(10)
      .bg(t.blocked + "14").border_1().border_color(t.blocked + "40")
      .child(div().text_size(12.8).font_semibold().text_color(t.foreground).child(`Agents on ${m.name} stop when you disconnect`))
      .child(div().text_size(12.5).line_height("18px").text_color(t.muted)
        .child("The server ends your programs when your last login closes, for example when your laptop sleeps."))
      .child(div().text_size(12.5).text_color(t.muted).child(`Run this on ${m.name} once:`))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).child(command))
        .child(div().id(`ma-logout-copy-${m.name}`).px(10).py(4).rounded(6).bg(t.raised).text_color(t.foreground)
          .text_size(12).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { cx.write_to_clipboard(command); this.copiedCommand = command; cx.notify(); })
          .child(this.copiedCommand === command ? "Copied" : "Copy")));
  }

  macCard(t, key) {
    const mac = this.macs[key];
    return v_flex()
      .mx(10).mb(8).p(12).gap(8).rounded(10)
      .bg(t.blocked + "14").border_1().border_color(t.blocked + "40")
      .child(div().text_size(12.8).font_semibold().text_color(t.foreground).child(`${mac.name} is a Mac: allow its folders once`))
      .child(div().text_size(12.5).line_height("18px").text_color(t.muted)
        .child("macOS asks on the Mac's own screen before an agent reads Desktop, Documents or Downloads, and waits until someone answers. Give herdr-core Full Disk Access there and it never asks again: in the list, press + and pick this file:"))
      .child(div().px(8).py(4).rounded(6).bg(t.background).border_1().border_color(t.border).text_size(12).text_color(t.foreground).child(mac.core))
      .child(h_flex().gap(8).items_center()
        .child(div().id(`ma-mac-${key}`).h(28).px(12).flex().items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium().cursor_pointer()
          .hover((s) => s.opacity(0.88))
          .on_click((_e, cx) => {
            exec("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"], { on: mac.name }).catch(() => null);
            this.opened[key] = true;
            cx.notify();
          })
          .child(`Open the setting on ${mac.name}`))
        .when(Boolean(this.opened[key]), (el) => el.child(div().text_size(12).text_color(t.dim).child("It's open on the Mac's screen."))));
  }

  close() {
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    if (e.key === "escape") { this.close(); cx.stop_propagation(); }
  }

  message(t, key, idPrefix = "ma") {
    const text = String(this.state[key]).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const command = this.commands[key] ?? `hc machine add ${shellArg(key)} --install`;
    return v_flex().gap(5)
      .child(div().text_size(12).text_color(t.blocked).child(TextView.html(`${idPrefix}-message-${key}`, `<span>${text}</span>`).selectable(true)))
      .when(this.pending.has(key), (el) => el.child(h_flex().child(div()
        .id(`${idPrefix}-copy-${key}`).px(10).py(4).rounded(6).bg(t.raised).text_color(t.foreground)
        .text_size(12).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.write_to_clipboard(command); this.copiedCommand = command; cx.notify(); })
        .child(this.copiedCommand === command ? "Copied" : "Copy"))));
  }

  row(t, key, label, sub, { onAdd, machine = null, dotColor = null }) {
    const st = this.state[key];
    const done = Boolean(machine);
    const right = done
      ? h_flex().gap(5).items_center().text_size(12).text_color(t.ansi2).child(svg(I("circle-check")).size(13)).child("Added")
      : st === "adding"
        ? h_flex().gap(6).items_center().text_size(12).text_color(t.muted).child(svg(I("spinner")).size(12).text_color(t.working).spin(900)).child("Connecting")
        : div()
            .id(`ma-add-${key}`).px(10).h(26).flex().items_center().rounded(7)
            .border_1().border_color(t.input).bg(t.raised).text_size(12).font_medium()
            .cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => onAdd(cx))
            .child("Add");
    const idle = !done && !st;
    return v_flex()
      .flex_none()
      .child(
        h_flex()
          .id(`ma-row-${key}`).h(40).px(10).gap(10).items_center().rounded(8)
          .hover((s) => s.bg(t.hover))
          .when(idle, (el) => el.cursor_pointer().on_click((_e, cx) => onAdd(cx)))
          .child(svg(I("server")).size(15).text_color(t.muted))
          .when(Boolean(dotColor), (el) => el.child(div().size(7).flex_none().rounded_full().bg(dotColor)))
          .child(div().flex_none().text_size(13).text_color(t.foreground).child(label))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(sub ?? ""))
          .child(right),
      )
      .when(typeof st === "string" && st !== "adding", (el) => el.child(div().px(35).pb(6).child(this.message(t, key))))
      .when(Boolean(this.macs[key]), (el) => el.child(this.macCard(t, key)))
      .when(machine?.keeps_running_after_logout === false, (el) => el.child(this.logoutCard(t, machine)));
  }

  renderTailscaleSection(t) {
    const ts = this.tailscale;
    const peers = (ts?.peers ?? []).filter((p) => !this.findAdded(this.peerCandidates(p)));
    const header = h_flex().pt(14).pb(6).gap(8).items_center()
      .child(div().flex_1().text_size(11.5).font_medium().text_color(t.dim).child("From Tailscale"))
      .when(ts?.status === "ok" && peers.length > 0, (el) =>
        el.child(
          Input.new(this.tsUserInput)
            .w(150).h(24).px(8).items_center().rounded(6).border_1()
            .border_color(this.tsUserFocused ? t.accent : t.input)
            .bg(t.background).text_size(11.5).text_color(t.foreground),
        ),
      );

    let body = [];
    if (ts === null) {
      body = [div().px(10).py(6).text_size(12.5).text_color(t.dim).child("Checking Tailscale…")];
    } else if (ts.status === "missing") {
      body = [div().px(10).py(6).text_size(12.5).text_color(t.dim).child("Tailscale CLI not found")];
    } else if (ts.status === "stopped") {
      body = [div().px(10).py(6).text_size(12.5).text_color(t.dim).child(`Tailscale is ${ts.state}`)];
    } else if (ts.status === "error") {
      body = [div().px(10).py(6).text_size(12.5).text_color(t.blocked).child(ts.message)];
    } else if (peers.length === 0) {
      body = [div().px(10).py(6).text_size(12.5).text_color(t.dim).child(ts.peers.length ? "All Tailscale machines are added" : "No other machines in your tailnet")];
    } else {
      body = peers.map((p) => {
        const sshMatch = this.matchingSshHost(p);
        const mode = sshMatch ? `ssh ${sshMatch.alias}` : p.tailscaleSsh ? "tailscale ssh" : "ssh";
        const sub = [p.os, p.ip, p.online ? mode : "offline"].filter(Boolean).join(" · ");
        return this.row(t, p.key, p.name, sub, {
          dotColor: p.online ? t.ansi2 : t.dim,
          onAdd: (cx) => this.addPeer(p, cx),
        });
      });
    }

    return v_flex().flex_none().child(header).children(body);
  }

  render() {
    const t = theme();
    const hosts = this.hosts ?? [];
    const peerCands = (this.tailscale?.peers ?? []).flatMap((p) => this.peerCandidates(p)).filter(Boolean).map((s) => s.toLowerCase());
    const sshRows = hosts.filter((h) => !this.findAdded([h.alias]) && !peerCands.includes(h.alias.toLowerCase()) && !(h.hostname && peerCands.includes(h.hostname.toLowerCase())));

    return v_flex()
      .id("machine-add-tailscale")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().child("Add a machine"))
        .child(div().id("ma-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc")))
      .child(div().pt(6).text_size(12.8).line_height("19px").text_color(t.muted)
        .child("Pick a Tailscale machine, an ssh host, or type one below: agents there keep running while your laptop sleeps."))
      .child(
        v_flex()
          .id("ma-lists")
          .max_h(360)
          .min_h(0)
          .flex_shrink(1)
          .overflow_y_scroll()
          .child(this.renderTailscaleSection(t))
          .child(div().pt(14).pb(6).text_size(11.5).font_medium().text_color(t.dim)
            .child(this.hosts === null ? "From your ssh config" : sshRows.length ? "From your ssh config" : "No extra hosts in ~/.ssh/config"))
          .children(
            this.hosts === null
              ? [div().px(10).py(6).text_size(12.5).text_color(t.dim).child("Reading ~/.ssh/config…")]
              : sshRows.map((h) => this.row(t, h.alias, h.alias, [h.user, h.hostname].filter(Boolean).join("@") || (h.aliases.length ? `also ${h.aliases.join(", ")}` : ""), {
                  onAdd: (cx) => this.add(h.alias, cx),
                })),
          )
          .when(this.added.length > 0, (el) =>
            el.child(div().pt(14).pb(6).text_size(11.5).font_medium().text_color(t.dim).child("Added"))
              .children(this.added.map((m) => this.row(t, m.target, m.name, m.target, { machine: m, onAdd: () => {} }))),
          ),
      )
      .child(div().pt(14).pb(6).text_size(11.5).font_medium().text_color(t.dim).child("Or type how ssh reaches it"))
      .child(
        h_flex().gap(8)
          .child(
            Input.new(this.input).flex_1().h(34).px(10).gap(6).items_center().rounded(8).border_1()
              .border_color(this.inputFocused ? t.accent : t.input)
              .bg(t.background).text_size(13).text_color(t.foreground),
          )
          .child(
            div().id("ma-add-typed").h(34).px(14).flex().items_center().rounded(8).bg(t.solid)
              .text_color(t.solid_foreground).text_size(12.5).font_medium()
              .when(!this.typed.trim(), (el) => el.opacity(0.4))
              .cursor_pointer().on_click((_e, cx) => this.add(this.typed, cx)).child("Add"),
          ),
      )
      .when(Boolean(this.typed.trim() && this.state[this.typed.trim()]), (el) => el.child(div().pt(6).child(this.message(t, this.typed.trim(), "ma-typed"))));
  }
}
