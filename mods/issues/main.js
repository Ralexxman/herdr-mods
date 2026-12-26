// Issues of the Current repository (the Git repo of the focused pane, as in Changes),
// through gh on the machine where that repo lives. Close with a reason, reopen, open in browser,
// and jump to a Linked pull request in the PRs tab.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { spaces, panes, focused, exec, theme, window, layout, checking, run, setShared } from "herdr";
import { listArgs, excerpt, sameRepo, ghError } from "./issues.js";

const ICON = "mods/issues/";
const FILTERS = [["open", "Open"], ["closed", "Closed"], ["all", "All"]];
const REASONS = [["completed", "Completed"], ["not planned", "Not planned"]];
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

// Shown when the panel stack shows our "issues" block, or when this layout has no such stack.
function shown() {
  const root = layout(), body = find(root, "panel-body");
  if (!find(body, "issues")) return true;
  return !find(root, "panel")?.hidden && body.active === "issues";
}

export default class Issues extends View {
  init(_props, cx) {
    this.filter = "open"; this.mine = false; this.issues = []; this.root = null;
    this.error = null; this.note = null; this.open = null; this.confirm = null; this.busy = null;
    this.loading = false; this.key = null; this.nextAt = 0;
    if (checking()) return;
    cx.timer.every(1000, (cx) => this.tick(cx));
    this.tick(cx);
  }

  tick(cx) {
    if (window()?.active === false || !shown()) return;
    if (JSON.stringify(location()) !== this.key || Date.now() >= this.nextAt) this.refresh(cx);
  }

