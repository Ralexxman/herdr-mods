// Prints JSON rows: Herdr tabs that lost their Claude session, each with the sessions it could resume.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CLAUDE = join(homedir(), ".claude");
const SHELL = /(^|[\\/])(pwsh|powershell|cmd|bash|zsh|fish|sh|nu)(\.exe)?$/i;
const MAX_CHOICES = 6;

export const projectDir = (cwd) => join(CLAUDE, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));

export function sessionTitle(text) {
  let title = null;
  let firstPrompt = null;
  for (const line of text.split("\n")) {
    if (line.includes('"custom-title"') || line.includes('"ai-title"')) {
      try {
        const d = JSON.parse(line);
        title = d.customTitle ?? d.aiTitle ?? title;
        if (d.type === "custom-title") break;
      } catch {}
    } else if (!firstPrompt && line.includes('"type":"user"')) {
      try {
        const c = JSON.parse(line).message?.content;
        const s = typeof c === "string" ? c : c?.find?.((b) => b.type === "text")?.text;
        if (s && !s.startsWith("<")) firstPrompt = s.replace(/\s+/g, " ").slice(0, 120);
      } catch {}
    }
  }
  return title ?? firstPrompt ?? "(без названия)";
}

function sessions(cwd) {
  const dir = projectDir(cwd);
  let names;
  try {
    // Only UUID names: the id is typed into a shell as `claude --resume <id>`.
    names = readdirSync(dir).filter((n) => /^[0-9a-f-]{36}\.jsonl$/.test(n));
  } catch {
    return [];
  }
  return names
    .map((n) => ({ id: n.slice(0, -6), file: join(dir, n), mtime: statSync(join(dir, n)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
}

function record(address) {
  try {
    return JSON.parse(readFileSync(join(CLAUDE, "herdr-sessions", `${address.replace(/[^\w.-]/g, "_")}.json`), "utf8"));
  } catch {
    return null;
  }
}

const withTitle = (s) => ({ id: s.id, mtime: s.mtime, title: sessionTitle(readFileSync(s.file, "utf8")) });

export function scan(terminals) {
  const live = terminals.filter((t) => t.state === "live" && t.where);
  const running = new Set(live.filter((t) => t.agent === "claude-code").map((t) => record(t.address)?.sessionId).filter(Boolean));
  const lost = live.filter((t) => SHELL.test(t.agent ?? "")).map((t) => ({ t, rec: record(t.address) }));
  const taken = new Set([...running, ...lost.map((l) => l.rec?.sessionId).filter(Boolean)]);
  // Recorded tabs first, so guesses for tabs sharing a folder skip the sessions those tabs own.
  lost.sort((a, b) => Boolean(b.rec) - Boolean(a.rec) || a.t.where.localeCompare(b.t.where));
  const rows = [];
  for (const { t, rec } of lost) {
    const cwd = rec?.cwd ?? t.cwd;
    const all = sessions(cwd).filter((s) => !running.has(s.id));
    let pick;
    if (rec) pick = all.find((s) => s.id === rec.sessionId);
    else {
      pick = all.find((s) => !taken.has(s.id));
      if (pick) taken.add(pick.id);
    }
    if (!pick) continue;
    const choices = [pick, ...all.filter((s) => s !== pick).slice(0, MAX_CHOICES - 1)].map(withTitle);
    rows.push({ address: t.address, where: t.where, cwd, recorded: Boolean(rec), choices });
  }
  return rows;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  const ls = JSON.parse(execFileSync("hc", ["ls", "--json"], { encoding: "utf8" }));
  process.stdout.write(JSON.stringify(scan(ls.terminals ?? [])));
}
