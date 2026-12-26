// OpenCode Go plan limits from https://opencode.ai/inference/go/v1/usage, keyed by OpenCode's own login.

import { exec, home } from "herdr";

const URL = "https://opencode.ai/inference/go/v1/usage";
const METERS = [
  { key: "rolling", label: "5 часов" },
  { key: "weekly", label: "Неделя" },
  { key: "monthly", label: "Месяц" },
];

// OpenCode keeps its /connect login in opencode.db (table credential), which a mod can't open itself.
const READ_TOKEN = `import sqlite3,sys,json
c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)
r=c.execute("select value from credential where integration_id='opencode' and active=1 order by time_updated desc").fetchone()
print(json.loads(r[0]).get('access','') if r else '')`;

export class OpencodeGo {
  name = "OpenCode Go";
  every = 60000;
  usage = null;

  async refresh() {
    const db = await exec("python", ["-c", READ_TOKEN, `${home()}/.local/share/opencode/opencode.db`])
      .catch(() => { throw new Error("Нужен python, чтобы прочитать вход OpenCode"); });
    const key = db.stdout.trim();
    if (!key) throw new Error("Нет входа, выполните /connect в OpenCode");
    const res = await fetch(URL, { headers: { Authorization: `Bearer ${key}` } });
    if (res.status === 401) throw new Error("Ключ не принят");
    if (res.status === 403) throw new Error("Нет подписки на этот ключ");
    if (!res.ok) throw new Error(`Ошибка HTTP ${res.status}`);
    this.usage = (await res.json()).usage;
    if (!this.rows(Date.now()).length) throw new Error("Нет данных");
  }

  rows(now) {
    return METERS.flatMap(({ key, label }) => {
      const m = this.usage?.[key];
      if (m?.percent == null) return [];
      const resets = Date.parse(m.resetsAt);
      const expired = resets <= now;
      return [{ label, pct: expired ? 0 : Math.round(m.percent), resetIn: expired || isNaN(resets) ? null : resets - now }];
    });
  }
}
