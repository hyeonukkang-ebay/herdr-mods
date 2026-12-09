// Render smoke test: runs tree.js / viewer.js against stub gpui modules and a fake client (no VDI, no window).
// It cannot prove the pixels, only that every view and handler runs without throwing. Run: node test/smoke.mjs
import { mkdtempSync, cpSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url)), work = mkdtempSync(join(tmpdir(), "vfs-smoke-"));
for (const f of readdirSync(join(here, ".."))) if (f.endsWith(".js")) cpSync(join(here, "..", f), join(work, f));
const stub = (name, src) => { const d = join(work, "node_modules", name); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "package.json"), '{"type":"module","main":"index.js"}'); writeFileSync(join(d, "index.js"), src); };
const builder = `
const MARK = Symbol("el");
export const calls = { scroll: [], children: 0 };
const state = globalThis.__listState ??= { inList: false };
const FORBIDDEN = new Set(["on_click", "on_mouse_down", "on_key_down", "tooltip", "hover", "on_hover", "track_focus"]);
const el = () => { const p = new Proxy(function () {}, { get(_, k) {
  if (k === MARK) return true; if (k === "then") return undefined;
  if (state.inList && FORBIDDEN.has(k)) throw new Error(String(k) + " cannot be registered from a virtual list item renderer");
  if (k === "when") return (c, f) => { if (c) f(p); return p; };
  if (k === "children") return (a) => { calls.children += a.length; return p; };
  return () => p; } }); return p; };
export const make = el;
export const vlist = (id, n, h, key, render) => { state.inList = true; let rows; try { rows = render({ start: 0, end: Math.min(n, 80) }); } finally { state.inList = false; } calls.rows = (calls.rows ?? 0) + rows.length; return el(); };
`;
stub("gpui-kit", `${builder}\nexport const div = make, svg = make; export class View {}`);
stub("gpui-base", `${builder}
export const v_flex = make, h_flex = make, Editor = { new: make }, TextView = { markdown: make }, Input = { new: make }, Scrollbar = { vertical: make };
export const EditorState = { new: (o) => ({ o, release() {}, selected_range: () => ({ start: 0, end: 5 }) }) };
export const InputState = { new: () => { let v = ""; return { on() {}, value: () => v, set_value(x) { v = x; }, set_masked() {} }; } };
export const v_virtual_list = vlist;
export const VirtualListScrollHandle = { new: () => ({ scroll_to_item: (i) => calls.scroll.push(i), offset: () => ({ x: 0, y: 0 }) }) };
export const ScrollHandle = { new: () => ({ scroll_to_item: (i) => calls.scroll.push(i) }) };`);
stub("herdr", `
const store = {};
export const opened = [];
export const files = {};
export const exec = async () => ({ stdout: "", stderr: "", code: 1 }), readTextFile = async (p) => files[p] ?? null, writeTextFile = async (p, text, expected) => { if ((files[p] ?? null) !== expected) throw new Error("stale"); files[p] = text; }, appHome = () => "/tmp/h";
export const theme = () => new Proxy({}, { get: () => "#aabbcc" }), settings = () => ({ font_size: 13, font_family: "m" }), checking = () => true;
export const shared = (k) => store[k], setShared = (k, v) => { store[k] = v; }, props = () => globalThis.__props, run = () => {}, focused = () => null;
export const closeOverlay = () => { opened.push("closed"); }, openOverlay = (o) => { opened.push(o); }, window = () => ({ visible: true, active: true });`);

const cx = { clip: [], notify() {}, spawn(fn) { return fn(cx); }, timer: { after() {}, every() {} }, write_to_clipboard(t) { cx.clip.push(t); }, focus_handle: () => ({ focus() {} }), stop_propagation() {}, sleep: async () => {} };
const load = (f) => import(pathToFileURL(join(work, f)).href);
const old = "a\nb\nconst x = 1;\nd\ne\n", cur = "a\nb\nconst x = 2;\nd\ne\nf\n";
const client = {
  gitShow: async (_r, _f, ref) => { if (ref === "HEAD" || ref.endsWith("^1") || ref === "origin/master") return old; if (ref === "bad") throw new Error("x"); return cur; },
  readFile: async () => cur,
  gitDiff: async () => "@@ -1,2 +1,2 @@\n a\n-b\n+B\n[output truncated at 8192 bytes]",
};
const view = (extra) => ({ root: "Qoo10DevJP", repo: "Qoo10DevJP", path: "Front/a.cs", mark: "M", spec: { kind: "work" }, siblings: [{ path: "Front/a.cs", mark: "M" }, { path: "Front/b.cs", mark: "A" }], index: 0, ...extra });

