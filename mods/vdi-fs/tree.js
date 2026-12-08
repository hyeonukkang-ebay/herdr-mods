// The tabbed source view. Tabs = vdi-fs.json "roots". Four views: Files (tree), Changes, Commits, Search.
// Folders open by themselves where git sees changes; the tree is re-read on every tab switch / folder open and polled.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { exec, readTextFile, appHome, theme, checking, shared, setShared, props, run, focused, closeOverlay, openOverlay, window } from "herdr";
import { createClient } from "./client.js";
import { loadConfig, configProblem } from "./config.js";
import { ancestors, buildMarks, statusSignature, rootLabels, winPath, isConnectionError, pollDelay } from "./lib.js";
import { bg, clock, msg, iconButton, segmented, button } from "./ui.js";
import { ChangesPanel } from "./changes.js";
import { CommitsPanel } from "./commits.js";
import { SearchPanel } from "./search.js";
import { FilterPanel } from "./filter.js";
import { RecentPanel } from "./recent.js";
import { SettingsPanel } from "./settings.js";
import { cacheDrop } from "./cache.js";

const PER_FOLDER = 500, TOTAL = 5000, MAX_AUTO_OPEN = 40, STATE_KEY = "vdi-fs.state";
const visible = (list) => list.filter((e) => e.name !== ".git");

export class TreePart {
  init(cx) {
    this.tabs = new Map(); this.active = null; this.loading = false; this.copied = null; this.view = "files"; this.order = [];
    this.handle = cx.focus_handle(); this.scrollTree = ScrollHandle.new();
    this.changes = new ChangesPanel(this); this.commits = new CommitsPanel(this); this.search = new SearchPanel(this); this.filter = new FilterPanel(this); this.recent = new RecentPanel(this); this.settings = new SettingsPanel(this);
    this.search.init(); this.filter.init(); this.settings.init();
    this.settingsOpen = false; this.ticks = 0; this.fails = 0;   // fails: polls in a row that could not reach the server
    if (checking()) return;
    cx.timer.after(120, () => this.handle.focus());
    cx.timer.every(1000, (cx) => { if (++this.ticks >= this.wait()) { this.ticks = 0; this.poll(cx); } if (this.fails) cx.notify(); });   // pollSeconds can change in Settings; the wait grows while the server is down
    bg(cx, (cx) => this.boot(cx));
  }

  /** Reads the settings and starts the first load. While the settings are incomplete the refresh icon runs it again. */
  async boot(cx) {
    const prev = this.cfg;
    this.cfg = await loadConfig({ exec, readTextFile, appHome });
    this.error = configProblem(this.cfg, appHome());
    if (this.error) { if (!this.cfg.badJson && !this.settingsOpen) this.settings.open(cx); return; }   // incomplete settings: open the form
    if (prev && (prev.url !== this.cfg.url || prev.baseRef !== this.cfg.baseRef)) {   // answers cached for the old server / branch would look current
      this.changes.state.clear(); this.commits.state.clear(); cacheDrop("");
      for (const t of this.tabs.values()) this.filter.drop(t);
    }
    for (let i = 0; this.loading && i < 100; i++) await cx.sleep(100);   // a poll in flight would make load() return at once
    if (this.tabs.size) this.save();
    this.tabs = new Map();
    this.client = createClient({ exec, url: this.cfg.url, tokenCmd: this.cfg.tokenCmd });
    const saved = shared(STATE_KEY) ?? {};
    if (["files", "recent", "changes", "commits", "search"].includes(saved.view)) this.view = saved.view;
    for (const root of this.cfg.roots) {
      const folders = new Set(saved.tabs?.[root]?.folders ?? []);
      this.tabs.set(root, { root, entries: new Map(), folders, marks: {}, dirs: new Set(), repo: undefined, branch: "", sig: "", autoOpened: false, cur: "", sel: "", updated: 0, error: null });
    }
    this.active = this.tabs.has(saved.active) ? saved.active : this.cfg.roots[0];
    await this.load(this.tab, cx);
  }

  wait() { return pollDelay(this.cfg?.pollSeconds ?? 5, this.fails); }
  /** Every answer (or failure) of the server goes through here: the banner shows while polls keep failing to connect. */
  seen(e) { this.fails = e && isConnectionError(e?.message ?? e) ? this.fails + 1 : 0; }

  get tab() { return this.tabs.get(this.active); }
  get overlay() { return props()?.overlay ?? null; }

  save() {
    const tabs = {};
    for (const [root, t] of this.tabs) tabs[root] = { folders: [...t.folders] };
    setShared(STATE_KEY, { active: this.active, view: this.view, tabs });
  }

  // ---- data ---------------------------------------------------------------------------------

