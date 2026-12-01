// Accepts SSH keys that another Herdr sends here with Taildrop (machine-add-tailscale),
// so it can add this Windows PC without a password. Windows Taildrop saves into Downloads.
import { exec, home, readTextFile, writeTextFile, watchFolder, notify } from "herdr";

const PAIR_FILE = /[\\/]herdr-ssh-([A-Za-z0-9._-]+?)(?: \(\d+\))?\.pub$/i;
const KEY_LINE = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{16,}( [^\r\n]*)?$/;

export function pairSender(path) {
  return path.match(PAIR_FILE)?.[1] ?? null;
}

export function withKey(authorizedKeys, line) {
  if (!KEY_LINE.test(line)) return null;
  const body = line.split(" ")[1];
  const text = authorizedKeys ?? "";
  if (text.split(/\r?\n/).some((l) => !l.trim().startsWith("#") && l.trim().split(/\s+/)[1] === body)) return text;
  return `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`;
}

async function accept(path) {
  const from = pairSender(path);
  if (!from) return;
  // A browser download carries Mark of the Web and a Taildrop save does not: only trust the latter.
  if (await readTextFile(`${path}:Zone.Identifier`).catch(() => null)) return;
  const line = (await readTextFile(path).catch(() => null))?.trim();
  if (!line) return;
  const keysPath = `${home()}/.ssh/authorized_keys`;
  const current = await readTextFile(keysPath).catch(() => null);
  const next = withKey(current, line);
  if (next === null) return;
  if (next !== (current ?? "")) await writeTextFile(keysPath, next, current);
  // cmd.exe parses its own line, so skip the cleanup for a path it could misread.
  if (!/[&|<>^%"!]/.test(path)) await exec("cmd.exe", ["/d", "/c", "del", "/q", path.replace(/\//g, "\\")]).catch(() => null);
  if (next !== (current ?? "")) notify({ title: `${from} подключён по SSH`, body: "Его ключ добавлен в ~/.ssh/authorized_keys.", level: "success" });
}

export function startPairing(cx) {
  const downloads = `${home()}/Downloads`;
  cx.spawn(async () => {
    for (;;) {
      const changed = await watchFolder(downloads).catch(() => null);
      if (!changed) return;
      for (const p of changed) await accept(p).catch(() => null);
    }
  });
}