const { winPath } = await load("lib.js"), { ViewerPart } = await load("viewer.js"), herdr = await load("node_modules/herdr/index.js");
async function viewer(v, c = client) {
  globalThis.__props = { view: v, overlay: 1 };
  const p = new ViewerPart(); p.init(cx);
  const draw = p.render.bind(p); p.render = (c) => { const o = draw(c); assert.equal(p.renderError, undefined, p.renderError); return o; }; p.client = c; await p.show(p.mode, cx); p.render(cx); return p;
}

let p = await viewer(view());
assert.equal(p.mode, "split"); assert.ok(p.lists.rows.length > 3, "split rows");
assert.ok(p.lists.rows.some((r) => r.l?.w), "word range marked");
p.render(cx);
await p.show("unified", cx); p.layout = "unified"; p.render(cx);
p.hunk(1); p.hunk(-1); p.togglePick(3, cx); p.togglePick(5, cx); assert.deepEqual(p.pick, { from: 3, to: 5 });
p.ask("explain", "explain prompt", cx); assert.match(cx.clip.at(-1), /Qoo10DevJP\/Front\/a\.cs:3-5/);
p.ask("change", "c", cx); assert.match(cx.clip.at(-1), /이 변경/);
p.copy(p.refText(), "path:line", cx); assert.equal(cx.clip.at(-1), "Qoo10DevJP/Front/a.cs:3-5");
p.query = "const"; p.runSearch(); assert.ok(p.matches.length >= 1, "search matches"); p.step(1); p.render(cx);
p.query = ""; p.runSearch();
assert.ok(p.drag(), "unified diff is drag-selectable"); const u1 = p.buildUnified(); assert.ok(u1.ranges.some((r) => r[2] === "add") && u1.md.startsWith("```"), "change ranges"); assert.equal(p.buildUnified(), u1, "cached");
for (const [a, b, k] of u1.ranges) if (k === "add" || k === "del") assert.ok(u1.md.slice(a, b).split("\n").every((l) => l[0] === (k === "add" ? "+" : "-")), "range covers only its lines");
p.query = "const"; const u2 = p.buildUnified(); for (const [a, b] of u2.hits) assert.equal(u2.md.slice(a, b).toLowerCase(), "const"); p.query = "";
{ const rows = p.lists.urows, i = rows.findIndex((r) => r.kind === "add"), a = u1.starts[i];
  p.buildUnified(); p.select({ text: "x", range: { start: a, end: u1.ends[i] } }, cx);
  assert.deepEqual(p.range(), { from: rows[i].n, to: rows[i].n }, "selection gives its line"); assert.equal(p.codeOnly(), rows[i].text, "signs are dropped"); assert.match(p.refText(), new RegExp(`:${rows[i].n}$`));
  p.select({ text: "x", range: { start: a + 3, end: u1.ends[i] } }, cx); assert.equal(p.codeOnly(), rows[i].text.slice(2), "a mid-line start keeps its text"); p.render(cx);
  p.select(null, cx); assert.equal(p.range(), p.pick); }
p.selectText = true; p.syncText(); assert.equal(p.kind(), "text"); assert.match(p.textCode.o.value, /^@@|\n[-+ ]/); p.render(cx);
p.query = "const"; p.runSearch(); assert.equal(p.matches.length, 0, "no search in text view"); p.query = ""; p.runSearch();
p.selectText = false; p.syncText(); assert.equal(p.kind(), "unified"); p.render(cx);
p.go(1, cx); await new Promise((r) => setTimeout(r, 5)); assert.equal(p.path, "Front/b.cs"); p.render(cx);
p.key({ key: "left", modifiers: { alt: true } }, cx); assert.equal(p.path, "Front/a.cs");
await p.show("file", cx); p.render(cx); assert.equal(p.kind(), "editor"); p.pick = null;
assert.deepEqual(p.range(), { from: 1, to: 3 }); p.forceLines = true; p.render(cx);

