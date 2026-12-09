// The popup for one file. Diff (split or unified, word-level highlight, hunk jump, ◀ ▶ between the files of a list)
// or the whole file. Search highlights every match; click a line number to pick a line, then copy path:line or an
// "ask the agent" prompt. Diffs are computed here from git_show/read_file because the server cuts git_diff at 8 KB.
import { div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, readTextFile, appHome, theme, settings, checking, shared, setShared, props, closeOverlay } from "herdr";
import { createClient } from "./client.js";
import { loadConfig, configProblem } from "./config.js";
import { parseUnified, flatRows, unifiedRows, diffLines, wordRange, gapList, expandRows, isTruncated, segments, matchLines, matchRows, hex, DEFAULT_PROMPTS, renderPrompt, touchRecent, togglePin, winPath } from "./lib.js";
import { bg, clock, msg, button, iconButton, segmented, MARK_COLOR, REVIEW_KEY, marksOf, updateMarks } from "./ui.js";
import { cacheKey, cacheGet, cachePut, cacheDrop } from "./cache.js";

const MAX_TEXT = 400000, MAX_LINES = 20000, MAX_DIFF_LINES = 60000, MAX_WORD = 1500, LAYOUT_KEY = "vdi-fs.layout";
const LANG = { ts: "js", tsx: "js", mjs: "js", cs: "csharp", aspx: "html", ascx: "html", master: "html", cshtml: "html", config: "xml", csproj: "xml", sln: "txt", toml: "yaml" };
const rowHeight = (font) => Math.round(font.font_size * 1.45);
const tint = (color, alpha) => hex(color, alpha) ?? color;
const kindOf = (mode) => (mode === "file" ? "file" : "diff");
const splitLines = (t) => (t === "" ? [] : t.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));
const FOLD_STEP = 20;
const MAX_DRAG_ROWS = 3000;   // a longer unified diff keeps the virtual list (fast, but no drag-select)
const OUTLINE_EXT = new Set(["cs", "js", "mjs", "ts", "tsx", "jsx", "py", "rs"]);   // what the server's get_code_outline understands
/** Width of a line in character cells (CJK counts double). */
const vlen = (s) => { let n = 0; for (const ch of s) n += ch.codePointAt(0) > 0x2e80 ? 2 : 1; return n; };
const countLines = (s) => (s.match(/\n/g) ?? []).length;

/** Marks the part of paired del/add lines that really changed (w = [start, end]). Whole-line differences stay unmarked. */
function pairWords(pairs) {
  for (const [a, b] of pairs) {
    if (!a || !b || a.text.length > MAX_WORD || b.text.length > MAX_WORD) continue;
    const [p, ea, eb] = wordRange(a.text, b.text);
    if (p === 0 && ea === a.text.length && eb === b.text.length) continue;
    a.w = [p, ea]; b.w = [p, eb];
  }
}

/** Lines as one Markdown code block, plus tint ranges (neighbours of one kind merge; "ctx" stays untinted) and search hits.
 *  texts[i] is the raw code of line i (undefined for headers and folds); pre = characters before it (a diff sign). */