  refresh(cx) {
    if (this.loading || this.busy) return;
    const loc = location(), k = JSON.stringify(loc), filter = this.filter, mine = this.mine;
    if (k !== this.key) {
      this.key = k; this.issues = []; this.root = null;
      this.open = null; this.confirm = null; this.error = null; this.note = null;
    }
    this.nextAt = Date.now() + POLL;
    if (!loc.cwd) { this.error = "No folder"; cx.notify(); return; }
    this.loading = true; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: loc.cwd, on: loc.on });
        if (this.key !== k) return;
        if (top.code !== 0) { this.root = null; this.issues = []; this.error = "Not a git repository"; return; }
        const root = top.stdout.trim();
        const list = await exec("gh", listArgs(filter, mine), { cwd: root, on: loc.on });
        if (this.key !== k || this.filter !== filter || this.mine !== mine) return;
        if (list.code !== 0) { this.issues = []; this.error = ghError(list); return; }
        this.root = root; this.issues = JSON.parse(list.stdout); this.error = null;
      } catch (e) {
        if (this.key === k) this.error = `Could not run gh here: ${e?.message ?? e}`;
      } finally {
        this.loading = false; cx.notify();
      }
    });
  }

  // Runs one gh command on the repo's machine and shows a failure.
  act(label, args, cx) {
    if (this.busy || !this.root) return;
    this.busy = label; this.note = null; cx.notify();
    const on = JSON.parse(this.key).on, root = this.root;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("gh", args, { cwd: root, on, timeout: 120000 });
        if (r.code !== 0) this.note = ghError(r);
      } catch (e) {
        this.note = `Could not run gh here: ${e?.message ?? e}`;
      } finally {
        this.busy = null; this.confirm = null; this.nextAt = 0; cx.notify();
      }
    });
  }

  // The PRs tab picks "pulls.focus" up, switches to All and expands that Pull request.
  showPull(ref) {
    setShared("pulls.focus", ref.number);
    run("layout.select", { stack: "panel-body", child: "pulls" });
    run("layout.show", { id: "panel" });
  }

  setFilter(filter, mine, cx) {
    if (this.filter === filter && this.mine === mine) return;
    this.filter = filter; this.mine = mine; this.issues = []; this.open = null; this.confirm = null; this.nextAt = 0;
    this.refresh(cx);
  }

  render(cx) {
    const t = theme();
    const chip = (id, label, on, onClick) => div().id(id).h(22).px(8).flex().items_center().rounded(6).text_size(11.5).cursor_pointer()
      .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover)).on_click(onClick).child(label);
    const button = (id, label, onClick, { primary = false, disabled = false, icon = null } = {}) =>
      h_flex().id(id).h(26).px(10).gap(5).items_center().rounded(6).text_size(12)
        .bg(primary && !disabled ? t.solid : t.raised).text_color(disabled ? t.dim : primary ? t.solid_foreground : t.foreground)
        .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
        .when(Boolean(icon), (e) => e.child(svg(ICON + icon).size(13))).child(label);

    const details = (issue) => {
      const c = this.confirm?.number === issue.number ? this.confirm : null, text = excerpt(issue.body);
      const box = v_flex().gap(8).px(10).pb(10).pt(2);
      if (text) box.child(div().text_size(11.5).text_color(t.muted).child(text));
      const links = issue.closedByPullRequestsReferences ?? [];
      if (links.length) box.child(v_flex().gap(2).children(links.map((ref) => {
        const here = sameRepo(issue, ref);
        return h_flex().id(`issue-${issue.number}-pr-${ref.number}`).gap(6).px(4).py(2).rounded(5).text_size(11.5).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => here ? this.showPull(ref) : cx.open_url(ref.url))
          .child(svg("mods/pull-requests/pull-request.svg").size(12).text_color(t.dim))
          .child(div().text_color(t.muted).child(here ? `#${ref.number}` : `${ref.repository?.owner?.login ?? ""}/${ref.repository?.name ?? ""}#${ref.number}`))
          .when(!here, (e) => e.child(svg(ICON + "external-link.svg").size(11).text_color(t.dim)));
      })));
      if (c) {
        return box.child(v_flex().gap(8).p(8).rounded(8).border_1().border_color(t.border).bg(t.surface)
          .child(div().text_size(12).child(`Close #${issue.number}?`))
          .child(h_flex().gap(4).children(REASONS.map(([id, label]) => chip(`issue-reason-${id.replace(" ", "-")}`, label, c.reason === id, (_e, cx) => { c.reason = id; cx.notify(); }))))
          .child(h_flex().gap(6).justify_end()
            .child(button("issue-cancel", "Cancel", (cx) => { this.confirm = null; cx.notify(); }))
            .child(button("issue-close-go", this.busy ?? "Close issue", (cx) => this.act("Closing…", ["issue", "close", String(issue.number), "--reason", c.reason], cx), { primary: true, disabled: Boolean(this.busy) }))));
      }
      return box.child(h_flex().gap(6).flex_wrap().items_center()
        .when(issue.state === "OPEN", (e) => e.child(button("issue-close", "Close…", (cx) => { this.confirm = { number: issue.number, reason: "completed" }; cx.notify(); }, { disabled: Boolean(this.busy) })))
        .when(issue.state === "CLOSED", (e) => e.child(button("issue-reopen", this.busy ?? "Reopen", (cx) => this.act("Reopening…", ["issue", "reopen", String(issue.number)], cx), { disabled: Boolean(this.busy) })))
        .child(button("issue-web", "Open", (cx) => cx.open_url(issue.url), { icon: "external-link.svg" })));
    };

    const row = (issue) => {
      const isOpen = this.open === issue.number;
      const closed = issue.state === "CLOSED" ? (issue.stateReason === "NOT_PLANNED" ? ["Not planned", t.dim] : ["Closed", t.ansi5]) : null;
      const who = (issue.assignees ?? []).map((a) => a.login).join(", ");
      return v_flex().rounded(7).when(isOpen, (e) => e.bg(t.selected))
        .child(v_flex().id(`issue-${issue.number}`).px(8).py(6).gap(2).rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.open = isOpen ? null : issue.number; this.confirm = null; this.note = null; cx.notify(); })
          .child(h_flex().gap(6).items_center()
            .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`#${issue.number}`))
            .child(div().flex_1().min_w(0).truncate().child(issue.title))
            .when(Boolean(closed), (e) => e.child(div().flex_none().text_size(10.5).text_color(closed[1]).child(closed[0]))))
          .child(h_flex().gap(6).text_size(11).text_color(t.dim).min_w(0).flex_wrap()
            .child(div().flex_none().child(who || "Unassigned"))
            .children((issue.labels ?? []).map((l, i) => h_flex().id(`issue-${issue.number}-label-${i}`).flex_none().gap(4).items_center()
              .child(div().size(7).rounded(4).bg(`#${l.color}`)).child(l.name)))))
        .when(isOpen, (e) => e.child(details(issue)));
    };

    const empty = this.error ?? (this.loading ? "Loading issues…" : `No ${this.filter === "all" ? "" : this.filter + " "}issues${this.mine ? " assigned to you" : ""}`);
    return v_flex().id("issues").size_full().min_h(0).text_color(t.foreground).text_size(13)
      .rounded(10).bg(t.background).border_1().border_color(t.border)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Issues"))
        .when(this.issues.length > 0, (e) => e.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(String(this.issues.length))))
        .child(div().flex_1())
        .child(div().id("issue-refresh").size(24).flex().items_center().justify_center().rounded(6).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { this.nextAt = 0; this.refresh(cx); })
          .child(svg(ICON + "refresh.svg").size(14).when(this.loading, (e) => e.spin(900)))))
      .child(h_flex().flex_none().px(10).py(6).gap(4).border_b(1).border_color(t.border)
        .children(FILTERS.map(([id, label]) => chip(`issue-filter-${id}`, label, this.filter === id, (_e, cx) => this.setFilter(id, this.mine, cx))))
        .child(div().flex_1())
        .child(chip("issue-mine", "Mine", this.mine, (_e, cx) => this.setFilter(this.filter, !this.mine, cx))))
      .when(Boolean(this.note), (e) => e.child(div().px(12).py(6).text_size(11.5).text_color(t.ansi1).child(this.note)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("issue-list").absolute().inset_0().overflow_y_scroll().p(6).gap(2)
          .children(this.issues.map(row))
          .when(!this.issues.length, (e) => e.child(div().p(8).text_color(this.error ? t.ansi1 : t.dim).child(empty))))
        .child(Scrollbar.vertical("issue-list").absolute().inset_0()));
  }
}