p = await viewer(view({ spec: { kind: "commit", sha: "abcdef1234" }, siblings: null }));
assert.ok(p.diff, "commit diff"); p.ask("change", "c", cx); assert.match(cx.clip.at(-1), /abcdef1/);
p = await viewer(view({ spec: { kind: "base", ref: "origin/master" }, mark: "M" }), { ...client, gitShow: async (_r, _f, ref) => (ref === "HEAD" ? cur : old) });
assert.ok(p.diff && p.warns.diff, "base fallback when git_diff is cut");
p = await viewer(view({ mark: null, mode: "file", line: 3 }));
assert.equal(p.kind(), "lines"); assert.deepEqual(p.pick, { from: 3, to: 3 });
p = await viewer(view({ mark: "A" })); assert.ok(p.diff, "added file diff"); p.render(cx);
p = await viewer(view({ mark: "D" })); assert.ok(p.diff, "deleted file diff");
p = await viewer(view({ repo: null, root: "NoGit" })); assert.match(p.notes.diff, /not in a git/);

// reopening a file is served from memory; reload goes to the server again
let calls = 0;
const counting = { ...client, readFile: async (...a) => { calls++; return client.readFile(...a); } };
const cv = () => view({ path: "Front/cache.cs", siblings: null });
p = await viewer(cv(), counting); const first = calls; assert.ok(first >= 1);
let again = new ViewerPart(); globalThis.__props = { view: cv(), overlay: 1 }; again.init(cx); again.client = counting;
assert.equal(again.fromCache("diff"), true, "diff cached"); assert.ok(again.diff && again.at.diff, "restored synchronously");
await again.show(again.mode, cx); assert.equal(calls, first, "no server call on reopen");
again.reload(cx); await new Promise((r) => setTimeout(r, 5)); assert.ok(calls > first, "reload refetches"); again.render(cx);
const { cacheDrop } = await load("cache.js"); cacheDrop("Qoo10DevJP\0work\0");
again = new ViewerPart(); again.init(cx); assert.equal(again.fromCache("diff"), false, "dropped entries are gone");

