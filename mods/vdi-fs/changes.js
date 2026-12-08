// Changes panel: a flat list of changed files, for the working tree or against a base branch (default origin/master).
import { div } from "gpui-kit";
import { shared, setShared } from "herdr";
import { v_flex, h_flex } from "gpui-base";
import { bg, msg, button, segmented, MARK_COLOR, REVIEW_KEY } from "./ui.js";

export class ChangesPanel {
  constructor(part) { this.part = part; this.state = new Map(); }

  st(tab) {
    if (!this.state.has(tab.root)) this.state.set(tab.root, { scope: "work", base: null, loading: false, error: null });
    return this.state.get(tab.root);
  }

  /** [{path (relative to the tab root), mark}] */
  list(tab) {
    const s = this.st(tab), prefix = `${tab.root}/`;
    if (s.scope === "work") {
      return Object.entries(tab.marks).filter(([k]) => k.startsWith(prefix)).map(([k, mark]) => ({ path: k.slice(prefix.length), mark })).sort((a, b) => a.path.localeCompare(b.path));
    }
    const repoPrefix = tab.repo ? `${tab.repo}/` : "";
    return (s.base?.files ?? []).map((f) => ({ path: `${repoPrefix}${f.path}`, mark: f.mark })).filter((f) => f.path.startsWith(prefix)).map((f) => ({ path: f.path.slice(prefix.length), mark: f.mark }));
  }

  refresh(tab, cx) {
    const s = this.st(tab);
    if (s.scope === "base") this.loadBase(tab, cx);
    else s.base = null;
  }

  loadBase(tab, cx) {
    const s = this.st(tab);
    if (!tab.repo || s.loading) return;
    s.loading = true; s.error = null; cx.notify();
    bg(cx, async () => {
      try { s.base = { ...(await this.part.client.changedFiles(tab.repo, `${this.part.cfg.baseRef}...HEAD`)), at: Date.now() }; }
      catch (e) { s.error = msg(e); }
      finally { s.loading = false; }
    });
  }

  pick(scope, tab, cx) {
    const s = this.st(tab);
    s.scope = scope; cx.notify();
    if (scope === "base" && !s.base) this.loadBase(tab, cx);
  }

  /** Check marks ("reviewed") are kept per tab, scope and branch, as paths only. */
  reviewKey(tab) { const s = this.st(tab); return `${tab.root}|${s.scope === "work" ? "work" : this.part.cfg.baseRef}|${tab.branch}`; }
  reviewed(tab) { return new Set((shared(REVIEW_KEY) ?? {})[this.reviewKey(tab)] ?? []); }

  setReviewed(tab, path, on) {
    const all = { ...(shared(REVIEW_KEY) ?? {}) }, key = this.reviewKey(tab), set = new Set(all[key] ?? []);
    if (on) set.add(path); else set.delete(path);
    all[key] = [...set]; setShared(REVIEW_KEY, all);
  }

  clearReviewed(tab) {
    const all = { ...(shared(REVIEW_KEY) ?? {}) };
    delete all[this.reviewKey(tab)]; setShared(REVIEW_KEY, all);
  }

  /** The list as Markdown for a PR description: paths and marks only. */
  summary(items, title) {
    return [`**${title}** (${items.length} files)`, "", ...items.map((f) => `- \`${f.mark ?? "M"}\` ${f.path}`)].join("\n");
  }

  render(tab, t) {
    const s = this.st(tab), items = this.list(tab), ref = this.part.cfg.baseRef, done = this.reviewed(tab), key = this.reviewKey(tab);
    const spec = s.scope === "work" ? { kind: "work" } : { kind: "base", ref };
    const count = items.filter((f) => done.has(f.path)).length;
    const head = h_flex().h(34).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
      .child(segmented("ch-scope", [{ key: "work", label: "Working tree", badge: Object.keys(tab.marks).length || null }, { key: "base", label: `PR · vs ${ref}`, badge: s.base ? s.base.files.length : null }], s.scope, (k, cx) => this.pick(k, tab, cx), t))
      .child(div().flex_1())
      .when(items.length > 0, (el) => el.child(div().flex_none().text_size(11).text_color(count === items.length ? t.ansi2 : t.dim).child(`${count}/${items.length} reviewed`)))
      .when(items.length > 0, (el) => el.child(button("ch-copy", "Copy list", t, (_e, cx) => { cx.write_to_clipboard(this.summary(items, s.scope === "work" ? "Working tree changes" : `Changes vs ${ref}`)); }, "Copy the changed files (A/M/D + path) as Markdown for a PR description")))
      .when(count > 0, (el) => el.child(button("ch-clear", "Clear ✓", t, (_e, cx) => { this.clearReviewed(tab); cx.notify(); }, "Remove all check marks of this list")));
    const rows = items.map((f, i) => {
      const seen = done.has(f.path);
      return h_flex().id(`ch-${f.path}`).h(30).flex_none().px(10).gap(8).items_center().rounded(7).cursor_pointer().hover((e) => e.bg(t.hover))
        .on_click((_e, cx) => { this.setReviewed(tab, f.path, true); this.part.openViewer({ tab, path: f.path, mark: f.mark, spec, siblings: items, index: i, reviewKey: key }); cx.notify(); })
        .child(div().id(`chk-${f.path}`).size(16).flex_none().flex().items_center().justify_center().rounded(4).border_1().border_color(seen ? t.ansi2 : t.border).text_size(11).text_color(t.ansi2).tooltip(seen ? "Reviewed (click to uncheck)" : "Click to mark as reviewed")
          .on_click((_e, cx) => { cx.stop_propagation(); this.setReviewed(tab, f.path, !seen); cx.notify(); }).child(seen ? "✓" : ""))
        .child(div().w(14).flex_none().text_size(11).text_color(MARK_COLOR(t, f.mark)).child(f.mark))
        .child(div().flex_none().max_w(260).truncate().text_color(seen ? t.dim : MARK_COLOR(t, f.mark)).child(f.path.split("/").pop()))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""));
    });
    const note = s.error ? s.error : s.loading ? "Collecting changed files…" : !tab.repo ? "This folder is not in a git repository" : !items.length ? (s.scope === "work" ? "No changes in the working tree" : `No committed changes against ${ref}`) : s.scope === "base" && s.base && !s.base.complete ? "List may be incomplete (very large change set)" : null;
    return v_flex().flex_1().min_h(0).child(head)
      .child(v_flex().id("ch-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(rows).when(Boolean(note), (el) => el.child(div().p(8).text_size(12).text_color(s.error ? t.ansi1 : t.dim).child(note))));
  }
}
