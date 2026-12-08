// Pure helpers for the vdi-fs mod (no herdr imports, so test/lib.test.mjs runs them in node).

/** One letter per git change: A added/untracked, D deleted, U conflict, M anything else. */
export const markOf = (x, y) => (x === "?" || x === "A" ? "A" : x === "D" || y === "D" ? "D" : x === "U" || y === "U" ? "U" : "M");

/** "a/b/c.js" -> ["a", "a/b"] (the folders above a path; "a/b/" counts b itself). */
export function ancestors(path) {
  const parts = path.replace(/\/$/, "").split("/");
  const out = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

/** Status entries -> absolute marks and the set of absolute folders that contain a change.
 *  A collapsed untracked folder ("?? dir/") marks the folder itself. */
export function buildMarks(repo, entries) {
  const marks = {}, dirs = new Set();
  for (const e of entries) {
    const abs = `${repo}/${e.file}`;
    const isDir = abs.endsWith("/");
    const key = isDir ? abs.slice(0, -1) : abs;
    marks[key] = markOf(e.x, e.y);
    if (isDir) dirs.add(key);
    for (const a of ancestors(key.slice(repo.length + 1))) dirs.add(`${repo}/${a}`);
  }
  return { marks, dirs };
}

export const statusSignature = (entries) => entries.map((e) => `${e.x}${e.y} ${e.file}`).sort().join("\n");

/** Offsets (UTF-16) of every case-insensitive match; capped so a one-letter query stays cheap. */
export function findMatches(text, query, limit = 2000) {
  if (!query) return [];
  const hay = text.toLowerCase(), needle = query.toLowerCase(), out = [];
  for (let i = hay.indexOf(needle); i >= 0 && out.length < limit; i = hay.indexOf(needle, i + needle.length)) out.push(i);
  return out;
}

/** Diff lines that contain the query, keeping hunk headers so the result still reads as a diff. */
export function filterDiff(lines, query) {
  if (!query) return lines;
  const q = query.toLowerCase();
  return lines.filter((l) => l.startsWith("@@") || l.toLowerCase().includes(q));
}

export const hex = (c, alpha) => (/^#[0-9a-fA-F]{6}$/.test(c ?? "") ? c + alpha : null);

/** Unified diff of one file -> hunks of side-by-side rows: [{header, rows: [{l, r, ctx?}]}].
 *  l/r are {n, text} or null (a filler cell). A run of "-" lines pairs with the "+" lines after it. */
export function parseUnified(text) {
  const hunks = [];
  let h = null, del = [], add = [], ln = 0, rn = 0;
  const flush = () => {
    for (let i = 0, n = Math.max(del.length, add.length); i < n; i++) h.rows.push({ l: del[i] ?? null, r: add[i] ?? null });
    del = []; add = [];
  };
  for (const line of text.split("\n")) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) { if (h) flush(); h = { header: line, rows: [] }; hunks.push(h); ln = +m[1]; rn = +m[2]; continue; }
    if (!h) continue;
    const c = line[0];
    if (c === "-") del.push({ n: ln++, text: line.slice(1) });
    else if (c === "+") add.push({ n: rn++, text: line.slice(1) });
    else if (c === " ") { flush(); h.rows.push({ l: { n: ln++, text: line.slice(1) }, r: { n: rn++, text: line.slice(1) }, ctx: true }); }
  }
  if (h) flush();
  return hunks;
}

/** A new (untracked) file as one hunk with only the right side filled. */
export function addedFile(text, limit = 4000) {
  const lines = text.split("\n").slice(0, limit);
  return [{ header: `@@ new file · ${lines.length} lines @@`, rows: lines.map((t, i) => ({ l: null, r: { n: i + 1, text: t } })) }];
}

/** Hunks -> flat list of {head} and {l, r, ctx}. With a query, keeps rows where either side matches. */
export function flatRows(hunks, query = "") {
  const q = query.toLowerCase(), out = [];
  for (const h of hunks) {
    const rows = q ? h.rows.filter((r) => r.l?.text.toLowerCase().includes(q) || r.r?.text.toLowerCase().includes(q)) : h.rows;
    if (q && !rows.length) continue;
    out.push({ head: h.header }, ...rows);
  }
  return out;
}

