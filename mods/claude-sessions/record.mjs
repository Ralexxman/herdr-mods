// Claude Code SessionStart/SessionEnd hook: remembers which Claude session runs in which Herdr terminal.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const terminal = process.env.HC_TERMINAL_ID;
// shortcut: only interactive sessions; a nested `claude -p` that still reports "cli" would overwrite the record.
if (terminal && process.env.CLAUDE_CODE_ENTRYPOINT === "cli") {
  try {
    const input = JSON.parse(readFileSync(0, "utf8"));
    const dir = join(homedir(), ".claude", "herdr-sessions");
    const file = join(dir, `${terminal.replace(/[^\w.-]/g, "_")}.json`);
    if (input.hook_event_name === "SessionStart") {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify({ sessionId: input.session_id, cwd: input.cwd, at: Date.now() }));
    } else if (input.hook_event_name === "SessionEnd" && ["prompt_input_exit", "logout"].includes(input.reason)) {
      rmSync(file, { force: true });
    }
  } catch {}
}
process.stdout.write("{}");
