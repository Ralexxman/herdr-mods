const stripDot = (s) => (s ?? "").replace(/\.$/, "");

export function parseTailscaleSelf(jsonText) {
  let data;
  try {
    data = JSON.parse(jsonText || "{}");
  } catch {
    return { status: "error", error: "Не удалось разобрать ответ tailscale status --json" };
  }
  if (data.BackendState && data.BackendState !== "Running") {
    return { status: "stopped", state: data.BackendState };
  }
  const self = data.Self ?? {};
  const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : [];
  const ip = ips.find((x) => !String(x).includes(":")) ?? ips[0] ?? "";
  const dns = stripDot(self.DNSName);
  const hostName = self.HostName || dns.split(".")[0] || "";
  const peersOnline = Object.values(data.Peer ?? {}).filter((p) => p && p.Online).length;
  const tailscaleSshSelf = Array.isArray(self.sshHostKeys) && self.sshHostKeys.length > 0;
  if (!ip && !dns) {
    return { status: "stopped", state: data.BackendState || "Not connected" };
  }
  return { status: "ok", ip, dns, hostName, peersOnline, tailscaleSshSelf };
}

const KEY_TYPES = new Set([
  "ssh-ed25519",
  "ssh-rsa",
  "ssh-dss",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "sk-ssh-ed25519@openssh.com",
  "sk-ecdsa-sha2-nistp256@openssh.com",
]);

export function validateSshPublicKey(raw) {
  const line = String(raw ?? "").trim().replace(/\r?\n/g, " ");
  if (!line) return { ok: false, error: "Вставьте публичный SSH-ключ (начинается с ssh-ed25519 или ssh-rsa)." };
  const parts = line.split(/\s+/);
  const [type, body, ...rest] = parts;
  if (!KEY_TYPES.has(type)) {
    return { ok: false, error: "Неизвестный тип ключа. Ожидается ssh-ed25519, ssh-rsa, ecdsa-sha2-* или sk-*." };
  }
  if (!body || !/^[A-Za-z0-9+/=]{16,}$/.test(body)) {
    return { ok: false, error: "Повреждённое тело ключа (ожидается base64)." };
  }
  return { ok: true, type, body, comment: rest.join(" "), line: [type, body, ...rest].join(" ") };
}