/** Splits text into plain and matching pieces (case-insensitive); `k` numbers the matches in this text. */
export function segments(text, query) {
  if (!query) return [{ text, hit: false, k: -1 }];
  const hay = text.toLowerCase(), needle = query.toLowerCase(), out = [];
  let at = 0, k = 0;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, at)) {
    if (i > at) out.push({ text: text.slice(at, i), hit: false, k: -1 });
    out.push({ text: text.slice(i, i + needle.length), hit: true, k: k++ });
    at = i + needle.length;
  }
  if (at < text.length || !out.length) out.push({ text: text.slice(at), hit: false, k: -1 });
  return out;
}

/** Every match in a list of plain lines: [{row, side: "r", k}] (k = n-th match inside the line). */
export function matchLines(lines, query, cap = 2000) {
  const out = [];
  if (!query) return out;
  for (let row = 0; row < lines.length && out.length < cap; row++) {
    for (const s of segments(lines[row], query)) if (s.hit && out.length < cap) out.push({ row, side: "r", k: s.k });
  }
  return out;
}

/** Every match in split-diff rows (flatRows output), left side before right side of the same row. */
export function matchRows(rows, query, cap = 2000) {
  const out = [];
  if (!query) return out;
  for (let row = 0; row < rows.length && out.length < cap; row++) {
    if (rows[row].head !== undefined) continue;
    for (const side of ["l", "r"]) {
      for (const s of segments(rows[row][side]?.text ?? "", query)) if (s.hit && out.length < cap) out.push({ row, side, k: s.k });
    }
  }
  return out;
}

// ---- local diff (the server's git_diff is cut at 8 KB, so big diffs are computed here) ----------------

/** Myers shortest edit script over two string arrays: [["=", ai, bi] | ["-", ai] | ["+", bi]], or null when too different. */
export function editScript(a, b, maxD = 3000) {
  const N = a.length, M = b.length, max = Math.min(N + M, maxD), off = max + 1;
  const V = new Int32Array(2 * max + 3), trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(V.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && V[off + k - 1] < V[off + k + 1]) ? V[off + k + 1] : V[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && a[x] === b[y]) { x++; y++; }
      V[off + k] = x;
      if (x >= N && y >= M) {
        const out = [];
        let cx = N, cy = M;
        for (let dd = d; dd > 0; dd--) {
          const v = trace[dd], base = off - dd - 1, get = (kk) => v[off + kk - base], kk = cx - cy;
          const prevK = kk === -dd || (kk !== dd && get(kk - 1) < get(kk + 1)) ? kk + 1 : kk - 1;
          const px = get(prevK), py = px - prevK;
          while (cx > px && cy > py) { out.push(["=", cx - 1, cy - 1]); cx--; cy--; }
          out.push(cx === px ? ["+", cy - 1] : ["-", cx - 1]);
          cx = px; cy = py;
        }
        while (cx > 0 && cy > 0) { out.push(["=", cx - 1, cy - 1]); cx--; cy--; }
        return out.reverse();
      }
    }
  }
  return null;
}

const lines = (text) => (text === "" ? [] : text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));

