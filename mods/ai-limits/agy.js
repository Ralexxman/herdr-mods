// agy (Antigravity CLI) limits from `agy usage`, shown only while agy is logged into aisw's active account.

import { appHome, exec, home } from "herdr";
import { accountProblem, parseUsage } from "./agy-usage.js";

const USAGE_EVERY = 5 * 60000;

export class Agy {
  name = "Antigravity";
  // The account is cheap to check, so a switch in aisw shows soon; `agy usage` starts a whole agy, so it runs rarely.
  every = 15000;
  usage = null;
  account = null;
  askedAt = 0;
  failed = null;

  async refresh() {
    await this.readAccount();
    if (Date.now() - this.askedAt >= USAGE_EVERY) {
      this.askedAt = Date.now();
      this.failed = "Лимиты не получены";
      // Without its own log file every call would leave a new one in agy's log folder.
      const r = await exec("agy", ["--log-file", `${home()}/.gemini/antigravity-cli/log/herdr-limits.log`, "usage", "--json"])
        .catch(() => { throw new Error((this.failed = "Команда agy не ответила")); });
      const usage = r.code ? null : JSON.parse(r.stdout);
      if (!parseUsage(usage, Date.now()).length) throw new Error(this.failed);
      // The account may have been switched while agy was answering.
      const asked = this.account;
      await this.readAccount();
      if (this.account === asked) {
        this.usage = usage;
        this.failed = null;
      }
    }
    // Between the rare `agy usage` calls the last failure still stands.
    if (this.failed) throw new Error(this.failed);
  }

  async readAccount() {
    const r = await exec("python", [`${appHome()}/mods/ai-limits/account.py`])
      .catch(() => { throw new Error("Нужен python, чтобы узнать аккаунт"); });
    if (r.code) throw new Error("Не удалось прочитать аккаунт aisw");
    const account = JSON.parse(r.stdout);
    const problem = accountProblem(account);
    if (problem || account.live !== this.account) {
      this.usage = null;
      this.askedAt = 0;
      this.account = problem ? null : account.live;
    }
    if (problem) throw new Error(problem);
  }

  rows(now) {
    return parseUsage(this.usage, now);
  }
}
