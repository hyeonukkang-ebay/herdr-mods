// Search panel: file names (case-insensitive, search_files) or file contents (workspace_grep, in the background with
// progress and cancel). Scope = the folder last clicked in the tree. Results open the viewer (content hits at the line).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { globContains, escapeRegex, segments, hex } from "./lib.js";
import { bg, msg, segmented, button } from "./ui.js";
import { searchWithHidden, hiddenDirs } from "./filter.js";

const MAX_HITS = 500;

export class SearchPanel {
  constructor(part) { this.part = part; this.kind = "name"; this.regex = false; this.caseSensitive = false; this.run = { status: "idle", name: [], hits: [] }; this.seq = 0; }

  init() {
    this.q = InputState.new({ placeholder: "Search…  (Enter)" });
    this.filter = InputState.new({ placeholder: "Files, e.g. *.cs" });
    this.q.on("submit", (_e, cx) => this.start(cx));
    this.filter.on("submit", (_e, cx) => this.start(cx));
  }

  scope(tab) { return tab.cur ? `${tab.root}/${tab.cur}` : tab.root; }

  stop() {
    this.seq++;
    if (this.run.id && this.run.status === "running") this.part.client.grepCancel(this.run.id);
    if (this.run.status === "running") this.run = { ...this.run, status: "cancelled" };
  }

  start(cx) {
    const tab = this.part.tab, q = this.q.value().trim();
    if (!tab || !q) return;
    this.stop();
    const token = this.seq, scope = this.scope(tab), cur = tab.cur ? `${tab.cur}/` : "";
    this.run = { status: "running", name: [], hits: [], q, kind: this.kind, scope, progress: null, more: null, regex: this.regex };
    cx.notify();
    bg(cx, async (cx) => {
      const run = this.run, client = this.part.client;
      try {
        if (this.kind === "name") {
          const r = await searchWithHidden(client, scope, globContains(q), 300);
          if (token !== this.seq) return;
          run.name = r.paths.map((p) => `${cur}${p}`); run.capped = r.capped; run.status = "done";
          return;
        }
        const pattern = `${this.caseSensitive ? "" : "(?i)"}${this.regex ? q : escapeRegex(q)}`;
        const fp = this.filter.value().trim();
        const start = await client.grepStart({ path: scope, pattern, max_results: 200, exclude: this.part.cfg.grepExclude, ...(fp ? { file_pattern: fp } : {}) });
        run.id = start.operation_id;
        while (token === this.seq) {
          await cx.sleep(700);
          const st = await client.grepStatus(run.id);
          if (token !== this.seq) return;
          run.progress = st.progress;
          if (st.status === "running") { cx.notify(); continue; }
          run.status = st.status === "completed" ? "done" : st.status;
          run.hits = (st.results ?? []).map((r) => ({ path: `${cur}${r.path}`, line: r.line, text: r.match }));
          run.more = st.next_cursor ?? null;
          if (run.status === "done") for (const h of await hiddenDirs(client, scope)) {   // the server skips dot-folders when walking from the parent
            if (token !== this.seq) return;
            run.hits.push(...(await this.grepOne(client, `${scope}/${h}`, `${cur}${h}/`, { pattern, fp }, token)));
          }
          return;
        }
      } catch (e) { if (token === this.seq) { run.status = "error"; run.error = msg(e); } }
    });
  }

  /** One extra grep (a dot-folder): hits with their paths prefixed. */
  async grepOne(client, path, prefix, { pattern, fp }, token) {
    const start = await client.grepStart({ path, pattern, max_results: 200, exclude: this.part.cfg.grepExclude, ...(fp ? { file_pattern: fp } : {}) });
    while (token === this.seq) {
      await new Promise((r) => setTimeout(r, 700));
      const st = await client.grepStatus(start.operation_id);
      if (st.status !== "running") return (st.results ?? []).map((r) => ({ path: `${prefix}${r.path}`, line: r.line, text: r.match }));
    }
    return [];
  }

  more(cx) {
    const run = this.run, tab = this.part.tab, cur = tab.cur ? `${tab.cur}/` : "";
    if (!run.more || run.hits.length >= MAX_HITS) return;
    const cursor = run.more; run.more = null;
    bg(cx, async () => {
      const st = await this.part.client.grepStatus(run.id, cursor);
      run.hits.push(...(st.results ?? []).map((r) => ({ path: `${cur}${r.path}`, line: r.line, text: r.match })));
      run.more = st.next_cursor ?? null;
    });
  }

  open(path, line, cx) {
    const tab = this.part.tab, mark = tab.marks[`${tab.root}/${path}`];
    this.part.openViewer({ tab, path, mark, spec: mark ? { kind: "work" } : null, mode: "file", line: line ?? null });
    cx.notify();
  }