/** Two versions of a file -> hunks in the same shape parseUnified returns ({header, rows}). */
export function diffLines(oldText, newText, context = 3, maxD = 3000) {
  const a = lines(oldText), b = lines(newText);
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const mid = ea > s || eb > s ? editScript(a.slice(s, ea), b.slice(s, eb), maxD) ?? [...Array(ea - s).keys()].map((i) => ["-", i]).concat([...Array(eb - s).keys()].map((i) => ["+", i])) : [];
  const ops = [];
  for (let i = 0; i < s; i++) ops.push({ t: "=", a: i, b: i });
  for (const e of mid) ops.push(e[0] === "=" ? { t: "=", a: s + e[1], b: s + e[2] } : e[0] === "-" ? { t: "-", a: s + e[1] } : { t: "+", b: s + e[1] });
  for (let i = 0; i < a.length - ea; i++) ops.push({ t: "=", a: ea + i, b: eb + i });
  if (!ops.some((o) => o.t !== "=")) return [];
  const sa = [], sb = [];
  let ca = 0, cb = 0;
  for (const o of ops) { sa.push(ca); sb.push(cb); if (o.t !== "+") ca++; if (o.t !== "-") cb++; }
  const hunks = [];
  for (let i = 0; i < ops.length;) {
    if (ops[i].t === "=") { i++; continue; }
    let j = i;
    while (j < ops.length) {
      if (ops[j].t !== "=") { j++; continue; }
      let k = j;
      while (k < ops.length && ops[k].t === "=") k++;
      if (k < ops.length && k - j <= 2 * context) j = k; else break;
    }
    const from = Math.max(0, i - context), to = Math.min(ops.length, j + context), slice = ops.slice(from, to);
    const rows = [];
    let del = [], add = [], ln = sa[from] + 1, rn = sb[from] + 1;
    const flush = () => { for (let q = 0, n = Math.max(del.length, add.length); q < n; q++) rows.push({ l: del[q] ?? null, r: add[q] ?? null }); del = []; add = []; };
    for (const o of slice) {
      if (o.t === "=") { flush(); rows.push({ l: { n: ln++, text: a[o.a] }, r: { n: rn++, text: b[o.b] }, ctx: true }); }
      else if (o.t === "-") del.push({ n: ln++, text: a[o.a] });
      else add.push({ n: rn++, text: b[o.b] });
    }
    flush();
    const oc = slice.filter((o) => o.t !== "+").length, nc = slice.filter((o) => o.t !== "-").length;
    hunks.push({ header: `@@ -${oc ? sa[from] + 1 : sa[from]},${oc} +${nc ? sb[from] + 1 : sb[from]},${nc} @@`, rows });   // like git: a side with no lines names the line before
    i = j;
  }
  return hunks;
}

/** Hunk rows -> one-column rows: {head} | {o, n, text, kind: "ctx" | "del" | "add"}. Removed lines come before added ones. */
export function unifiedRows(hunks) {
  const out = [];
  for (const h of hunks) {
    out.push({ head: h.header });
    let del = [], add = [];
    const flush = () => { out.push(...del, ...add); del = []; add = []; };
    for (const r of h.rows) {
      if (r.ctx) { flush(); out.push({ o: r.l.n, n: r.r.n, text: r.l.text, kind: "ctx" }); }
      else { if (r.l) del.push({ o: r.l.n, n: null, text: r.l.text, kind: "del" }); if (r.r) add.push({ o: null, n: r.r.n, text: r.r.text, kind: "add" }); }
    }
    flush();
  }
  return out;
}

/** The part of two paired lines that differs: [start, endA, endB] after trimming the common prefix and suffix. */
export function wordRange(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return [p, a.length - s, b.length - s];
}

// ---- folded stretches between hunks (click to show more) ----------------------------------------------

/** "@@ -a,oc +c,nc @@" -> {a, oc, c, nc, off}; off = old line - new line for the unchanged lines just before the hunk. */
export function hunkMeta(h) {
  const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/.exec(h.header ?? "");
  if (!m) return null;
  const a = +m[1], oc = m[2] === undefined ? 1 : +m[2], c = +m[3], nc = m[4] === undefined ? 1 : +m[4];
  return { a, oc, c, nc, off: (oc === 0 ? a + 1 : a) - (nc === 0 ? c + 1 : c) };
}

/** Unchanged stretches around the hunks, in new-side line numbers: [{k, lo, hi, off}] (k = the hunk it sits before;
 *  hi is null while the length of the new file is unknown). Empty when a header cannot be read. */
export function gapList(hunks, total) {
  const metas = hunks.map(hunkMeta);
  if (!metas.length || metas.some((m) => !m)) return [];
  const first = (m) => (m.nc === 0 ? m.c + 1 : m.c), last = (m) => (m.nc === 0 ? m.c : m.c + m.nc - 1), out = [];
  for (let k = 0; k <= hunks.length; k++) {
    const end = k === hunks.length, m = end ? metas[k - 1] : metas[k];
    const lo = k === 0 ? 1 : last(metas[k - 1]) + 1, hi = end ? total : first(m) - 1;
    if (hi !== null && hi < lo) continue;
    out.push({ k, lo, hi, off: end ? m.off + m.oc - m.nc : m.off });
  }
  return out;
}