  async load(tab, cx) {
    if (this.loading) return;
    this.loading = true; tab.error = null; cx.notify();
    try { await this.refreshStatus(tab); await this.loadFolders(tab); tab.updated = Date.now(); this.seen(null); }
    catch (e) { tab.error = msg(e); this.seen(e); }
    finally { this.loading = false; }
  }

  async loadFolders(tab) {
    tab.limited = false;
    for (const path of ["", ...tab.folders]) {
      const list = await this.client.listDirectory(path ? `${tab.root}/${path}` : tab.root);
      const used = [...tab.entries].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
      if (list.length > PER_FOLDER || used + list.length > TOTAL) tab.limited = true;
      tab.entries.set(path, visible(list).slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))));
    }
    for (const p of [...tab.entries.keys()]) if (p && !tab.folders.has(p)) tab.entries.delete(p);
  }

  /** True when the set of changes differs from last time. Opens the folders of newly changed files. */
  async refreshStatus(tab) {
    if (tab.repo === undefined) tab.repo = await this.client.gitRoot(tab.root);
    if (!tab.repo) { tab.marks = {}; tab.dirs = new Set(); tab.sig = ""; tab.branch = ""; return false; }
    const [entries, branch] = await Promise.all([this.client.gitStatus(tab.repo), this.client.gitBranch(tab.repo)]);
    tab.branch = branch;
    const sig = statusSignature(entries);
    if (sig === tab.sig && tab.autoOpened) return false;
    if (tab.sig) { cacheDrop(`${tab.root}\0work\0`); cacheDrop(`${tab.root}\0base:`); }   // opened files may have changed
    const { marks, dirs } = buildMarks(tab.repo, entries);
    const prefix = `${tab.root}/`;
    let opened = 0;
    for (const k of Object.keys(marks)) {
      if (!k.startsWith(prefix) || (tab.autoOpened && k in tab.marks)) continue;
      for (const a of ancestors(k.slice(prefix.length))) if (!tab.folders.has(a) && opened < MAX_AUTO_OPEN) { tab.folders.add(a); opened++; }
    }
    tab.marks = marks; tab.dirs = dirs; tab.sig = sig; tab.autoOpened = true;
    return true;
  }

  poll(cx) {
    const w = window();
    if (!this.client || this.loading || !this.tab || w?.visible === false || w?.active === false) return;
    const tab = this.tab;
    bg(cx, async () => {
      this.loading = true;
      try {
        if (await this.refreshStatus(tab)) { await this.loadFolders(tab); this.save(); }
        tab.updated = Date.now(); if (this.fails) tab.error = null; this.seen(null);
      } catch (e) { tab.error = msg(e); this.seen(e); }
      finally { this.loading = false; }
    });
  }

  /** The refresh icon: re-read everything the current view shows. */
  reload(cx) {
    this.ticks = 0;
    if (!this.client) return void bg(cx, (cx) => this.boot(cx));
    const tab = this.tab;
    if (!tab) return;
    this.filter.drop(tab); if (this.filter.active()) this.filter.changed(cx);
    bg(cx, async (cx) => { await this.load(tab, cx); this.changes.refresh(tab, cx); this.commits.refresh(tab, cx); });
  }

  toggle(path, cx) {
    const tab = this.tab;
    tab.cur = path; tab.sel = path;
    if (tab.folders.has(path)) {
      for (const f of [...tab.folders]) if (f === path || f.startsWith(path + "/")) { tab.folders.delete(f); tab.entries.delete(f); }
      this.save(); cx.notify();
      return;
    }
    tab.folders.add(path); this.save(); cx.notify();
    bg(cx, async () => {   // fresh listing every time a folder opens
      try {
        tab.entries.set(path, visible(await this.client.listDirectory(`${tab.root}/${path}`)).slice(0, PER_FOLDER));
        if (await this.refreshStatus(tab)) { await this.loadFolders(tab); this.save(); }
        tab.updated = Date.now();
      } catch (e) { tab.error = msg(e); }
    });
  }

  switchTab(root, cx) {
    this.search.stop(); this.filter.clear(cx);
    this.active = root; this.save(); cx.notify();
    bg(cx, async (cx) => {
      for (let i = 0; this.loading && i < 100; i++) await cx.sleep(100);   // let a running refresh finish first
      await this.load(this.tab, cx);
      this.changes.refresh(this.tab, cx); this.commits.refresh(this.tab, cx);
    });
  }

  setView(view, cx) {
    this.view = view; this.save(); cx.notify();
    if (view === "files") cx.timer.after(60, () => this.handle.focus());
  }

  // ---- actions ------------------------------------------------------------------------------

  /** Opens the file popup. spec = {kind: "work" | "base" | "commit", ...}; siblings = the list it came from (for ◀ ▶). */
  openViewer({ tab, path, mark, spec, siblings, index, mode, line, reviewKey }) {
    openOverlay({
      mod: "vdi-fs", kind: "dialog", width: 0.92, height: 0.92,
      props: { view: { root: tab.root, repo: tab.repo ?? null, path, mark: mark ?? null, spec: spec ?? { kind: "work" }, siblings: siblings ?? null, index: index ?? 0, mode: mode ?? null, line: line ?? null, prompts: this.cfg.prompts, winRoot: this.cfg.winRoot, baseRef: this.cfg.baseRef, reviewKey: reviewKey ?? null } },
    });
  }

  copy(text, cx) {
    cx.write_to_clipboard(text);
    this.copied = text; cx.notify();
    cx.timer.after(1500, (cx) => { if (this.copied === text) { this.copied = null; cx.notify(); } });
  }

  close() {
    if (this.overlay) closeOverlay(this.overlay);
    else { const pane = focused()?.pane; if (pane) run("pane.close", { pane }); }
  }

  pin() {
    run("pane.split", { direction: "right", mod: "vdi-fs" });
    closeOverlay(this.overlay);
  }

  /** ↑ ↓ ← → Enter in the Files view. */
  key(e, cx) {
    const tab = this.tab, m = e.modifiers ?? {};
    if (this.settingsOpen || this.view !== "files" || !tab || m.control || m.alt || m.platform || this.filter.active()) return;
    const at = this.order.findIndex((r) => r.path === tab.sel), cur = this.order[at];
    const go = (i) => {
      const r = this.order[Math.max(0, Math.min(this.order.length - 1, i))];
      if (!r) return;
      tab.sel = r.path; tab.cur = r.dir ? r.path : r.parent;
      this.scrollTree.scroll_to_item(this.order.indexOf(r));
    };
    switch (e.key) {
      case "down": go(at + 1); break;
      case "up": go(at < 0 ? 0 : at - 1); break;
      case "right": if (cur?.dir && !tab.folders.has(cur.path)) this.toggle(cur.path, cx); else go(at + 1); break;
      case "left": if (cur?.dir && tab.folders.has(cur.path)) this.toggle(cur.path, cx); else if (cur?.parent) go(this.order.findIndex((r) => r.path === cur.parent)); break;
      case "enter": case "space": if (cur?.dir) this.toggle(cur.path, cx); else if (cur) this.openFile(tab, cur.path, cur.parent); break;
      default: return;
    }
    cx.stop_propagation(); cx.notify();
  }

  openFile(tab, path, parent) {
    tab.cur = parent;
    const mark = tab.marks[`${tab.root}/${path}`];
    this.openViewer({ tab, path, mark, spec: mark ? { kind: "work" } : null });
  }

  // ---- drawing ------------------------------------------------------------------------------

  tint(t, mark) { return mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.ansi3; }

  rows(tab, prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of tab.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, abs = `${tab.root}/${path}`, open = tab.folders.has(path);
      const mark = tab.marks[abs], hot = Boolean(mark) || (entry.dir && tab.dirs.has(abs));
      const color = hot ? this.tint(t, mark ?? "M") : t.foreground;
      this.order.push({ path, dir: entry.dir, parent: prefix });
      out.push(h_flex().id(`vf-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
        .when(tab.sel === path, (el) => el.bg(t.selected))
        .on_click((_e, cx) => { tab.sel = path; this.handle.focus(); if (entry.dir) this.toggle(path, cx); else { this.openFile(tab, path, prefix); cx.notify(); } })
        .child(entry.dir ? svg(`mods/vdi-fs/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/vdi-fs/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(hot ? color : t.muted))
        .child(div().flex_1().min_w(0).truncate().text_color(color).child(entry.name))
        .when(hot, (el) => el.child(div().text_size(11).text_color(color).child(mark ?? "●"))));
      if (entry.dir && open) this.rows(tab, path, depth + 1, out, t);
    }
    return out;
  }

  filesBody(tab, t) {
    this.order = [];
    const problem = this.error || tab.error;
    const tree = v_flex().id("vf-tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scrollTree).p(6).children(this.rows(tab, "", 0, [], t))
      .when(Boolean(problem) || !tab.entries.get("")?.length, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(problem || (this.loading ? "Loading…" : "Empty"))))
      .when(Boolean(tab.limited), (el) => el.child(div().p(8).text_size(11).text_color(t.dim).child("Listing limited to 500 entries per folder and 5,000 total")));
    return v_flex().flex_1().min_h(0).child(this.filter.bar(t)).child(this.filter.active() ? this.filter.list(tab, t) : tree);
  }

  render(cx) {
    const t = theme(), tab = this.tab;
    const labels = rootLabels(this.cfg?.roots ?? []);
    const tabs = h_flex().id("vf-tabs").flex_1().min_w(0).gap(2).items_center();
    for (const [root, other] of this.tabs) {
      const on = root === this.active;
      tabs.child(div().id(`vt-${root}`).flex_1().min_w(0).h(28).px(8).flex().items_center().justify_center().gap(5).rounded(7).cursor_pointer().text_size(12)
        .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { if (!on) this.switchTab(root, cx); })
        .tooltip(root).child(div().truncate().child(labels[root] ?? root)).when(other.dirs.size > 0, (el) => el.child(div().size(6).flex_none().rounded(3).bg(t.ansi3))));
    }
    const top = h_flex().h(40).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
      .child(this.settingsOpen ? div().flex_1().min_w(0).px(8).text_size(13).text_color(t.foreground).child("Settings") : tabs)
      .child(iconButton("vf-settings", "settings", t, (_e, cx) => (this.settingsOpen ? this.settings.hide(cx) : this.settings.open(cx)), "Settings: server, token, folders", this.settingsOpen))
      .child(iconButton("vf-reload", "refresh-cw", t, (_e, cx) => this.reload(cx), `Refresh now (also automatic every ${this.cfg?.pollSeconds ?? 5}s)`, this.loading))
      .when(Boolean(this.overlay), (el) => el.child(iconButton("vf-pin", "pin", t, () => this.pin(), "Pin to the right pane")))
      .child(iconButton("vf-close", "x", t, () => this.close(), "Close"));
    const path = tab ? (tab.cur ? `${tab.root}/${tab.cur}` : tab.root) : "";
    const bar = tab && h_flex().id("vf-path").h(30).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip("Click to copy this folder path").on_click((_e, cx) => this.copy(path, cx))
      .child(svg("mods/vdi-fs/copy.svg").size(13).flex_none().text_color(this.copied === path ? t.ansi2 : t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(this.copied === path ? t.ansi2 : t.muted).child(this.copied === path ? `Copied · ${path}` : path))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(`${this.loading ? "refreshing…" : "updated"} ${clock(tab.updated)}`))
      .when(Boolean(winPath(this.cfg?.winRoot, tab.cur ? `${tab.root}/${tab.cur}` : tab.root)), (el) => el.child(button("vf-win", "Windows", t, (_e, cx) => { cx.stop_propagation(); this.copy(winPath(this.cfg.winRoot, path), cx); }, "Copy this folder's Windows path on the VDI")));
    const down = this.fails > 0 && h_flex().id("vf-down").h(28).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
      .child(div().size(7).flex_none().rounded(4).bg(t.ansi1))
      .child(div().flex_1().min_w(0).truncate().text_color(t.ansi1).tooltip(tab?.error ?? "").child(`Cannot reach the VDI server (VPN on?) · retry in ${Math.max(1, this.wait() - this.ticks)}s`))
      .child(button("vf-retry", "Retry now", t, (_e, cx) => this.reload(cx), "Try again right away"));
    const changes = tab ? Object.keys(tab.marks).length : 0;
    const modes = h_flex().h(34).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
      .child(segmented("vf-view", [{ key: "files", label: "Files" }, { key: "recent", label: "Recent" }, { key: "changes", label: "Changes", badge: changes || null }, { key: "commits", label: "Commits" }, { key: "search", label: "Search" }], this.view, (k, cx) => this.setView(k, cx), t));
    const foot = tab?.repo && h_flex().id("vf-branch").h(28).flex_none().px(10).gap(7).items_center().border_t(1).border_color(t.border).text_size(12)
      .child(svg("mods/vdi-fs/git-branch.svg").size(13).flex_none().text_color(t.accent))
      .child(div().min_w(0).truncate().text_color(t.foreground).tooltip(`${tab.repo} · ${tab.branch}`).child(tab.branch || "(unknown)"))
      .child(div().flex_1())
      .child(div().flex_none().text_size(11).text_color(changes ? t.ansi3 : t.dim).child(changes ? `${changes} change${changes > 1 ? "s" : ""}` : "clean"));
    const body = !tab ? div().p(10).text_size(12).text_color(t.dim).child(this.error || "Loading…")
      : this.view === "recent" ? this.recent.render(tab, t)
      : this.view === "changes" ? this.changes.render(tab, t)
      : this.view === "commits" ? this.commits.render(tab, t, cx)
      : this.view === "search" ? this.search.render(tab, t)
      : this.filesBody(tab, t);
    return v_flex().id("vdi-fs").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .child(top)
      .when(Boolean(down), (el) => el.child(down))
      .when(this.settingsOpen, (el) => el.child(this.settings.render(t, cx)))
      .when(!this.settingsOpen && Boolean(bar), (el) => el.child(bar)).when(!this.settingsOpen, (el) => el.child(modes).child(body)).when(!this.settingsOpen && Boolean(foot), (el) => el.child(foot));
  }
}
