// Files view filter: type part of a file name and get the matching files of the whole tab (all folders, not only the open ones).
// Roots listed in vdi-fs.json "indexRoots" are indexed once (search_files "*") and filtered locally on every key;
// other roots ask the server (search_files) 300 ms after the last key.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { globContains } from "./lib.js";
import { bg, msg, button } from "./ui.js";

const MAX = 200, MAX_INDEX = 5000, SKIP = new Set([".git", ".vs"]);

/** search_files under `scope`, plus its dot-folders: the server skips those when it walks from the parent. */
export const hiddenDirs = async (client, scope) =>
  (await client.listDirectory(scope).catch(() => [])).filter((e) => e.dir && e.name.startsWith(".") && !SKIP.has(e.name)).map((e) => e.name);

export async function searchWithHidden(client, scope, pattern, max) {
  const r = await client.searchFiles(scope, pattern, max), paths = [...r.paths];
  let capped = r.capped;
  for (const h of await hiddenDirs(client, scope)) {
    const x = await client.searchFiles(`${scope}/${h}`, pattern, max).catch(() => ({ paths: [], capped: false }));
    paths.push(...x.paths.map((p) => `${h}/${p}`)); capped = capped || x.capped;
  }
  return { paths, capped };
}

const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** Every word must appear in the path (case-insensitive); name hits first, then shorter paths. */
function rank(paths, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = paths.filter((p) => { const l = p.toLowerCase(); return words.every((w) => l.includes(w)); });
  const score = (p) => (words.every((w) => base(p).toLowerCase().includes(w)) ? 0 : 1);
  hit.sort((a, b) => score(a) - score(b) || a.length - b.length || a.localeCompare(b));
  return hit;
}

export class FilterPanel {
  constructor(part) { this.part = part; this.seq = 0; this.res = { paths: [], status: "idle" }; }

  init() {
    this.q = InputState.new({ placeholder: "Filter files by name…  (Enter opens the first)" });
    this.q.on("change", (_e, cx) => this.changed(cx));
    this.q.on("submit", (_e, cx) => { const p = this.res.paths[0]; if (p) this.open(p, cx); });
  }

  active() { return this.q.value().trim() !== ""; }

  clear(cx) { this.seq++; this.q.set_value(""); this.res = { paths: [], status: "idle" }; cx.notify(); }

  /** Forget the cached file list of a tab (refresh icon, tab switch). */
  drop(tab) { if (tab) tab.index = null; }

  changed(cx) {
    const tab = this.part.tab, q = this.q.value().trim(), token = ++this.seq;
    if (!tab || !q || !this.part.client) { this.res = { paths: [], status: "idle" }; cx.notify(); return; }
    const client = this.part.client;
    if ((this.part.cfg.indexRoots ?? []).includes(tab.root)) {
      if (tab.index) { this.res = { paths: rank(tab.index, q), status: "done" }; cx.notify(); return; }
      this.res = { paths: [], status: "running", what: "Indexing…" }; cx.notify();
      bg(cx, async () => {
        try {
          tab.index = (await searchWithHidden(client, tab.root, "*", MAX_INDEX)).paths;
          if (token === this.seq) this.res = { paths: rank(tab.index, this.q.value().trim()), status: "done" };
        } catch (e) { if (token === this.seq) this.res = { paths: [], status: "error", error: msg(e) }; }
      });
      return;
    }
    this.res = { paths: this.res.paths, status: "running", what: "Searching…" }; cx.notify();
    cx.timer.after(300, (cx) => {
      if (token !== this.seq) return;
      bg(cx, async () => {
        try {
          const r = await searchWithHidden(client, tab.root, globContains(q), 300);
          if (token === this.seq) this.res = { paths: rank(r.paths, q), status: "done", capped: r.capped };
        } catch (e) { if (token === this.seq) this.res = { paths: [], status: "error", error: msg(e) }; }
      });
    });
  }

  open(path, cx) {
    this.part.openFile(this.part.tab, path, dirOf(path));
    cx.notify();
  }

  /** The input row; shown above the tree and above the results. */
  bar(t) {
    return h_flex().flex_none().px(8).py(6).gap(4).items_center().border_b(1).border_color(t.border)
      .child(Input.new(this.q).flex_1().h(26).text_size(12).text_color(t.foreground))
      .when(this.active(), (el) => el.child(button("vf-fclear", "Clear", t, (_e, cx) => this.clear(cx), "Back to the folder tree")));
  }

  list(tab, t) {
    const r = this.res, shown = r.paths.slice(0, MAX);
    const status = r.status === "running" ? r.what : r.status === "error" ? r.error
      : r.status === "done" ? (shown.length ? `${r.paths.length} file${r.paths.length > 1 ? "s" : ""}${r.paths.length > MAX ? ` (first ${MAX})` : ""}${r.capped ? " · capped, refine the name" : ""}` : "No matching file") : null;
    return v_flex().flex_1().min_h(0)
      .when(Boolean(status), (el) => el.child(div().flex_none().h(24).px(10).flex().items_center().text_size(11).text_color(r.status === "error" ? t.ansi1 : t.dim).child(div().flex_1().min_w(0).truncate().child(status))))
      .child(v_flex().id("vf-flist").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(shown.map((p) =>
        h_flex().id(`ff-${p}`).h(28).flex_none().px(10).gap(8).items_center().rounded(7).cursor_pointer().hover((e) => e.bg(t.hover))
          .on_click((_e, cx) => this.open(p, cx))
          .child(svg("mods/vdi-fs/file.svg").size(14).flex_none().text_color(t.muted))
          .child(div().flex_none().max_w(260).truncate().child(base(p)))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dirOf(p))))));
  }
}