function codeBlock(lines, kinds, texts, pre, query) {
  const body = lines.join("\n"), fence = "`".repeat(Math.max(2, ...(body.match(/`+/g) ?? []).map((m) => m.length)) + 1);
  const ranges = [], hits = [], starts = [], ends = []; let at = fence.length + 1;   // the first line starts after "```\n"
  lines.forEach((line, i) => {
    const end = at + line.length, last = ranges.at(-1);
    starts.push(at); ends.push(end);
    if (kinds[i] !== "ctx") { if (last && last[2] === kinds[i] && last[1] === at - 1) last[1] = end; else ranges.push([at, end, kinds[i]]); }
    if (query && texts[i]) { let q = at + pre; for (const sg of segments(texts[i], query)) { if (sg.hit) hits.push([q, q + sg.text.length]); q += sg.text.length; } }
    at = end + 1;
  });
  return { md: `${fence}\n${body}\n${fence}`, ranges, hits, starts, ends };
}
/** Index of the line that holds character offset `off` of a code block (starts is sorted). */
const rowAt = (starts, off) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= off) lo = m; else hi = m - 1; } return lo; };
const foldText = (g) => `⋯ ${g.rest ?? "…"} unchanged lines`;

export class ViewerPart {
  init(cx) {
    const v = this.view = props().view;
    this.spec = v.spec ?? { kind: "work" };
    this.siblings = v.siblings ?? null; this.index = v.index ?? 0;
    this.path = v.path; this.mark = v.mark;
    this.prompts = { ...DEFAULT_PROMPTS, ...(v.prompts ?? {}) }; this.winRoot = v.winRoot ?? "";
    this.layout = shared(LAYOUT_KEY) === "unified" ? "unified" : "split";
    this.mode = v.mode ?? (this.hasDiff() ? this.layout : "file");
    this.forceLines = false; this.selectText = false; this.selLines = 0; this.pick = null; this.flash = null; this.hunkAt = -1;
    this.query = ""; this.matches = []; this.matchAt = 0; this.loading = true;
    this.reset();
    if (v.line) { this.pick = { from: v.line, to: v.line }; this.forceLines = true; this.mode = "file"; }
    if (!checking()) { this.loading = !this.fromCache(kindOf(this.mode)); this.markSeen(); this.remember(); }   // a file opened before shows at once
    this.handle = cx.focus_handle();
    this.xoff = { l: 0, r: 0 }; this.paneW = 600;
    this.scrollRows = VirtualListScrollHandle.new(); this.scrollU = VirtualListScrollHandle.new(); this.scrollLines = VirtualListScrollHandle.new();
    this.search = InputState.new({ placeholder: "Search (Enter = next, Shift+Enter = previous)" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value(); this.runSearch(); cx.notify(); });
    this.search.on("submit", (e, cx) => { this.step(e?.shift ? -1 : 1); cx.notify(); });
    if (checking()) return;
    cx.timer.after(120, () => this.handle.focus());
    bg(cx, async (cx) => {
      const cfg = await loadConfig({ exec, readTextFile, appHome });
      const problem = configProblem(cfg, appHome());
      if (problem) return void (this.error = problem);
      this.client = createClient({ exec, url: cfg.url, tokenCmd: cfg.tokenCmd });
      await this.show(this.mode, cx);
    });
  }

  hasDiff() { return this.spec.kind !== "work" || Boolean(this.mark); }
  reset() { this.gen = (this.gen ?? 0) + 1; this.diff = null; this.file?.code?.release(); this.textCode?.release(); this.textCode = null; this.clearSel(); this.file = null; this.notes = {}; this.warns = {}; this.at = {}; this.error = null; this.hunkAt = -1; this.matches = []; this.folds = new Map(); this.lists = null; this.xoff = { l: 0, r: 0 }; this.outline = null; }
  relOf(path) {
    const { root, repo } = this.view, abs = `${root}/${path}`;
    return repo && abs.startsWith(repo + "/") ? abs.slice(repo.length + 1) : path;
  }

  // ---- loading --------------------------------------------------------------------------------

  codeState(language, value, more = {}) {
    const t = theme();
    return EditorState.new({ language, readonly: true, value, ...more, syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
  }

  makeCode(body) {
    const ext = this.path.includes(".") ? this.path.split(".").pop().toLowerCase() : "txt";
    return this.codeState(LANG[ext] ?? ext, body);
  }

  /** The diff on screen as patch text in a read-only Editor: the only view where a drag selects text to copy. */
  makeText() {
    const sign = { del: "-", add: "+" };
    return this.codeState("diff", this.lists.urows.map((r) => (r.gap ? `⋯ ${r.gap.rest ?? "…"} unchanged lines` : r.head !== undefined ? r.head : (sign[r.kind] ?? " ") + r.text)).join("\n"), { line_numbers: false, folding: false });
  }

  /** Rebuilds the patch text when it is switched on or the lists changed (folds, reload). */
  syncText() {
    this.textCode?.release();
    this.textCode = this.selectText && this.lists ? this.makeText() : null;
  }

  cacheId(kind, path = this.path, mark = this.mark) { return cacheKey(this.view.root, this.spec, path, mark, kind); }

  /** Puts loaded data on screen: r = {file | diff, note, warn}. */
  apply(kind, r, at) {
    if (r.file) this.file = { ...r.file, code: this.makeCode(r.file.body) };
    if (r.diff) { this.diff = r.diff; this.rebuild(); }
    if (r.note) this.notes[kind] = r.note;
    this.warns[kind] = r.warn ?? null; this.at[kind] = at;
  }

  /** Restores what an earlier popup loaded. True when there was something. */
  fromCache(kind) {
    const hit = cacheGet(this.cacheId(kind));
    if (!hit || (hit.diff && !hit.diff.hunks)) return false;   // an entry from an older format is ignored
    this.apply(kind, hit, hit.at);
    return true;
  }

  async show(mode, cx, force = false) {
    const kind = kindOf(mode), gen = this.gen;
    this.mode = mode; this.error = null;
    try {
      const have = () => (kind === "file" ? this.file || this.notes.file : this.diff || this.notes.diff);
      if (!have() && (force || !this.fromCache(kind))) {
        this.loading = true; cx.notify();
        const key = this.cacheId(kind), r = await (kind === "file" ? this.loadFile() : this.loadDiff()), at = Date.now();
        cachePut(key, { ...r, at });
        if (gen !== this.gen) return;   // the popup moved to another file meanwhile
        this.apply(kind, r, at);
      }
      this.runSearch();
      if (this.view.line && this.pick && mode === "file") cx.timer.after(150, () => this.scrollLines.scroll_to_item(this.pick.from - 1, "center"));
    } catch (e) { if (gen === this.gen) this.error = msg(e); }
    finally { if (gen === this.gen) this.loading = false; }
    if (gen === this.gen && this.siblings) bg(cx, () => this.prefetch());
  }

  /** The reload button: forget what was cached for this file and fetch it again. */
  reload(cx) {
    cacheDrop(this.cacheId("file").replace(/file$/, ""));
    this.reset();
    const mode = this.mode;
    bg(cx, (cx) => this.show(mode, cx, true));
    cx.notify();
  }

  async loadFile(path = this.path) {
    const { root } = this.view, spec = this.spec;
    const text = spec.kind === "commit" ? await this.client.gitShow(this.view.repo, this.relOf(path), spec.sha) : await this.client.readFile(`${root}/${path}`);
    if (text.includes("\0")) return { note: "Binary file · no text preview" };
    const body = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + "\n… (file truncated)" : text;
    const lines = body.split("\n").slice(0, MAX_LINES);
    return { file: { body, lines, longest: lines.reduce((n, l) => (l.length * 2 > n ? Math.max(n, vlen(l)) : n), 0) }, warn: isTruncated(text) ? "The server cut this file short; what you see is incomplete" : null };
  }

  /** The two versions to compare, as hunks of side-by-side rows. */
  async loadDiff(path = this.path, mark = this.mark) {
    const { root, repo } = this.view, spec = this.spec, c = this.client, rel = this.relOf(path);
    if (!repo) return { note: "This folder is not in a git repository" };
    let hunks, old = "", cur = "", warn = null, curLines = null;
    if (spec.kind === "base") {
      const text = await c.gitDiff(repo, [rel], `${spec.ref}...HEAD`);
      if (!isTruncated(text)) hunks = parseUnified(text);
      else {
        old = await c.gitShow(repo, rel, spec.ref).catch(() => ""); cur = await c.gitShow(repo, rel, "HEAD").catch(() => "");
        warn = `Large diff: compared with the tip of ${spec.ref} instead of the merge base`;
      }
    } else if (spec.kind === "commit") {
      old = await c.gitShow(repo, rel, `${spec.sha}^1`).catch(() => ""); cur = await c.gitShow(repo, rel, spec.sha).catch(() => "");
    } else {
      old = mark === "A" ? "" : await c.gitShow(repo, rel, "HEAD").catch(() => "");
      cur = mark === "D" ? "" : await c.readFile(`${root}/${path}`);
    }
    if (!hunks) {
      if (old.includes("\0") || cur.includes("\0")) return { note: "Binary file · no text diff" };
      if (isTruncated(old) || isTruncated(cur)) warn = "The server cut a version short; the diff may be incomplete";
      if (countLines(old) > MAX_DIFF_LINES || countLines(cur) > MAX_DIFF_LINES) return { note: "File too large to diff here. Use File." };
      hunks = diffLines(old, cur); curLines = splitLines(cur);
    }
    if (!hunks.length) return { note: mark === "A" || mark === "D" ? "Empty file" : "No textual changes (identical, or binary). Use File.", warn };
    const hsplit = hunks.map((h) => flatRows([h])), huni = hunks.map((h) => unifiedRows([h])), urows = huni.flat();
    pairWords(hsplit.flat().filter((r) => r.head === undefined && !r.ctx && r.l && r.r).map((r) => [r.l, r.r]));
    const pairs = [];
    for (let i = 0; i < urows.length;) {
      if (urows[i].kind !== "del") { i++; continue; }
      let j = i, k;
      while (urows[j]?.kind === "del") j++;
      for (k = j; urows[k]?.kind === "add"; k++);
      for (let q = 0; q < Math.min(j - i, k - j); q++) pairs.push([urows[i + q], urows[j + q]]);
      i = k;
    }
    pairWords(pairs);
    return { diff: { hunks, hsplit, huni, curLines, gaps: gapList(hunks, curLines ? curLines.length : null), longest: urows.reduce((n, r) => Math.max(n, r.text?.length ?? 0), 0) }, warn };
  }

  /** What is on screen: the hunks with the stretches between them folded or opened (this.folds). */
  rebuild() {
    const d = this.diff;
    if (!d) { this.lists = null; return; }
    const { rows, urows } = expandRows(d.hunks, d.hsplit, d.huni, d.gaps, d.curLines, this.folds);
    const heads = (list) => list.map((r, i) => (r.head !== undefined ? i : -1)).filter((i) => i >= 0);
    const longest = { l: 0, r: 0, u: 0 };
    const fit = (k, text) => { if (text && text.length * 2 > longest[k]) longest[k] = Math.max(longest[k], vlen(text)); };   // vlen only when it can matter
    for (const r of rows) { fit("l", r.l?.text); fit("r", r.r?.text); }
    for (const r of urows) fit("u", r.text);
    this.lists = { rows, urows, heads: { split: heads(rows), unified: heads(urows) }, longest };
    if (this.selectText) this.syncText();
  }

  /** The new version's lines (needed to open folded parts of a diff the server computed). */
  fetchLines(cx, then) {
    const gen = this.gen, d = this.diff;
    bg(cx, async (cx) => {
      const text = await this.client.gitShow(this.view.repo, this.relOf(this.path), "HEAD").catch(() => "");
      if (gen !== this.gen || !d) return;
      d.curLines = splitLines(text); d.gaps = gapList(d.hunks, d.curLines.length);
      this.rebuild(); then(); cx.notify();
    });
  }

  /** Click on a folded stretch: show 20 more lines next to the hunks around it. */
  expand(k, cx) {
    const d = this.diff;
    if (!d) return;
    if (!d.curLines) return void this.fetchLines(cx, () => this.expand(k, cx));
    const cur = this.folds.get(k) ?? { top: 0, bottom: 0 }, last = d.hunks.length;
    this.folds.set(k, { top: cur.top + (k === 0 ? 0 : FOLD_STEP), bottom: cur.bottom + (k === last ? 0 : FOLD_STEP) });
    this.rebuild(); this.runSearch(false); cx.notify();
  }

  allOpen() { return Boolean(this.lists) && !this.lists.rows.some((r) => r.gap); }

  /** Expand all / Collapse. */
  toggleFolds(cx) {
    const d = this.diff;
    if (!d) return;
    if (this.allOpen()) { this.folds.clear(); this.rebuild(); this.runSearch(false); cx.notify(); return; }
    if (!d.curLines) return void this.fetchLines(cx, () => this.toggleFolds(cx));
    for (const g of d.gaps) this.folds.set(g.k, { top: 1e9, bottom: 0 });
    this.rebuild(); this.runSearch(false); cx.notify();
  }

  /** Files opened from the Changes list count as reviewed (paths only, kept in shared state). */
  markSeen() {
    const key = this.view.reviewKey;
    if (!key) return;
    const all = { ...(shared(REVIEW_KEY) ?? {}) }, set = new Set(all[key] ?? []);
    if (set.has(this.path)) return;
    all[key] = [...set, this.path]; setShared(REVIEW_KEY, all);
  }

  /** The file joins this tab's "recent" list (paths only, kept in shared state). */
  remember() { updateMarks(this.view.root, (m) => ({ ...m, recent: touchRecent(m.recent, this.path) })); }
  pinned() { return marksOf(this.view.root).pins.includes(this.path); }
  togglePinned(cx) { updateMarks(this.view.root, (m) => ({ ...m, pins: togglePin(m.pins, this.path) })); cx.notify(); }

  // ---- outline ---------------------------------------------------------------------------------

  /** The server outlines the working-tree file, so the button is hidden for a commit's version and for unsupported types. */
  canOutline() { return this.spec.kind !== "commit" && OUTLINE_EXT.has(this.path.split(".").pop().toLowerCase()); }

  toggleOutline(cx) {
    if (this.outline) { this.outline.open = !this.outline.open; cx.notify(); return; }
    const o = this.outline = { open: true, items: null, error: null };
    cx.notify();
    bg(cx, async () => { try { o.items = (await this.client.codeOutline(`${this.view.root}/${this.path}`)).slice(0, 2000); } catch (e) { o.error = msg(e); } });
  }

  /** A click on a symbol: show the file as plain lines with that line picked and scrolled to the middle. */
  jump(line, cx) {
    this.outline.open = false; this.pick = { from: line, to: line }; this.forceLines = true;
    if (this.mode !== "file") this.setMode("file", cx);
    cx.timer.after(250, () => this.scrollLines.scroll_to_item(line - 1, "center"));
    cx.notify();
  }

  outlineView(t, font) {
    const o = this.outline, q = this.query.trim().toLowerCase(), say = (text, tone = t.dim) => div().flex_1().p(12).text_color(tone).child(text);
    if (o.error) return say(o.error, t.ansi1);
    if (!o.items) return say("Loading outline…");
    const items = q ? o.items.filter((it) => it.text.toLowerCase().includes(q)) : o.items;
    if (!items.length) return say(q ? "No symbol matches the search box." : "No symbols found (the server outlines C#, JS/TS, Python and Rust).");
    return v_flex().id("vv-outline").flex_1().min_h(0).overflow_y_scrollbar().p(6).font_family(font.font_family).text_size(font.font_size)
      .children(items.map((it, i) => h_flex().id(`vo-${i}`).h(rowHeight(font) + 6).flex_none().px(8).gap(10).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.jump(it.line, cx))
        .child(div().w(54).flex_none().text_right().text_color(t.dim).child(String(it.line)))
        .child(div().w(64).flex_none().text_size(11).text_color(t.ansi4).child(it.kind))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(it.text))));
  }

  /** Quietly loads the files next to this one so ◀ ▶ opens them at once. */
  async prefetch() {
    const gen = this.gen, list = this.siblings, kind = kindOf(this.mode);
    if (!list) return;
    for (const d of [1, -1, 2, -2]) {
      const s = list[this.index + d];
      if (!s || gen !== this.gen) continue;
      const key = this.cacheId(kind, s.path, s.mark);
      if (cacheGet(key)) continue;
      try { cachePut(key, { ...(await (kind === "file" ? this.loadFile(s.path) : this.loadDiff(s.path, s.mark))), at: Date.now() }); } catch {}
    }
  }

  setMode(mode, cx) {
    if (mode === this.mode) return;
    if (mode !== "file") { this.layout = mode; setShared(LAYOUT_KEY, mode); }
    this.hunkAt = -1; this.mode = mode; this.clearSel();
    bg(cx, (cx) => this.show(mode, cx));
    cx.notify();
  }

  /** ◀ ▶ : the previous / next file of the list this popup was opened from. */
  go(delta, cx) {
    const list = this.siblings, at = this.index + delta;
    if (!list || at < 0 || at >= list.length) return;
    this.index = at; this.path = list[at].path; this.mark = list[at].mark; this.pick = null; this.forceLines = false;
    this.reset(); this.markSeen(); this.remember();
    const mode = this.mode === "file" || !this.hasDiff() ? "file" : this.layout;
    this.mode = mode; this.loading = !this.fromCache(kindOf(mode));
    bg(cx, (cx) => this.show(mode, cx));
    cx.notify();
  }

  key(e, cx) {
    const m = e.modifiers ?? {};
    if (m.alt && !m.control && !m.platform && (e.key === "left" || e.key === "right")) { this.go(e.key === "left" ? -1 : 1, cx); cx.stop_propagation(); }
  }

  // ---- search / navigation --------------------------------------------------------------------

  /** Which list is on screen: split | unified | text (diff as patch text) | lines | editor. */
  kind() { return this.mode === "file" ? (this.query || this.forceLines ? "lines" : "editor") : this.textCode ? "text" : this.mode; }

  runSearch(scroll = true) {
    this.matchAt = 0;
    const k = this.kind();
    if (!this.query || k === "text") this.matches = [];
    else if (k === "split") this.matches = this.lists ? matchRows(this.lists.rows, this.query) : [];
    else if (k === "unified") this.matches = this.lists ? matchLines(this.lists.urows.map((r) => r.text ?? ""), this.query) : [];
    else this.matches = this.file ? matchLines(this.file.lines, this.query) : [];
    if (scroll) this.reveal();
  }

  step(delta) {
    if (!this.matches.length) return;
    this.matchAt = (this.matchAt + delta + this.matches.length) % this.matches.length;
    this.reveal();
  }

  handleFor(k) { return k === "split" ? this.scrollRows : k === "unified" ? this.scrollU : this.scrollLines; }

  reveal() {
    const m = this.matches[this.matchAt];
    if (m && !this.drag()) this.handleFor(this.kind()).scroll_to_item(m.row, "center");
  }

  hunk(delta) {
    const heads = this.lists?.heads[this.mode] ?? [];
    if (!heads.length) return;
    this.hunkAt = (this.hunkAt + delta + heads.length) % heads.length;
    this.handleFor(this.mode).scroll_to_item(Math.min(heads[this.hunkAt] + 2, (this.mode === "split" ? this.lists.rows : this.lists.urows).length - 1), "center");
  }

  // ---- line picking and copying ---------------------------------------------------------------

  togglePick(n, cx) {
    const p = this.pick;
    if (!p || p.from !== p.to) this.pick = { from: n, to: n };
    else if (p.from === n) this.pick = null;
    else this.pick = { from: Math.min(p.from, n), to: Math.max(p.from, n) };
    cx.notify();
  }

  /** A click on a row of a list: pick that row's (new-side) line number. */
  pickRow(kind, i, cx) {
    const row = kind === "split" ? this.lists?.rows[i] : kind === "unified" ? this.lists?.urows[i] : null;
    if (row?.gap) return void this.expand(row.gap.k, cx);
    const n = kind === "split" ? row?.r?.n : kind === "unified" ? row?.n : i + 1;
    if (n) this.togglePick(n, cx);
  }

  picked(n) { return Boolean(n) && this.pick !== null && n >= this.pick.from && n <= this.pick.to; }

  /** The lines to talk about: the picked ones, or the selection when the syntax-highlighted Editor is showing. */
  range() {
    if (this.drag() && this.selRange) return this.selRange;
    if (this.kind() === "editor" && this.file?.code) {
      try {
        const { start, end } = this.file.code.selected_range(), body = this.file.body;
        const stop = end > start && body[end - 1] === "\n" ? end - 1 : end;
        return { from: countLines(body.slice(0, start)) + 1, to: countLines(body.slice(0, stop)) + 1 };
      } catch { return null; }
    }
    return this.pick;
  }

  full() { return `${this.view.root}/${this.path}`; }
  refText() { const r = this.range(); return r ? `${this.full()}:${r.from === r.to ? r.from : `${r.from}-${r.to}`}` : this.full(); }

  what() {
    const s = this.spec;
    return s.kind === "commit" ? `커밋 ${s.sha.slice(0, 7)}의 이 변경` : s.kind === "base" ? `${s.ref} 대비 이 변경` : "이 변경";
  }

  copy(text, label, cx) {
    cx.write_to_clipboard(text);
    this.flash = label; cx.notify();
    cx.timer.after(1600, (cx) => { if (this.flash === label) { this.flash = null; cx.notify(); } });
  }

  ask(key, label, cx) {
    const r = this.range();
    this.copy(renderPrompt(this.prompts[key], { path: this.full(), from: r?.from, to: r?.to, what: this.what() }), label, cx);
  }

  // ---- drawing --------------------------------------------------------------------------------

  /** Text with every search match painted yellow; the current match is solid. */
  pieces(text, t, cur) {
    return h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden().whitespace_nowrap()
      .children(segments(text, this.query).map((s) => s.hit
        ? div().flex_none().rounded(2).bg(cur === s.k ? t.ansi3 : tint(t.ansi3, "66")).text_color(cur === s.k ? t.background : t.foreground).child(s.text)
        : div().flex_none().child(s.text || " ")));
  }

  /** One line of code: search highlight, else word-level highlight (w), else plain. */
  text(c, kind, t, cur, clip) {
    if (this.query) return this.pieces(c?.text ?? "", t, cur);
    const s = c?.text ?? "";
    if (!c?.w) return div().flex_1().min_w(0).whitespace_nowrap().when(clip, (el) => el.truncate()).child(s || " ");
    const [a, b] = c.w, strong = tint(kind === "del" ? t.ansi1 : t.ansi2, "66");
    return h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden().whitespace_nowrap()
      .when(a > 0, (el) => el.child(div().flex_none().child(s.slice(0, a))))
      .child(div().flex_none().rounded(2).bg(strong).child(s.slice(a, b) || " "))
      .when(b < s.length, (el) => el.child(div().flex_none().child(s.slice(b))));
  }

  num(n, w, t) {
    return div().w(w).flex_none().pr(8).text_right().text_color(this.picked(n) ? t.ansi3 : t.dim).child(n ? String(n) : "");
  }

  cell(c, kind, side, row, t, h, cur) {
    const tone = !c ? tint(t.foreground, "0a") : this.picked(c.n) && side === "r" ? tint(t.ansi3, "22") : kind === "del" ? tint(t.ansi1, "26") : kind === "add" ? tint(t.ansi2, "26") : null;
    const here = cur && cur.row === row && cur.side === side ? cur.k : -2;
    return h_flex().flex_1().min_w(0).h(h).items_center().overflow_hidden().when(Boolean(tone), (el) => el.bg(tone))
      .child(this.num(c?.n, 46, t))
      .child(this.text(c, kind, t, here, false));
  }

  /** A row builder that shows its error instead of an empty list. */
  guard(t, h, fn) {
    return (range) => {
      try { return fn(range); }
      catch (e) { this.renderError = msg(e); return [div().w_full().h(h).px(10).flex().items_center().text_color(t.ansi1).child(`render error: ${msg(e)}`)]; }
    };
  }

  /** Row range of the hunk ▲▼ last jumped to (it is accented, so a jump on one screen is still visible). */
  curHunk(list, heads) {
    if (this.hunkAt < 0 || this.hunkAt >= heads.length) return [-1, -1];
    let hi = heads[this.hunkAt];
    while (hi + 1 < list.length && list[hi + 1].head === undefined && !list[hi + 1].gap) hi++;
    return [heads[this.hunkAt], hi];
  }

  /** A folded stretch of unchanged lines; a click on it (see pickRow) shows more. */
  gapRow(gap, h, t) {
    return div().flex_none().w_full().h(h).px(10).flex().items_center().truncate().bg(tint(t.foreground, "0d")).text_color(t.dim)
      .child(gap.rest === null ? "⋯  unchanged lines · click to load" : `⋯  ${gap.rest} unchanged line${gap.rest > 1 ? "s" : ""} · click to show more`);
  }

  labels() {
    const s = this.spec;
    return s.kind === "commit" ? [`${s.sha.slice(0, 7)}^ (before)`, `${s.sha.slice(0, 7)} (after)`] : s.kind === "base" ? [`${s.ref} (base)`, "HEAD"] : ["Original (HEAD)", "Modified (working tree)"];
  }

  /** Two columns, each with its own horizontal scroll (wheel / trackpad over a column); one list scrolls both vertically. */
  splitView(t, font) {
    const h = rowHeight(font), cur = this.matches[this.matchAt], rows = this.lists.rows, labels = this.labels(), [lo, hi] = this.curHunk(rows, this.lists.heads.split);
    const cw = font.font_size * 0.62, width = { l: Math.max(240, this.lists.longest.l * cw + 40), r: Math.max(240, this.lists.longest.r * cw + 40) };
    const off = this.xoff;
    const side = (r, k, i, kind) => {
      const c = r[k], tone = !c ? tint(t.foreground, "0a") : this.picked(c.n) && k === "r" ? tint(t.ansi3, "22") : kind === "del" ? tint(t.ansi1, "26") : kind === "add" ? tint(t.ansi2, "26") : null;
      const here = cur && cur.row === i && cur.side === k ? cur.k : -2;
      return h_flex().flex_1().min_w(0).h(h).items_center().overflow_hidden().when(Boolean(tone), (el) => el.bg(tone))
        .child(this.num(c?.n, 46, t))
        .child(div().flex_1().min_w(0).h(h).overflow_hidden().child(h_flex().flex_none().w(width[k]).h(h).ml(-off[k]).items_center().child(this.text(c, kind, t, here, false))));
    };
    const list = v_virtual_list("vv-rows", rows.length, h, (i) => String(i), this.guard(t, h, (range) => rows.slice(range.start, range.end).map((r, j) => {
      const i = range.start + j;
      if (r.gap) return this.gapRow(r.gap, h, t);
      const on = i >= lo && i <= hi;
      return r.head !== undefined
        ? div().flex_none().w_full().h(h).px(10).flex().items_center().truncate().bg(tint(t.ansi4, on ? "55" : "1a")).text_color(t.ansi4).child(r.head)
        : h_flex().w_full().h(h).child(div().w(3).flex_none().h(h).when(on, (el) => el.bg(t.ansi4))).child(side(r, "l", i, r.ctx ? "ctx" : "del")).child(div().w(1).flex_none().h(h).bg(t.border)).child(side(r, "r", i, r.ctx ? "ctx" : "add"));
    }))).track_scroll(this.scrollRows).on_item_click((k, cx) => this.pickRow("split", +k, cx)).size_full();
    const label = (k, text) => div().flex_1().min_w(0).h(26).px(10).flex().items_center().text_size(11).text_color(t.dim).truncate().child(text);
    // the bar under each column: click or drag on it to move that column sideways
    const viewW = () => Math.max(100, this.paneW - 46), maxOff = (k) => Math.max(0, width[k] - viewW());
    const setFrom = (k, e, cx) => {
      const tw = e.bounds?.width, x = e.local_position?.x; if (!tw || x === undefined) return;
      this.paneW = tw + 46;
      const f = Math.min(1, Math.max(0, (x - (tw * viewW() / width[k]) / 2) / (tw * (1 - viewW() / width[k]) || 1)));
      this.xoff[k] = Math.round(f * maxOff(k)); cx.notify();
    };
    const bar = (k) => {
      const max = maxOff(k), frac = Math.min(1, viewW() / width[k]);
      return div().flex_1().min_w(0).h(16).flex().items_center().pl(46).pr(8)
        .child(max <= 0 ? div().flex_1() : div().id(`vv-bar-${k}`).flex_1().min_w(0).h(10).relative().rounded(5).bg(tint(t.foreground, "14")).cursor_pointer()
          .on_mouse_down("left", (e, cx) => { setFrom(k, e, cx); cx.stop_propagation(); })
          .on_mouse_move((e, cx) => { if (e.pressed_button === "left") setFrom(k, e, cx); })
          .child(div().absolute().top(2).h(6).rounded(3).bg(t.dim).left(`${(this.xoff[k] / width[k]) * 100}%`).w(`${Math.max(6, frac * 100)}%`)));
    };
    const area = div().flex_1().min_h(0).relative().font_family(font.font_family).text_size(font.font_size)
      .on_scroll_wheel((e, cx) => {
        const dx = e.delta?.x ?? 0;
        if (Math.abs(dx) <= Math.abs(e.delta?.y ?? 0) || dx === 0) return;
        const bw = e.bounds?.width; if (bw) this.paneW = Math.max(100, (bw - 3) / 2);
        const k = (e.local_position?.x ?? 0) < (bw ?? this.paneW * 2) / 2 ? "l" : "r";
        const max = Math.max(0, width[k] - (this.paneW - 46 - 14));
        const next = Math.min(max, Math.max(0, this.xoff[k] - dx));
        if (next !== this.xoff[k]) { this.xoff[k] = next; cx.notify(); }
        cx.stop_propagation();
      })
      .child(list).child(Scrollbar.vertical("vv-rows").viewport_from_layout().absolute().inset_0());
    return v_flex().flex_1().min_h(0).w_full()
      .child(h_flex().h(26).flex_none().w_full().border_b(1).border_color(t.border).child(div().w(3).flex_none()).child(label("l", labels[0])).child(div().w(1).flex_none().bg(t.border)).child(label("r", labels[1])))
      .child(area)
      .child(h_flex().h(16).flex_none().w_full().border_t(1).border_color(t.border).child(div().w(3).flex_none()).child(bar("l")).child(div().w(1).flex_none().bg(t.border)).child(bar("r")));
  }

  /** One column with old and new line numbers; long lines scroll sideways. */
  unifiedView(t, font) {
    const h = rowHeight(font), cur = this.matches[this.matchAt], rows = this.lists.urows, [lo, hi] = this.curHunk(rows, this.lists.heads.unified);
    const list = v_virtual_list("vv-urows", rows.length, h, (i) => String(i), this.guard(t, h, (range) => rows.slice(range.start, range.end).map((r, j) => {
      const i = range.start + j;
      if (r.gap) return this.gapRow(r.gap, h, t);
      const on = i >= lo && i <= hi;
      if (r.head !== undefined) return div().flex_none().w_full().h(h).px(10).flex().items_center().truncate().bg(tint(t.ansi4, on ? "55" : "1a")).text_color(t.ansi4).child(r.head);
      const tone = this.picked(r.n) ? tint(t.ansi3, "22") : r.kind === "del" ? tint(t.ansi1, "26") : r.kind === "add" ? tint(t.ansi2, "26") : null;
      return h_flex().w_full().h(h).items_center().when(Boolean(tone), (el) => el.bg(tone))
        .child(div().w(3).flex_none().h(h).when(on, (el) => el.bg(t.ansi4)))
        .child(this.num(r.o, 46, t)).child(this.num(r.n, 46, t))
        .child(div().w(16).flex_none().text_color(r.kind === "del" ? t.ansi1 : r.kind === "add" ? t.ansi2 : t.dim).child(r.kind === "del" ? "−" : r.kind === "add" ? "+" : " "))
        .child(this.text(r, r.kind, t, cur && cur.row === i ? cur.k : -2, false));
    }))).track_scroll(this.scrollU).on_item_click((k, cx) => this.pickRow("unified", +k, cx)).size_full();
    const width = Math.max(300, this.lists.longest.u * font.font_size * 0.62 + 150);
    return div().flex_1().min_h(0).relative().font_family(font.font_family).text_size(font.font_size)
      .child(div().id("vv-ux").size_full().overflow_x_scrollbar().child(div().w_full().min_w(width).h_full().child(list)))
      .child(Scrollbar.vertical("vv-urows").viewport_from_layout().absolute().inset_0());
  }

  /** True while the unified diff is drawn as selectable text (drag to select, Cmd+C to copy). */
  drag() { return this.mode === "unified" && !this.textCode && Boolean(this.lists) && this.lists.urows.length <= MAX_DRAG_ROWS; }

  /** The unified diff as one Markdown code block. Change colors and search hits are ranges over it, rebuilt only when the rows or the query change. */
  buildUnified() {
    const u = this.uv;
    if (u && u.lists === this.lists && u.query === this.query) return u;
    const rows = this.lists.urows, sign = { del: "-", add: "+" };
    const lines = rows.map((r) => (r.gap ? foldText(r.gap) : r.head !== undefined ? r.head : (sign[r.kind] ?? " ") + r.text));
    const kinds = rows.map((r) => (r.gap ? "gap" : r.head !== undefined ? "head" : r.kind));
    this.clearSel();   // a new text has new offsets
    return (this.uv = { lists: this.lists, query: this.query, ...codeBlock(lines, kinds, rows.map((r) => r.text), 1, this.query), seq: (u?.seq ?? 0) + 1 });
  }

  clearSel() { this.sel = null; this.selRange = null; this.selLines = 0; }

  /** A drag selection settled (or cleared) in the unified text: remember it and the new-file lines it covers (used by path:line and the Ask buttons). */
  select(sel, cx) {
    this.clearSel();
    const u = this.uv;
    if (sel) {
      this.sel = sel; this.selLines = sel.text.split("\n").length;
      if (sel.range && u) {
        const rows = this.lists.urows, a = rowAt(u.starts, sel.range.start), b = rowAt(u.starts, Math.max(sel.range.start, sel.range.end - 1)), ns = [];
        for (let i = a; i <= b; i++) if (rows[i].n) ns.push(rows[i].n);
        if (ns.length) this.selRange = { from: ns[0], to: ns.at(-1) };
      }
    }
    cx.notify();
  }

  /** The selected code without the diff signs and without header / fold lines (a line selected from its middle is kept as picked). */
  codeOnly() {
    const u = this.uv, r = this.sel?.range;
    if (!u || !r) return "";
    const out = [];
    for (let i = rowAt(u.starts, r.start), last = rowAt(u.starts, Math.max(r.start, r.end - 1)); i <= last; i++) {
      if (this.lists.urows[i].text === undefined) continue;
      const a = Math.max(r.start, u.starts[i]), b = Math.min(r.end, u.ends[i]);
      out.push(u.md.slice(a === u.starts[i] ? a + 1 : a, b));
    }
    return out.join("\n");
  }

  /** Unified diff as selectable text: changes are tinted green/red, a drag selection uses the theme's selection color, and the bottom bar counts the selected lines. */
  unifiedText(t, font) {
    const u = this.buildUnified(), tone = { add: tint(t.ansi2, "30"), del: tint(t.ansi1, "30"), head: tint(t.ansi4, "22"), gap: tint(t.foreground, "10") };
    let tv = TextView.markdown(`vv-ut-${this.gen}-${u.seq}`, u.md).selectable(true).on_selection_change((sel, cx) => this.select(sel, cx));
    for (const [a, b, k] of u.ranges) tv = tv.highlight_range(a, b, tone[k]);
    for (const [a, b] of u.hits) tv = tv.highlight_range(a, b, tint(t.ansi3, "88"));
    return v_flex().id("vv-utext").flex_1().min_h(0).w_full().overflow_y_scrollbar().font_family(font.font_family).text_size(font.font_size).child(tv);
  }

  /** The file as plain lines: used while searching or picking lines so they can be painted and scrolled to. */
  lineView(t, font) {
    const h = rowHeight(font), cur = this.matches[this.matchAt], lines = this.file.lines;
    const list = v_virtual_list("vv-lines", lines.length, h, (i) => String(i), this.guard(t, h, (range) => lines.slice(range.start, range.end).map((text, j) => {
      const i = range.start + j;
      return h_flex().w_full().h(h).items_center().when(this.picked(i + 1), (el) => el.bg(tint(t.ansi3, "22")))
        .child(this.num(i + 1, 54, t))
        .child(this.query ? this.pieces(text, t, cur && cur.row === i ? cur.k : -2) : div().flex_1().min_w(0).whitespace_nowrap().child(text || " "));
    }))).track_scroll(this.scrollLines).on_item_click((k, cx) => this.pickRow("lines", +k, cx)).size_full();
    const width = Math.max(300, this.file.longest * font.font_size * 0.62 + 80);
    return div().flex_1().min_h(0).relative().font_family(font.font_family).text_size(font.font_size)
      .child(div().id("vv-x").size_full().overflow_x_scrollbar().child(div().w_full().min_w(width).h_full().child(list)))
      .child(Scrollbar.vertical("vv-lines").viewport_from_layout().absolute().inset_0());
  }

  header(t) {
    const tone = this.mark ? MARK_COLOR(t, this.mark) : t.muted, s = this.spec;
    const spec = s.kind === "commit" ? `commit ${s.sha.slice(0, 7)}` : s.kind === "base" ? `vs ${s.ref}` : this.mark ? "working tree" : "";
    const full = this.full(), copied = this.flash === "path";
    return h_flex().h(40).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
      .child(iconButton("vv-copy", "copy", t, (_e, cx) => this.copy(full, "path", cx), "Copy file path", copied))
      .child(div().id("vv-path").flex_1().min_w(0).truncate().text_size(13).text_color(copied ? t.ansi2 : tone).cursor_pointer().on_click((_e, cx) => this.copy(full, "path", cx)).child(copied ? `Copied · ${this.path}` : this.path))
      .when(Boolean(spec), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(spec)))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(this.at[kindOf(this.mode)] ? clock(this.at[kindOf(this.mode)]) : ""))
      .child(button("vv-pin", this.pinned() ? "★" : "☆", t, (_e, cx) => this.togglePinned(cx), this.pinned() ? "Unpin this file (Recent view)" : "Pin this file (Recent view)"))
      .child(iconButton("vv-reload", "refresh-cw", t, (_e, cx) => this.reload(cx), "Reload this file from the server (opened files are kept in memory)", this.loading))
      .child(iconButton("vv-close", "x", t, () => closeOverlay(props().overlay), "Close (Esc)"));
  }

  toolbar(t) {
    const n = this.matches.length, total = this.siblings?.length ?? 0, diff = this.mode !== "file";
    const heads = this.lists?.heads[this.mode] ?? [];
    const label = !this.query ? "" : n ? `${this.matchAt + 1}/${n}` : "0";
    return h_flex().h(36).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
      .when(total > 1, (el) => el.child(h_flex().gap(2).items_center().flex_none()
        .child(button("vv-pf", "◀", t, (_e, cx) => this.go(-1, cx), "Previous file (Alt+←)"))
        .child(div().min_w(44).text_size(11).text_color(t.dim).text_center().child(`${this.index + 1}/${total}`))
        .child(button("vv-nf", "▶", t, (_e, cx) => this.go(1, cx), "Next file (Alt+→)"))))
      .when(this.hasDiff(), (el) => el.child(segmented("vv-mode", [{ key: "split", label: "Split" }, { key: "unified", label: "Unified" }, { key: "file", label: "File" }], this.mode === "file" ? "file" : this.layout, (k, cx) => this.setMode(k, cx), t)))
      .when(diff && heads.length > 0 && !this.textCode && !this.drag(), (el) => el.child(h_flex().gap(2).items_center().flex_none()
        .child(button("vv-ph", "▲", t, (_e, cx) => { this.hunk(-1); cx.notify(); }, "Previous change"))
        .child(div().min_w(44).text_size(11).text_color(t.dim).text_center().child(this.hunkAt < 0 ? `${heads.length} chg` : `${this.hunkAt + 1}/${heads.length}`))
        .child(button("vv-nh", "▼", t, (_e, cx) => { this.hunk(1); cx.notify(); }, "Next change"))))
      .when(diff && (this.diff?.gaps.length ?? 0) > 0, (el) => el.child(button("vv-fold", this.allOpen() ? "Collapse" : "Expand all", t, (_e, cx) => this.toggleFolds(cx), "Show the whole file around the changes, or fold the unchanged parts again")))
      .when(diff && !this.drag(), (el) => el.child(button("vv-sel", this.selectText ? "Colors" : "Select text", t, (_e, cx) => { this.selectText = !this.selectText; this.syncText(); cx.notify(); }, this.selectText ? "Back to the colored diff" : "Show the diff as text: drag to select, Cmd+C to copy (search and line picking are off)")))
      .when(this.canOutline(), (el) => el.child(button("vv-outline", this.outline?.open ? "✕ Outline" : "☰ Outline", t, (_e, cx) => this.toggleOutline(cx), "Symbols of the working-tree file; type in the search box to filter, click one to jump")))
      .when(!diff, (el) => el.child(button("vv-lines", this.kind() === "editor" ? "Plain lines" : "Syntax", t, (_e, cx) => { this.forceLines = this.kind() === "editor"; this.runSearch(); cx.notify(); }, this.kind() === "editor" ? "Plain lines: click line numbers to pick lines" : "Syntax colors (select text to copy a range)")))
      .child(div().flex_1())
      .child(h_flex().gap(4).items_center().w(320).flex_none()
        .child(Input.new(this.search).flex_1().h(26).text_size(12).text_color(t.foreground))
        .child(div().w(46).flex_none().text_size(11).text_color(n || !this.query ? t.dim : t.ansi1).text_right().child(label))
        .child(button("vv-prev", "▲", t, (_e, cx) => { this.step(-1); cx.notify(); }, "Previous match"))
        .child(button("vv-next", "▼", t, (_e, cx) => { this.step(1); cx.notify(); }, "Next match")));
  }

  /** path:line copy and the "ask the agent" prompts. Only paths and line numbers are copied, never code. */
  actions(t) {
    const ref = this.refText(), flash = this.flash && this.flash !== "path" ? this.flash : null, shown = !this.pick && (this.kind() === "editor" || this.drag()) ? `${this.full()} (select text for a range)` : ref;
    return h_flex().h(36).flex_none().px(10).gap(6).items_center().border_t(1).border_color(t.border).text_size(12)
      .child(div().id("vv-ref").flex_1().min_w(0).truncate().text_color(this.pick ? t.ansi3 : t.dim).tooltip("Click a line to pick it; click another to extend").child(shown))
      .when(Boolean(flash), (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`Copied · ${flash}`)))
      .when(this.drag() && this.selLines > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi4).child(`Selected ${this.selLines} line${this.selLines > 1 ? "s" : ""} · Cmd+C`)))
      .when(this.drag() && Boolean(this.sel?.range), (el) => el.child(button("vv-code", "Copy code", t, (_e, cx) => this.copy(this.codeOnly(), "code", cx), "Copy the selection without the + / − signs and without @@ / fold lines")))
      .when(Boolean(winPath(this.winRoot, this.full())), (el) => el.child(button("vv-win", "Windows path", t, (_e, cx) => this.copy(winPath(this.winRoot, this.full()), "Windows path", cx), "Copy the path of this file on the VDI (Windows)")))
      .child(button("vv-cref", "Copy path:line", t, (_e, cx) => this.copy(this.refText(), "path:line", cx), "Copy the path and picked lines"))
      .child(button("vv-ex", "Ask: explain", t, (_e, cx) => this.ask("explain", "explain prompt", cx), "Copy a prompt that asks the agent to explain these lines"))
      .child(button("vv-us", "Ask: usage", t, (_e, cx) => this.ask("usage", "usage prompt", cx), "Copy a prompt that asks where this is used and what a change affects"))
      .when(this.hasDiff(), (el) => el.child(button("vv-wh", "Ask: why changed", t, (_e, cx) => this.ask("change", "change prompt", cx), "Copy a prompt that asks why this changed")));
  }

  render(cx) {
    const t = theme(), font = settings(), k = this.kind();
    const status = this.error || this.notes[this.mode === "file" ? "file" : "diff"] || (this.loading ? "Loading…" : null);
    const body = status ? div().flex_1().p(12).text_color(this.error ? t.ansi1 : t.dim).child(status)
      : this.outline?.open ? this.outlineView(t, font)
      : k === "text" ? Editor.new(this.textCode).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
      : k === "split" ? this.splitView(t, font) : k === "unified" ? (this.drag() ? this.unifiedText(t, font) : this.unifiedView(t, font)) : k === "lines" ? this.lineView(t, font)
      : Editor.new(this.file.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0);
    return v_flex().id("vdi-fs-view").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .child(this.header(t)).child(this.toolbar(t))
      .when(Boolean(this.warns[kindOf(this.mode)]), (el) => el.child(div().flex_none().px(10).py(4).text_size(11).text_color(t.ansi3).bg(tint(t.ansi3, "14")).child(this.warns[kindOf(this.mode)])))
      .child(body).child(this.actions(t));
  }
}
