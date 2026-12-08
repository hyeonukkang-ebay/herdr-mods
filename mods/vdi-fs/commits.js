// Commits panel: recent commits of the tab's repository; a commit expands into its changed files.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { bg, msg, MARK_COLOR } from "./ui.js";

const COUNT = 50;

export class CommitsPanel {
  constructor(part) { this.part = part; this.state = new Map(); }

  st(tab) {
    if (!this.state.has(tab.root)) this.state.set(tab.root, { list: null, open: null, files: new Map(), loading: false, error: null });
    return this.state.get(tab.root);
  }

  refresh(tab, cx) { const s = this.st(tab); s.list = null; s.files = new Map(); s.open = null; if (this.part.view === "commits") this.load(tab, cx); }

  load(tab, cx) {
    const s = this.st(tab);
    if (!tab.repo || s.loading || s.list) return;
    s.loading = true; s.error = null; cx.notify();
    bg(cx, async () => {
      try { s.list = await this.part.client.gitLog(tab.repo, COUNT); }
      catch (e) { s.error = msg(e); }
      finally { s.loading = false; }
    });
  }

  toggle(tab, c, cx) {
    const s = this.st(tab);
    s.open = s.open === c.sha ? null : c.sha; cx.notify();
    if (s.open && !s.files.has(c.sha)) {
      s.files.set(c.sha, { loading: true, files: [], complete: true });
      bg(cx, async () => {
        try { s.files.set(c.sha, { loading: false, ...(await this.part.client.changedFiles(tab.repo, `${c.sha}^1..${c.sha}`)) }); }
        catch (e) { s.files.set(c.sha, { loading: false, files: [], complete: true, error: msg(e) }); }
      });
    }
  }

  render(tab, t, cx) {
    const s = this.st(tab);
    if (!s.list && !s.loading && !s.error) this.load(tab, cx);
    const out = [], repoPrefix = tab.repo ? `${tab.repo}/` : "", prefix = `${tab.root}/`;
    for (const c of s.list ?? []) {
      const open = s.open === c.sha;
      out.push(h_flex().id(`cm-${c.sha}`).h(30).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().hover((e) => e.bg(t.hover))
        .on_click((_e, cx) => this.toggle(tab, c, cx))
        .child(svg(`mods/vdi-fs/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(div().w(58).flex_none().text_size(11).text_color(t.accent).child(c.sha.slice(0, 7)))
        .child(div().flex_1().min_w(0).truncate().child(c.subject))
        .when(Boolean(c.refs), (el) => el.child(div().flex_none().max_w(170).truncate().text_size(10).text_color(t.ansi3).child(c.refs))));
      if (!open) continue;
      const f = s.files.get(c.sha);
      const files = (f?.files ?? []).map((x) => ({ path: `${repoPrefix}${x.path}`, mark: x.mark })).filter((x) => x.path.startsWith(prefix)).map((x) => ({ path: x.path.slice(prefix.length), mark: x.mark }));
      const spec = { kind: "commit", sha: c.sha };
      files.forEach((x, i) => out.push(h_flex().id(`cf-${c.sha}-${x.path}`).h(28).flex_none().pl(34).pr(8).gap(8).items_center().rounded(7).cursor_pointer().hover((e) => e.bg(t.hover))
        .on_click(() => this.part.openViewer({ tab, path: x.path, mark: x.mark, spec, siblings: files, index: i }))
        .child(div().w(14).flex_none().text_size(11).text_color(MARK_COLOR(t, x.mark)).child(x.mark))
        .child(div().flex_none().max_w(240).truncate().text_color(MARK_COLOR(t, x.mark)).child(x.path.split("/").pop()))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(x.path.includes("/") ? x.path.slice(0, x.path.lastIndexOf("/")) : ""))));
      const note = !f || f.loading ? "Loading files…" : f.error ? f.error : !files.length ? "No files under this folder" : !f.complete ? "File list may be incomplete" : null;
      if (note) out.push(div().pl(34).py(4).text_size(11).text_color(f?.error ? t.ansi1 : t.dim).child(note));
    }
    const note = s.error ? s.error : !tab.repo ? "This folder is not in a git repository" : s.loading && !s.list ? "Loading commits…" : null;
    return v_flex().id("cm-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(out).when(Boolean(note), (el) => el.child(div().p(8).text_size(12).text_color(s.error ? t.ansi1 : t.dim).child(note)));
  }
}