/** Split rows and unified rows with the revealed parts of each gap filled in. reveal: Map(k -> {top, bottom}) = lines shown
 *  from the start / the end of the gap. A gap that is not fully shown becomes one {gap: {k, rest}} row (rest null = unknown). */
export function expandRows(hunks, hsplit, huni, gaps, lines, reveal) {
  const at = new Map(gaps.map((g) => [g.k, g])), rows = [], urows = [];
  const emit = (k) => {
    const g = at.get(k);
    if (!g) return;
    if (g.hi === null || !lines) { const row = { gap: { k, rest: g.hi === null ? null : g.hi - g.lo + 1 } }; rows.push(row); urows.push(row); return; }
    const st = reveal.get(k) ?? { top: 0, bottom: 0 }, size = g.hi - g.lo + 1, top = Math.min(st.top, size), bottom = Math.min(st.bottom, size - top), rest = size - top - bottom;
    const put = (from, to) => { for (let n = from; n <= to; n++) { const text = lines[n - 1] ?? ""; rows.push({ l: { n: n + g.off, text }, r: { n, text }, ctx: true }); urows.push({ o: n + g.off, n, text, kind: "ctx" }); } };
    put(g.lo, g.lo + top - 1);
    if (rest > 0) { const row = { gap: { k, rest } }; rows.push(row); urows.push(row); }
    put(g.hi - bottom + 1, g.hi);
  };
  for (let k = 0; k < hunks.length; k++) { emit(k); rows.push(...hsplit[k]); urows.push(...huni[k]); }
  emit(hunks.length);
  return { rows, urows };
}

// ---- server output parsers ---------------------------------------------------------------------------

export const isTruncated = (text) => text.includes("[output truncated at");

/** Files named by "diff --git" headers (a header cut off by truncation is dropped): [{path, mark}]. */
export function diffFileList(text) {
  const rows = text.split("\n"), out = [];
  for (let i = 0; i < rows.length; i++) {
    const m = /^diff --git a\/(.+) b\/(.+)$/.exec(rows[i]);
    if (!m) continue;
    let mark = "M", complete = false;
    for (let j = i + 1; j < rows.length && !rows[j].startsWith("diff --git"); j++) {
      if (rows[j].startsWith("new file mode")) mark = "A";
      else if (rows[j].startsWith("deleted file mode")) mark = "D";
      if (/^(index |similarity |Binary |--- |\+\+\+ |new file|deleted file|old mode)/.test(rows[j])) complete = true;
    }
    if (complete) out.push({ path: m[2], mark });
  }
  return out;
}

/** "sha (refs) subject" lines -> [{sha, refs, subject}]. */
export function parseLog(text) {
  return text.split("\n").map((l) => /^([0-9a-f]{7,40}) (?:\(([^)]*)\) )?(.*)$/.exec(l)).filter(Boolean).map((m) => ({ sha: m[1], refs: m[2] ?? "", subject: m[3] }));
}