// folded stretches: a click shows 20 more lines, "Expand all" shows everything, "Collapse" folds again
const big = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`), bigNew = big.map((l, i) => (i === 4 || i === 49 ? l + " changed" : l));
const gapClient = { ...client, gitShow: async () => big.join("\n") + "\n", readFile: async () => bigNew.join("\n") + "\n" };
p = await viewer(view({ path: "Front/gap.cs", siblings: null }), gapClient);
const gaps = () => p.lists.rows.filter((r) => r.gap);
assert.ok(gaps().length >= 2, "folded gaps shown"); const before = p.lists.rows.length;
p.expand(1, cx); assert.ok(p.lists.rows.length > before, "click shows more lines"); p.render(cx);
p.toggleFolds(cx); assert.equal(gaps().length, 0, "expand all"); assert.equal(p.lists.rows.filter((r) => r.r).length, 60); p.render(cx);
p.toggleFolds(cx); assert.ok(gaps().length >= 2, "collapse"); p.hunk(1); p.render(cx); assert.deepEqual(p.curHunk(p.lists.rows, p.lists.heads.split)[0], p.lists.heads.split[0]);
// a diff computed by the server has no new-file text: it is fetched on the first expand
const serverDiff = "@@ -2,5 +2,5 @@\n a\n b\n-c\n+C\n d\n e\n@@ -40,5 +40,5 @@\n a\n b\n-c\n+C\n d\n e";
let shows = 0; const baseClient = { ...client, gitDiff: async () => serverDiff, gitShow: async () => { shows++; return big.join("\n") + "\n"; } };
p = await viewer(view({ path: "Front/srv.cs", spec: { kind: "base", ref: "origin/master" }, siblings: null }), baseClient);
assert.equal(p.diff.curLines, null); p.expand(1, cx); await new Promise((r) => setTimeout(r, 5));
assert.ok(shows >= 1 && p.diff.curLines.length === 60, "lines fetched on demand"); assert.ok(p.folds.get(1), "then expanded"); p.render(cx);

// ◀ ▶ neighbours are loaded in the background; opened files are marked reviewed
const { cacheGet, cacheKey } = await load("cache.js");
const sib = [{ path: "S/a.cs", mark: "M" }, { path: "S/b.cs", mark: "M" }, { path: "S/c.cs", mark: "M" }];
p = await viewer(view({ path: "S/a.cs", siblings: sib, index: 0, reviewKey: "Qoo10DevJP|work|master" }));
await new Promise((r) => setTimeout(r, 20));
assert.ok(cacheGet(cacheKey("Qoo10DevJP", { kind: "work" }, "S/b.cs", "M", "diff")), "next file prefetched");
p.markSeen(); assert.deepEqual((await load("node_modules/herdr/index.js")).shared("vdi-fs.reviewed")["Qoo10DevJP|work|master"], ["S/a.cs"]);
p.go(1, cx); assert.ok(p.diff, "prefetched file shows without waiting"); p.render(cx);

// outline: the button follows file type and version; a click on a symbol shows that line picked
const outlineClient = { ...client, codeOutline: async () => [{ line: 14, kind: "class", text: "public class A" }, { line: 18, kind: "method", text: "void Go()" }] };
p = await viewer(view({ path: "Front/o.cs", siblings: null }), outlineClient);
assert.equal(p.canOutline(), true); p.toggleOutline(cx); await new Promise((r) => setTimeout(r, 5));
assert.equal(p.outline.items.length, 2); p.render(cx);
p.query = "go"; p.render(cx); p.query = "";
p.jump(18, cx); assert.deepEqual(p.pick, { from: 18, to: 18 }); assert.equal(p.mode, "file"); assert.equal(p.outline.open, false); p.render(cx);
p.toggleOutline(cx); assert.equal(p.outline.open, true, "second click reopens the loaded outline");
p = await viewer(view({ path: "Front/o.cs", spec: { kind: "commit", sha: "abcdef1234" }, siblings: null })); assert.equal(p.canOutline(), false, "no outline for a commit's version");
p = await viewer(view({ path: "Front/x.config", siblings: null })); assert.equal(p.canOutline(), false, "no outline for unsupported types");
p = await viewer(view({ path: "Front/o.cs", siblings: null }), { ...outlineClient, codeOutline: async () => { throw new Error("HTTP 401"); } });
p.toggleOutline(cx); await new Promise((r) => setTimeout(r, 5)); assert.match(p.outline.error, /refused the token/); p.render(cx);

// pins and recent: paths only, per root
const sharedState = (await load("node_modules/herdr/index.js")).shared;
p = await viewer(view({ path: "Front/p.cs", siblings: null }), outlineClient);
p.remember(); p.togglePinned(cx); p.render(cx);
const mk = sharedState("vdi-fs.marks").Qoo10DevJP; assert.deepEqual(mk.pins, ["Front/p.cs"]); assert.equal(mk.recent[0], "Front/p.cs", "newest first"); assert.equal(new Set(mk.recent).size, mk.recent.length, "no duplicates"); assert.equal(p.pinned(), true);
p.togglePinned(cx); assert.equal(p.pinned(), false);

const { TreePart } = await load("tree.js");
globalThis.__props = {};
const tp = new TreePart(); tp.init(cx);
tp.cfg = { pollSeconds: 5, baseRef: "origin/master", prompts: {}, grepExclude: [], roots: ["R"] }; tp.client = { ...client, grepStart: async () => "x", searchFiles: async () => ({ paths: [], capped: false }), gitLog: async () => [] };
tp.tabs.set("R", { root: "R", entries: new Map([["", [{ name: "src", dir: true }, { name: "a.cs", dir: false }]], ["src", [{ name: "b.cs", dir: false }]]]), folders: new Set(["src"]), marks: { "R/a.cs": "M" }, dirs: new Set(["R/src"]), repo: "R", branch: "master", sig: "", autoOpened: true, cur: "", sel: "", updated: 1, error: null });
tp.active = "R";
for (const v of ["files", "recent", "changes", "commits", "search"]) { tp.setView(v, cx); tp.render(cx); }
const { updateMarks } = await load("ui.js");
updateMarks("R", () => ({ pins: ["src/b.cs"], recent: ["a.cs", "src/b.cs", "gone.cs"] }));
tp.setView("recent", cx); tp.render(cx); tp.recent.open(tp.tab, ["src/b.cs", "a.cs"], 1);
assert.equal(herdr.opened.at(-1).props.view.path, "a.cs"); assert.equal(herdr.opened.at(-1).props.view.siblings.length, 2); assert.equal(herdr.opened.at(-1).props.view.index, 1);
tp.setView("files", cx);
tp.setView("files", cx); tp.render(cx);
for (const k of ["down", "down", "right", "left", "up", "enter"]) { tp.key({ key: k, modifiers: {} }, cx); tp.render(cx); }
tp.openFile(tp.tab, "a.cs", ""); const last = herdr.opened.at(-1);
assert.equal(last.props.view.path, "a.cs"); assert.deepEqual(last.props.view.spec, { kind: "work" });
// settings screen: form fills from the config, folders can be added / moved / removed, Save writes vdi-fs.json and keeps other keys
const hs = await load("node_modules/herdr/index.js");
hs.files["/tmp/h/vdi-fs.json"] = JSON.stringify({ url: "http://old/mcp", roots: ["A"], prompts: { explain: "keep me" } });
tp.cfg = { url: "http://old/mcp", urlFromEnv: false, roots: ["A"], pollSeconds: 5, baseRef: "origin/master", missing: [], tokenCmd: "x" };
tp.settings.open(cx); assert.equal(tp.settingsOpen, true); assert.equal(tp.settings.url.value(), "http://old/mcp"); tp.render(cx);
tp.settings.addRoot("B/Sub/"); tp.settings.addRoot("A"); assert.deepEqual(tp.settings.roots, ["A", "B/Sub"]); assert.match(tp.settings.status.text, /already/);
tp.settings.addRoot("../x"); assert.match(tp.settings.status.text, /Not a folder/); assert.equal(tp.settings.roots.length, 2);
tp.settings.move(1, -1, cx); assert.deepEqual(tp.settings.roots, ["B/Sub", "A"]); tp.settings.picker = { path: "B", entries: [{ name: "Sub", dir: true }], error: null }; tp.render(cx);
tp.settings.url.set_value("http://new/mcp"); tp.settings.poll.set_value("9");
tp.boot = async () => { tp.error = null; };   // boot has its own tests; here only the written file matters
tp.settings.save(cx); await new Promise((r) => setTimeout(r, 10));
assert.deepEqual(JSON.parse(hs.files["/tmp/h/vdi-fs.json"]), { url: "http://new/mcp", roots: ["B/Sub", "A"], prompts: { explain: "keep me" }, pollSeconds: 9 });
assert.equal(tp.settingsOpen, false, "closes after a good save");
tp.settings.open(cx); tp.settings.poll.set_value("1"); tp.settings.save(cx); await new Promise((r) => setTimeout(r, 10));
assert.match(tp.settings.status.text, /3 or more/); assert.equal(tp.settingsOpen, true, "stays open on a bad value");
tp.settings.poll.set_value(""); tp.settings.roots = []; tp.settings.save(cx); await new Promise((r) => setTimeout(r, 10)); assert.match(tp.settings.status.text, /at least one folder/);
tp.settings.open(cx); tp.settings.roots = ["A"]; tp.settings.status = { kind: "busy", text: "Saving…" }; const fileBefore = hs.files["/tmp/h/vdi-fs.json"]; tp.settings.url.set_value("http://other/mcp");
tp.settings.save(cx); await new Promise((r) => setTimeout(r, 10)); assert.equal(hs.files["/tmp/h/vdi-fs.json"], fileBefore, "no second save while one is running"); tp.settings.status = null;
tp.settings.hide(cx); tp.settings.open(cx); assert.equal(tp.settings.url.value(), "http://other/mcp", "hiding keeps the draft"); tp.settings.close(cx); tp.settings.open(cx); assert.notEqual(tp.settings.url.value(), "http://other/mcp", "Close drops it");
tp.settings.token.set_value("abc"); tp.cfg = { ...tp.cfg, hasTokenCommand: true, tokenCmd: "op read x" }; tp.settings.saveToken(cx); await new Promise((r) => setTimeout(r, 10));
assert.match(tp.settings.status.text, /own tokenCommand/, "a custom tokenCommand is not replaced"); tp.settings.token.set_value("");
for (const auth of ["checking", "valid", "rejected", "unreachable", "missing", "unknown"]) { tp.settings.auth = auth; tp.settings.expiry = auth === "valid" ? Math.floor(Date.now() / 1000) + 5 * 864e5 : null; tp.settings.changing = false; tp.render(cx); }
tp.settings.auth = "valid"; tp.settings.changing = true; tp.render(cx); tp.settings.expiry = Math.floor(Date.now() / 1000) - 864e5; tp.render(cx); tp.settings.changing = false; tp.settings.auth = "unknown";
const keep = tp.client; tp.client = null; tp.settings.close(cx); assert.equal(tp.settingsOpen, true, "cannot leave Settings while there is no working client"); tp.client = keep; tp.settings.close(cx); assert.equal(tp.settingsOpen, false);
tp.key({ key: "down", modifiers: {} }, cx);

// editing a folder path in Settings keeps its place
tp.settings.open(cx); tp.settings.client = () => ({ listDirectory: async () => [] }); tp.settings.roots = ["A", "B/Sub", "C"]; tp.settings.edit(1, cx); assert.equal(tp.settings.manual.value(), "B/Sub"); tp.render(cx);
tp.settings.manual.set_value("B/Other"); tp.settings.addManual(cx); await new Promise((r) => setTimeout(r, 10));
assert.deepEqual(tp.settings.roots, ["A", "B/Other", "C"]); assert.equal(tp.settings.editing, null);
tp.settings.edit(0, cx); tp.settings.manual.set_value("C"); tp.settings.addManual(cx); await new Promise((r) => setTimeout(r, 10));
assert.deepEqual(tp.settings.roots, ["A", "B/Other", "C"], "a path that is already a tab is refused"); assert.match(tp.settings.status.text, /already/); tp.settings.editing = null; tp.settings.manual.set_value(""); delete tp.settings.client; tp.settings.close(cx);
// a folder outside the server's allowed list is explained with that list
tp.settings.open(cx); tp.settings.client = () => ({ listDirectory: async (p) => { if (p === ".") return [{ name: "__JOB", dir: true }, { name: "Qoo10DevJP", dir: true }]; throw new Error("PATH_NOT_FOUND: path not found: " + p); } });
tp.settings.manual.set_value("__DEPLOY_GIT"); tp.settings.addManual(cx); await new Promise((r) => setTimeout(r, 10));
assert.match(tp.settings.status.text, /not in the folders this server allows\. Allowed: __JOB, Qoo10DevJP\. .*server owner/);
tp.settings.manual.set_value("Qoo10DevJP/Nope"); tp.settings.addManual(cx); await new Promise((r) => setTimeout(r, 10));
assert.match(tp.settings.status.text, /not found inside Qoo10DevJP/); tp.settings.manual.set_value(""); delete tp.settings.client; tp.settings.close(cx);
// Windows path button (viewer) and the connection bar (tree)
p = await viewer(view({ winRoot: "D:\\" })); p.render(cx); p.copy(winPath(p.winRoot, p.full()), "Windows path", cx);
assert.equal(cx.clip.at(-1), "D:\\" + p.full().replace(/\//g, "\\"), "Windows path is copied");
tp.cfg = { ...tp.cfg, winRoot: "D:\\", pollSeconds: 5 }; tp.render(cx);
tp.client = { ...tp.client }; tp.fails = 0; tp.seen(new Error("curl failed (7)")); tp.seen(new Error("curl failed (7)")); assert.equal(tp.fails, 2); assert.equal(tp.wait(), 20); tp.render(cx);
tp.seen(new Error("HTTP 401")); assert.equal(tp.fails, 0, "a refused token still means the server answered"); tp.seen(new Error("curl failed (28)")); tp.seen(null); assert.equal(tp.fails, 0); assert.equal(tp.wait(), 5); tp.render(cx);
console.log("smoke ok · rows rendered:", (await load("node_modules/gpui-base/index.js")).calls?.rows);