export function activeAuthorizedKeys(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

export function appendAuthorizedKey(existingText, rawKey) {
  const parsed = validateSshPublicKey(rawKey);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const lines = activeAuthorizedKeys(existingText);
  const duplicate = lines.some((l) => {
    const [t, b] = l.split(/\s+/);
    return t === parsed.type && b === parsed.body;
  });
  if (duplicate) return { ok: true, changed: false, line: parsed.line, nextText: existingText ?? "" };
  const base = existingText ?? "";
  const sep = !base || base.endsWith("\n") ? "" : "\n";
  return { ok: true, changed: true, line: parsed.line, nextText: `${base}${sep}${parsed.line}\n` };
}

export function buildConnectInfo(ts, user) {
  const address = ts?.ip || ts?.dns || "";
  const cleanUser = String(user ?? "").trim();
  const target = cleanUser && address ? `${cleanUser}@${address}` : address;
  return {
    ip: ts?.ip || "",
    dns: ts?.dns || "",
    address,
    user: cleanUser,
    port: 22,
    hcCmd: target ? `hc machine add ${target}` : "",
    sshCmd: target ? `ssh ${target}` : "",
  };
}

export function computeHostReadiness(platform, ts, sys) {
  if (!ts || ts.status !== "ok") {
    let tsSummary = "Нет подключения к Tailscale";
    if (ts?.status === "missing") tsSummary = "Tailscale CLI не найден";
    else if (ts?.status === "stopped") tsSummary = `Tailscale выключен (${ts.state})`;
    return {
      ready: false,
      level: "no_tailscale",
      summary: tsSummary,
      checks: [],
    };
  }

  if (platform === "windows") {
    const fwOk = Boolean(sys?.firewallTailscale || sys?.firewallBroad);
    const sshOk = Boolean(sys?.sshdInstalled && sys?.sshdRunning && sys?.port22Listening);
    const trap = Boolean(sys?.adminAuthKeysTrap);
    const installing = Boolean(sys?.installing);
    let sshdDetail = "работает на порту 22";
    if (!sys?.sshdInstalled) {
      sshdDetail = installing ? "устанавливается в фоне…" : "не установлен";
    } else if (!sys?.sshdRunning) {
      sshdDetail = installing ? "настраивается и запускается…" : "остановлен";
    } else if (!sys?.port22Listening) {
      sshdDetail = "порт 22 не слушает";
    }
    let fwDetail = "порт 22 закрыт";
    if (sys?.firewallTailscale) fwDetail = "открыт только для Tailscale";
    else if (sys?.firewallBroad) fwDetail = "открыт для всей сети (лучше сузить)";
    const checks = [
      { id: "ts", label: "Tailscale онлайн", ok: true, detail: ts.ip || ts.dns },
      {
        id: "sshd",
        label: "OpenSSH Server (sshd)",
        ok: sshOk,
        warn: !sshOk && installing,
        detail: sshdDetail,
      },
      {
        id: "fw",
        label: "Firewall для Tailscale (100.64.0.0/10)",
        ok: Boolean(sys?.firewallTailscale),
        warn: !sys?.firewallTailscale && Boolean(sys?.firewallBroad),
        detail: fwDetail,
      },
      {
        id: "keys",
        label: "~/.ssh/authorized_keys для админа",
        ok: !trap,
        detail: trap ? "блокируется Match Group administrators" : "работает штатно",
      },
      {
        id: "pair",
        label: "Автоподключение других Herdr",
        ok: Boolean(sys?.bannerOk),
        detail: sys?.bannerOk ? "имя пользователя видно в Tailscale, ключи принимаются сами" : "нажмите «Включить», чтобы настроить",
      },
      {
        id: "hc",
        label: "herdr-core (hc) в PATH",
        ok: Boolean(sys?.hcAvailable),
        detail: sys?.hcAvailable ? "доступен" : "не найден в PATH",
      },
    ];
    const ready = sshOk && fwOk && !trap && Boolean(sys?.bannerOk) && Boolean(sys?.hcAvailable);
    const partial = installing || sys?.sshdInstalled || sys?.sshdRunning || fwOk;
    let level = "closed";
    if (ready) level = "ready";
    else if (partial) level = "partial";
    let summary = "Чтобы подключаться по Tailscale, включите OpenSSH и правило Firewall";
    if (ready) summary = "ПК открыт для других машин и телефона в Tailscale";
    else if (installing) summary = "Идёт установка и настройка OpenSSH Server…";
    return {
      ready,
      installing,
      level,
      summary,
      checks,
    };
  }

  const tsSsh = Boolean(sys?.tailscaleSsh);
  const sshOk = Boolean(tsSsh || sys?.sshdRunning);
  let unixSshDetail = "выключен";
  if (tsSsh) unixSshDetail = "включён (ключи не нужны)";
  else if (sys?.sshdRunning) unixSshDetail = "sshd запущен";
  const checks = [
    { id: "ts", label: "Tailscale онлайн", ok: true, detail: ts.ip || ts.dns },
    {
      id: "ssh",
      label: tsSsh ? "Tailscale SSH" : "SSH-доступ (Tailscale SSH / sshd)",
      ok: sshOk,
      detail: unixSshDetail,
    },
    {
      id: "hc",
      label: "herdr-core (hc) в PATH",
      ok: Boolean(sys?.hcAvailable),
      detail: sys?.hcAvailable ? "доступен" : "не найден в PATH",
    },
  ];
  const ready = sshOk && Boolean(sys?.hcAvailable);
  let level = "closed";
  if (ready) level = "ready";
  else if (sshOk) level = "partial";
  let summary = "Включите Tailscale SSH или sshd для входящих подключений";
  if (ready) summary = tsSsh ? "ПК открыт через Tailscale SSH" : "ПК открыт по SSH в Tailscale";
  return {
    ready,
    level,
    summary,
    checks,
  };
}