  toggleButton(id, label, on, onClick, tip, t) {
    return button(id, label, t, onClick, tip).when(on, (b) => b.bg(t.selected).text_color(t.foreground));
  }

  render(tab, t) {
    const r = this.run, content = this.kind === "content";
    const controls = v_flex().flex_none().px(8).py(6).gap(6).border_b(1).border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(segmented("se-kind", [{ key: "name", label: "File name" }, { key: "content", label: "Content" }], this.kind, (k, cx) => { this.kind = k; cx.notify(); }, t))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).text_right().tooltip("Click a folder in the Files view to change the scope").child(`in ${this.scope(tab)}`)))
      .child(h_flex().gap(4).items_center()
        .child(Input.new(this.q).flex_1().h(26).text_size(12).text_color(t.foreground))
        .when(content, (el) => el.child(this.toggleButton("se-case", "Aa", this.caseSensitive, (_e, cx) => { this.caseSensitive = !this.caseSensitive; cx.notify(); }, "Match case", t))
          .child(this.toggleButton("se-re", ".*", this.regex, (_e, cx) => { this.regex = !this.regex; cx.notify(); }, "Regular expression", t)))
        .child(r.status === "running" ? button("se-stop", "Stop", t, (_e, cx) => { this.stop(); cx.notify(); }, "Cancel the search") : button("se-go", "Search", t, (_e, cx) => this.start(cx))))
      .when(content, (el) => el.child(Input.new(this.filter).h(26).text_size(12).text_color(t.foreground)));
    const hl = (text, color) => h_flex().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_size(12)
      .children(segments(text.trim().slice(0, 240), r.regex || r.kind !== "content" ? "" : r.q).map((s) => div().flex_none().text_color(s.hit ? t.background : color).when(s.hit, (e) => e.bg(t.ansi3).rounded(2)).child(s.text || " ")));
    let body = [];
    if (r.status === "idle") body = [div().p(10).text_size(12).text_color(t.dim).child("Type a name or text, then press Enter.")];
    else if (r.kind === "name") {
      body = r.name.map((p) => h_flex().id(`sn-${p}`).h(28).flex_none().px(10).gap(8).items_center().rounded(7).cursor_pointer().hover((e) => e.bg(t.hover))
        .on_click((_e, cx) => this.open(p, null, cx))
        .child(svg("mods/vdi-fs/file.svg").size(14).flex_none().text_color(t.muted))
        .child(div().flex_none().max_w(260).truncate().child(p.split("/").pop()))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "")));
    } else {
      let last = null;
      r.hits.slice(0, MAX_HITS).forEach((h, i) => {
        if (h.path !== last) { last = h.path; body.push(div().id(`sh-${i}-f`).flex_none().h(26).px(10).flex().items_center().truncate().text_size(11).text_color(t.accent).bg(hex(t.accent, "14")).child(h.path)); }
        body.push(h_flex().id(`sh-${i}`).h(24).flex_none().pl(18).pr(8).gap(8).items_center().rounded(5).cursor_pointer().hover((e) => e.bg(t.hover))
          .on_click((_e, cx) => this.open(h.path, h.line, cx))
          .child(div().w(46).flex_none().text_right().text_size(11).text_color(t.dim).child(String(h.line)))
          .child(hl(h.text, t.foreground)));
      });
    }
    const p = r.progress;
    const files = r.kind === "content" ? new Set(r.hits.map((h) => h.path)).size : 0;
    const status = r.status === "running" ? (r.kind === "name" ? "Searching…" : `Searching… ${p ? `${p.percent}% · ${p.scanned}/${p.total_files} files · ${p.matches} matches` : ""}`)
      : r.status === "error" ? r.error : r.status === "cancelled" ? "Cancelled"
      : r.status === "done" ? (r.kind === "name" ? `${r.name.length} files${r.capped ? " (capped, refine the name)" : ""}` : `${r.hits.length} matches in ${files} files${r.more ? " · more available" : ""}`) : null;
    return v_flex().flex_1().min_h(0).child(controls)
      .when(Boolean(status), (el) => el.child(div().flex_none().h(24).px(10).flex().items_center().gap(8).text_size(11).text_color(r.status === "error" ? t.ansi1 : t.dim).child(div().flex_1().min_w(0).truncate().child(status))
        .when(Boolean(r.more) && r.hits.length < MAX_HITS, (e) => e.child(button("se-more", "More", t, (_e, cx) => this.more(cx))))))
      .child(v_flex().id("se-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(body));
  }
}
