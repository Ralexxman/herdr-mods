// Pull requests of the Current repository (the Git repo of the focused pane, as in Changes),
// through gh on the machine where that repo lives. Merge, delete the Head branch on GitHub, open in browser.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { spaces, panes, focused, exec, theme, window, layout, checking, shared, setShared } from "herdr";
import { FIELDS, checks, checkSummary, mergeBlock, mergeMethods, canDeleteBranch, refPath, ghError } from "./pr.js";

const ICON = "mods/pull-requests/";
const FILTERS = [["open", "Open"], ["merged", "Merged"], ["closed", "Closed"], ["all", "All"]];
const POLL = 60000;

// Same rule as the stock Changes panel.
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Shown when the panel stack shows our "pulls" block, or when this layout has no such stack.
function shown() {
  const root = layout(), body = find(root, "panel-body");
  if (!find(body, "pulls")) return true;
  return !find(root, "panel")?.hidden && body.active === "pulls";
}

// A missing branch is the goal of a delete (GitHub may auto-delete on merge).
const gone = (args, r) => args[0] === "api" && /Reference does not exist|Not Found/i.test(r.stderr);

export default class PullRequests extends View {
  init(_props, cx) {
    this.filter = "open"; this.prs = []; this.branches = new Set(); this.repo = null; this.root = null;
    this.error = null; this.note = null; this.open = null; this.confirm = null; this.busy = null;
    this.loading = false; this.key = null; this.nextAt = 0;
    if (checking()) return;
    cx.timer.every(1000, (cx) => this.tick(cx));
    this.tick(cx);
  }

  tick(cx) {
    if (window()?.active === false || !shown()) return;
    // The Issues tab asks to show one Linked pull request: All finds it whatever its PR state.
    const focus = shared("pulls.focus");
    if (focus) {
      setShared("pulls.focus", null);
      this.filter = "all"; this.prs = []; this.open = focus; this.confirm = null; this.nextAt = 0;
    }
    if (JSON.stringify(location()) !== this.key || Date.now() >= this.nextAt) this.refresh(cx);
  }