/** search_files output -> {paths, capped}. */
export function parseSearchFiles(text) {
  const rows = text.split("\n").filter((l) => l.trim());
  const capped = rows.some((l) => /^\[results capped/.test(l));
  return { paths: rows.filter((l) => !l.startsWith("[")), capped };
}

export const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---- "ask the agent" prompts (copied to the clipboard; only paths and line numbers, never code) --------

export const DEFAULT_PROMPTS = {
  ref: "{ref}",
  explain: "/explain-logic {ref} 이 코드의 목적과 동작, 영향 범위를 근거와 함께 설명해줘",
  usage: "/trace-flow {ref} 여기서 쓰는 심볼·메서드를 어디서 호출·사용하는지, 바꾸면 영향 범위가 어디까지인지 정리해줘",
  change: "/explain-logic {ref} {what}의 의도와 영향 범위를 설명해줘",
};

/** {ref} = root/path:line or root/path:from-to, {path}, {line}, {what} = a short description of the change. */
export function renderPrompt(template, { path, from, to, what = "이 변경" }) {
  const range = from ? (to && to !== from ? `${from}-${to}` : `${from}`) : "";
  return template.replaceAll("{ref}", range ? `${path}:${range}` : path).replaceAll("{path}", path).replaceAll("{line}", range).replaceAll("{what}", what);
}

/** Case-insensitive "contains" glob for search_files: every letter becomes [xX]; glob metacharacters are escaped. */
export const globContains = (q) => `*${[...q.trim()].map((c) => (/[a-z]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : /[*?[\]{}\\]/.test(c) ? `[${c}]` : c)).join("")}*`;

/** A request error in words a teammate can act on. Unknown errors pass through unchanged. */
export function explainError(message) {
  const m = String(message ?? "");
  if (/curl failed \((6|7)\)/.test(m)) return `Cannot reach the VDI server (${m}). Is the VPN on and the URL right?`;
  if (/curl failed \(28\)|timed out/i.test(m)) return `The VDI server did not answer in time (${m}). Try refresh; check the VPN.`;
  if (/HTTP 40[13]/.test(m)) return `The server refused the token (${m}). Check the token (Keychain item, VDI_FS_TOKEN or tokenCommand).`;
  if (/HTTP 404/.test(m)) return `The server has no such URL (${m}). The URL should end with /mcp.`;
  if (/HTTP 5\d\d/.test(m)) return `The VDI server reported an error (${m}). Try again in a moment.`;
  if (/PATH_(NOT_FOUND|DENIED)/.test(m)) return `${m} · the server shows only the folders it allows. Check the folder list in Settings; a folder missing there must be added to the server's allowed roots by its owner.`;
  if (/outside|not allowed|sandbox|denied|no such|not found|does not exist/i.test(m)) return `${m} · check the folder list in Settings (paths inside the VDI sandbox).`;
  return m;
}

/** Outline lines of the server's get_code_outline: "L  14  [class]  public partial class X". -> [{line, kind, text}] */
export function parseOutline(text) {
  const out = [];
  for (const raw of String(text).split("\n")) {
    const m = /^L\s+(\d+)\s+\[([^\]]+)\]\s*(.*)$/.exec(raw);
    if (m) out.push({ line: Number(m[1]), kind: m[2], text: m[3].trim() });
  }
  return out;
}

/** Tab titles for folder paths: the last segment when that is unique, else the whole path. */
export function rootLabels(roots) {
  const last = (p) => p.slice(p.lastIndexOf("/") + 1);
  return Object.fromEntries(roots.map((p) => [p, roots.filter((q) => last(q) === last(p)).length > 1 ? p : last(p)]));
}

/** Newest-first list of paths without duplicates, capped. */
export const touchRecent = (list = [], path, max = 30) => [path, ...list.filter((p) => p !== path)].slice(0, max);
/** Adds the path, or removes it when it is already there. */
export const togglePin = (list = [], path) => (list.includes(path) ? list.filter((p) => p !== path) : [...list, path]);

/** The Windows path of a sandbox path, given where the server's sandbox root sits on the VDI (e.g. "D:\\"). "" when winRoot is unset or not a drive / UNC path. */
export function winPath(winRoot, rel) {
  const base = String(winRoot ?? "").trim().replace(/[\\/]+$/, "");
  if (!/^([A-Za-z]:|\\\\[^\\/]+[\\/][^\\/]+)/.test(base)) return "";
  const tail = String(rel ?? "").replace(/^\/+|\/+$/g, "").replace(/\//g, "\\");
  return tail ? `${base.replace(/\//g, "\\")}\\${tail}` : `${base.replace(/\//g, "\\")}\\`;
}

/** Errors that mean "the server is not reachable" (as opposed to a refused token or a bad path). */
export const isConnectionError = (message) => /curl failed|timed out|did not answer|HTTP 5\d\d/i.test(String(message ?? ""));

/** Seconds until the next poll: doubles with every failed try (5, 10, 20, 40 ...), at most 60. */
export const pollDelay = (base, fails) => Math.min(60, Math.max(base, base * 2 ** Math.min(fails, 4)));