  refresh(cx) {
    if (this.loading || this.busy) return;
    const loc = location(), k = JSON.stringify(loc), filter = this.filter;
    if (k !== this.key) {
      this.key = k; this.prs = []; this.root = null; this.repo = null; this.branches = new Set();
      this.open = null; this.confirm = null; this.error = null; this.note = null;
    }
    this.nextAt = Date.now() + POLL;
    if (!loc.cwd) { this.error = "No folder"; cx.notify(); return; }
    this.loading = true; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: loc.cwd, on: loc.on });
        if (this.key !== k) return;
        if (top.code !== 0) { this.root = null; this.prs = []; this.error = "Not a git repository"; return; }
        const root = top.stdout.trim(), gh = (args) => exec("gh", args, { cwd: root, on: loc.on });
        const [list, repo, branches] = await Promise.all([
          gh(["pr", "list", "--state", filter, "--limit", "100", "--json", FIELDS]),
          this.repo && this.root === root ? null : gh(["repo", "view", "--json", "squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed"]),
          filter === "open" ? null : gh(["api", "--paginate", "repos/{owner}/{repo}/branches", "-q", ".[].name"]),
        ]);
        if (this.key !== k || this.filter !== filter) return;
        if (list.code !== 0) { this.prs = []; this.error = ghError(list); return; }
        this.root = root; this.prs = JSON.parse(list.stdout); this.error = null;
        if (repo?.code === 0) this.repo = JSON.parse(repo.stdout);
        if (branches?.code === 0) this.branches = new Set(branches.stdout.split("\n").filter(Boolean));
      } catch (e) {
        if (this.key === k) this.error = `Could not run gh here: ${e?.message ?? e}`;
      } finally {
        this.loading = false; cx.notify();
      }
    });
  }

  // Runs gh steps in order on the repo's machine; stops at the first failure and shows it.
  act(label, steps, cx) {
    if (this.busy || !this.root) return;
    this.busy = label; this.note = null; cx.notify();
    const on = JSON.parse(this.key).on, root = this.root;
    cx.spawn(async (cx) => {
      try {
        for (const args of steps) {
          const r = await exec("gh", args, { cwd: root, on, timeout: 120000 });
          if (r.code !== 0 && !gone(args, r)) { this.note = ghError(r); break; }
        }
      } catch (e) {
        this.note = `Could not run gh here: ${e?.message ?? e}`;
      } finally {
        this.busy = null; this.confirm = null; this.nextAt = 0; cx.notify();
      }
    });
  }

  merge(pr, cx) {
    const { method, deleteBranch } = this.confirm;
    const steps = [["pr", "merge", String(pr.number), `--${method}`]];
    // Only the Head branch on GitHub: never the local branch or the working copy.
    if (deleteBranch && !pr.isCrossRepository) steps.push(["api", "-X", "DELETE", refPath(pr.headRefName)]);
    this.act("Merging…", steps, cx);
  }

  render(cx) {
    const t = theme();
    const resultColor = { pass: t.ansi2, fail: t.ansi1, pending: t.ansi3 };
    const resultGlyph = { pass: "✓", fail: "✕", pending: "●" };
    const chip = (id, label, on, onClick) => div().id(id).h(22).px(8).flex().items_center().rounded(6).text_size(11.5).cursor_pointer()
      .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover)).on_click(onClick).child(label);
    const button = (id, label, onClick, { primary = false, disabled = false, icon = null } = {}) =>
      h_flex().id(id).h(26).px(10).gap(5).items_center().rounded(6).text_size(12)
        .bg(primary && !disabled ? t.solid : t.raised).text_color(disabled ? t.dim : primary ? t.solid_foreground : t.foreground)
        .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
        .when(Boolean(icon), (e) => e.child(svg(ICON + icon).size(13))).child(label);

    const details = (pr) => {
      const list = checks(pr), block = mergeBlock(pr), c = this.confirm?.number === pr.number ? this.confirm : null;
      const deletable = pr.state !== "OPEN" && canDeleteBranch(pr, this.branches);
      const box = v_flex().gap(8).px(10).pb(10).pt(2);
      if (list.length) box.child(v_flex().gap(2).children(list.map((ch, i) => h_flex().gap(6).text_size(11.5)
        .child(div().w(12).text_color(resultColor[ch.result]).child(resultGlyph[ch.result]))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(ch.name)).id(`pr-${pr.number}-check-${i}`))));
      if (c?.kind === "merge") {
        const methods = mergeMethods(this.repo);
        return box.child(v_flex().gap(8).p(8).rounded(8).border_1().border_color(t.border).bg(t.surface)
          .child(div().text_size(12).child(`Merge #${pr.number} into ${pr.baseRefName}?`))
          .child(h_flex().gap(4).children(methods.map((m) => chip(`pr-method-${m}`, m, c.method === m, (_e, cx) => { c.method = m; cx.notify(); }))))
          .when(!pr.isCrossRepository, (e) => e.child(h_flex().id("pr-delete-toggle").gap(6).items_center().text_size(12).cursor_pointer()
            .on_click((_e, cx) => { c.deleteBranch = !c.deleteBranch; cx.notify(); })
            .child(div().w(14).h(14).rounded(3).border_1().border_color(t.input).flex().items_center().justify_center().text_size(10)
              .when(c.deleteBranch, (e) => e.bg(t.solid).text_color(t.solid_foreground).child("✓")))
            .child(div().text_color(t.muted).child(`Delete branch ${pr.headRefName} on GitHub`))))
          .child(h_flex().gap(6).justify_end()
            .child(button("pr-cancel", "Cancel", (cx) => { this.confirm = null; cx.notify(); }))
            .child(button("pr-merge-go", this.busy ?? "Merge", (cx) => this.merge(pr, cx), { primary: true, disabled: Boolean(this.busy) || !methods.length }))));
      }
      if (c?.kind === "delete") {
        return box.child(v_flex().gap(8).p(8).rounded(8).border_1().border_color(t.border).bg(t.surface)
          .child(div().text_size(12).child(`Delete branch ${pr.headRefName} on GitHub?`))
          .when(pr.state === "CLOSED", (e) => e.child(div().text_size(11.5).text_color(t.ansi1).child("This pull request was not merged: its commits may exist only on this branch.")))
          .child(h_flex().gap(6).justify_end()
            .child(button("pr-cancel", "Cancel", (cx) => { this.confirm = null; cx.notify(); }))
            .child(button("pr-delete-go", this.busy ?? "Delete branch", (cx) => this.act("Deleting…", [["api", "-X", "DELETE", refPath(pr.headRefName)]], cx), { primary: true, disabled: Boolean(this.busy) }))));
      }
      return box.child(h_flex().gap(6).flex_wrap().items_center()
        .when(pr.state === "OPEN", (e) => e.child(button("pr-merge", "Merge…", (cx) => {
          const methods = mergeMethods(this.repo);
          this.confirm = { kind: "merge", number: pr.number, method: methods[0], deleteBranch: !pr.isCrossRepository };
          cx.notify();
        }, { primary: true, disabled: Boolean(block) || Boolean(this.busy) })))
        .when(deletable, (e) => e.child(button("pr-delete", "Delete branch…", (cx) => { this.confirm = { kind: "delete", number: pr.number }; cx.notify(); }, { disabled: Boolean(this.busy) })))
        .child(button("pr-web", "Open", (cx) => cx.open_url(pr.url), { icon: "external-link.svg" }))
        .when(pr.state === "OPEN" && Boolean(block), (e) => e.child(div().text_size(11.5).text_color(t.dim).child(block))));
    };

    const row = (pr) => {
      const summary = checkSummary(checks(pr)), isOpen = this.open === pr.number;
      const review = { APPROVED: ["Approved", t.ansi2], CHANGES_REQUESTED: ["Changes requested", t.ansi1], REVIEW_REQUIRED: ["Review required", t.dim] }[pr.reviewDecision];
      const state = { MERGED: ["Merged", t.ansi5], CLOSED: ["Closed", t.ansi1] }[pr.state];
      return v_flex().rounded(7).when(isOpen, (e) => e.bg(t.selected))
        .child(v_flex().id(`pr-${pr.number}`).px(8).py(6).gap(2).rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.open = isOpen ? null : pr.number; this.confirm = null; this.note = null; cx.notify(); })
          .child(h_flex().gap(6).items_center()
            .child(div().w(12).flex_none().text_size(11).text_color(summary ? resultColor[summary] : t.dim).child(summary ? resultGlyph[summary] : "·"))
            .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`#${pr.number}`))
            .child(div().flex_1().min_w(0).truncate().child(pr.title))
            .when(pr.isDraft, (e) => e.child(div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child("Draft")))
            .when(Boolean(state), (e) => e.child(div().flex_none().text_size(10.5).text_color(state[1]).child(state[0]))))
          .child(h_flex().pl(18).gap(6).text_size(11).text_color(t.dim).min_w(0)
            .child(div().flex_none().child(pr.author?.login ?? ""))
            .child(div().flex_1().min_w(0).truncate().child(`${pr.headRefName} → ${pr.baseRefName}`))
            .when(pr.state === "OPEN" && pr.mergeable === "CONFLICTING", (e) => e.child(div().flex_none().text_color(t.ansi1).child("Conflicts")))
            .when(pr.state === "OPEN" && Boolean(review), (e) => e.child(div().flex_none().text_color(review[1]).child(review[0])))))
        .when(isOpen, (e) => e.child(details(pr)));
    };

    const empty = this.error ?? (this.loading ? "Loading pull requests…" : `No ${this.filter === "all" ? "" : this.filter + " "}pull requests`);
    return v_flex().id("pull-requests").size_full().min_h(0).text_color(t.foreground).text_size(13)
      .rounded(10).bg(t.background).border_1().border_color(t.border)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Pull requests"))
        .when(this.prs.length > 0, (e) => e.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(String(this.prs.length))))
        .child(div().flex_1())
        .child(div().id("pr-refresh").size(24).flex().items_center().justify_center().rounded(6).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { this.nextAt = 0; this.refresh(cx); })
          .child(svg(ICON + "refresh.svg").size(14).when(this.loading, (e) => e.spin(900)))))
      .child(h_flex().flex_none().px(10).py(6).gap(4).border_b(1).border_color(t.border)
        .children(FILTERS.map(([id, label]) => chip(`pr-filter-${id}`, label, this.filter === id, (_e, cx) => {
          if (this.filter === id) return;
          this.filter = id; this.prs = []; this.open = null; this.confirm = null; this.nextAt = 0; this.refresh(cx);
        }))))
      .when(Boolean(this.note), (e) => e.child(div().px(12).py(6).text_size(11.5).text_color(t.ansi1).child(this.note)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("pr-list").absolute().inset_0().overflow_y_scroll().p(6).gap(2)
          .children(this.prs.map(row))
          .when(!this.prs.length, (e) => e.child(div().p(8).text_color(this.error ? t.ansi1 : t.dim).child(empty))))
        .child(Scrollbar.vertical("pr-list").absolute().inset_0()));
  }
}
