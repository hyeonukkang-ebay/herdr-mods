// node test/lib.test.mjs — no network, no company data.
import assert from "node:assert/strict";
import { ancestors, buildMarks, findMatches, filterDiff, markOf, statusSignature, explainError, parseOutline, touchRecent, togglePin, rootLabels } from "../lib.js";

assert.deepEqual(ancestors("a/b/c.js"), ["a", "a/b"]);
assert.deepEqual(ancestors("top.js"), []);
assert.deepEqual(ancestors("new/dir/"), ["new"]);
assert.equal(markOf("?", "?"), "A"); assert.equal(markOf(" ", "D"), "D"); assert.equal(markOf(" ", "M"), "M"); assert.equal(markOf("U", "U"), "U");
const { marks, dirs } = buildMarks("R", [{ x: " ", y: "M", file: "a/b/c.js" }, { x: "?", y: "?", file: "n/d/" }]);
assert.equal(marks["R/a/b/c.js"], "M"); assert.equal(marks["R/n/d"], "A");
assert.ok(dirs.has("R/a") && dirs.has("R/a/b") && dirs.has("R/n") && dirs.has("R/n/d"));
assert.equal(statusSignature([{ x: "A", y: " ", file: "z" }, { x: "M", y: " ", file: "a" }]), "A  z\nM  a");
assert.deepEqual(findMatches("Foo foo FOO", "foo"), [0, 4, 8]);
assert.deepEqual(findMatches("abc", ""), []);
assert.deepEqual(filterDiff(["@@ -1 +1 @@", "-old x", "+new", " ctx x"], "x"), ["@@ -1 +1 @@", "-old x", " ctx x"]);
console.log("lib ok");

import { parseUnified, addedFile, flatRows } from "../lib.js";
const d = ["diff --git a/f b/f", "index 1..2 100644", "--- a/f", "+++ b/f", "@@ -3,4 +3,5 @@ ctx", " keep", "-old1", "-old2", "+new1", "+new2", "+new3", " tail", "\\ No newline at end of file", ""].join("\n");
const hs = parseUnified(d);
assert.equal(hs.length, 1);
const rows = hs[0].rows;
assert.equal(rows.length, 5); // keep, 2 paired, 1 added only, tail
assert.deepEqual(rows[0].l, { n: 3, text: "keep" }); assert.deepEqual(rows[0].r, { n: 3, text: "keep" });
assert.deepEqual(rows[1].l, { n: 4, text: "old1" }); assert.deepEqual(rows[1].r, { n: 4, text: "new1" });
assert.equal(rows[3].l, null); assert.deepEqual(rows[3].r, { n: 6, text: "new3" });
assert.deepEqual(rows[4].l, { n: 6, text: "tail" }); assert.deepEqual(rows[4].r, { n: 7, text: "tail" });
assert.equal(addedFile("a\nb").at(0).rows.length, 2);
assert.equal(flatRows(hs, "").length, 6);
assert.equal(flatRows(hs, "new3").length, 2);
assert.equal(flatRows(hs, "zzz").length, 0);
console.log("diff ok");

import { segments, matchLines, matchRows } from "../lib.js";
assert.deepEqual(segments("aXbxc", "x"), [{ text: "a", hit: false, k: -1 }, { text: "X", hit: true, k: 0 }, { text: "b", hit: false, k: -1 }, { text: "x", hit: true, k: 1 }, { text: "c", hit: false, k: -1 }]);
assert.deepEqual(segments("abc", ""), [{ text: "abc", hit: false, k: -1 }]);
assert.deepEqual(segments("", "x"), [{ text: "", hit: false, k: -1 }]);
assert.deepEqual(matchLines(["a", "xx", "b x"], "x"), [{ row: 1, side: "r", k: 0 }, { row: 1, side: "r", k: 1 }, { row: 2, side: "r", k: 0 }]);
const fr = flatRows(hs, "");
const mr = matchRows(fr, "new");
assert.deepEqual(mr.map((m) => `${m.row}${m.side}${m.k}`), ["2r0", "3r0", "4r0"]);
assert.equal(matchRows(fr, "old1")[0].side, "l");
console.log("search ok");

import { editScript, diffLines, unifiedRows, wordRange, isTruncated, diffFileList, parseLog, parseSearchFiles, escapeRegex, renderPrompt, DEFAULT_PROMPTS } from "../lib.js";
// editScript: reconstructs b from a, and matches the brute-force LCS length, on random inputs.
const lcs = (a, b) => { const t = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0)); for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) t[i][j] = a[i - 1] === b[j - 1] ? t[i - 1][j - 1] + 1 : Math.max(t[i - 1][j], t[i][j - 1]); return t[a.length][b.length]; };
let seed = 7; const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
for (let r = 0; r < 300; r++) {
  const a = Array.from({ length: rnd(14) }, () => "abcd"[rnd(4)]), b = Array.from({ length: rnd(14) }, () => "abcd"[rnd(4)]);
  const es = editScript(a, b);
  const rebuilt = es.filter((e) => e[0] !== "-").map((e) => (e[0] === "=" ? b[e[2]] : b[e[1]]));
  assert.deepEqual(rebuilt, b);
  assert.equal(es.filter((e) => e[0] === "=").length, lcs(a, b));
  assert.deepEqual(es.filter((e) => e[0] !== "+").map((e) => a[e[1]]), a);
}
// diffLines: hunks, numbering, context merge
const old = Array.from({ length: 30 }, (_, i) => `l${i + 1}`).join("\n");
const neu = old.replace("l5\n", "L5\n").replace("l28\n", "").replace("l29", "l29\nnew");
const dh = diffLines(old, neu);
assert.equal(dh.length, 2);
assert.equal(dh[0].header, "@@ -2,7 +2,7 @@");
assert.deepEqual(dh[0].rows[3].l, { n: 5, text: "l5" }); assert.deepEqual(dh[0].rows[3].r, { n: 5, text: "L5" });
assert.deepEqual(diffLines("a\nb", "a\nb"), []);
assert.equal(diffLines("", "x\ny")[0].rows.length, 2);
assert.equal(diffLines("x\r\ny", "x\ny").length, 0);          // line endings alone are not a change
assert.equal(diffLines("a\nb\nc", "").at(0).rows.length, 3);
const ur = unifiedRows(dh);
assert.equal(ur[0].head, dh[0].header); assert.equal(ur.filter((r) => r.kind === "del").length, 2); assert.equal(ur.filter((r) => r.kind === "add").length, 2);
assert.deepEqual(wordRange("foo bar baz", "foo qux baz"), [4, 7, 7]);
// parsers
const dtext = "diff --git a/x/a.cs b/x/a.cs\nindex 1..2 100644\n--- a/x/a.cs\n+++ b/x/a.cs\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/n.txt b/n.txt\nnew file mode 100644\nindex 0..3\n--- /dev/null\n+++ b/n.txt\ndiff --git a/cut.c";
assert.deepEqual(diffFileList(dtext), [{ path: "x/a.cs", mark: "M" }, { path: "n.txt", mark: "A" }]);
assert.ok(isTruncated("x\n\n[output truncated at 8192 bytes]"));
assert.deepEqual(parseLog("4cc3 (HEAD -> b) Merge x\n19e7a8c8ad2 (origin/master, origin/HEAD) PR 1: t\n327005f plain"), [{ sha: "4cc3", refs: "HEAD -> b", subject: "Merge x" }, { sha: "19e7a8c8ad2", refs: "origin/master, origin/HEAD", subject: "PR 1: t" }, { sha: "327005f", refs: "", subject: "plain" }].filter((x) => x.sha.length >= 7));
assert.deepEqual(parseSearchFiles("a/b.cs\nc.cs\n\n[results capped at 2]"), { paths: ["a/b.cs", "c.cs"], capped: true });
assert.equal(escapeRegex("a.b(c)"), "a\\.b\\(c\\)");
assert.equal(renderPrompt(DEFAULT_PROMPTS.ref, { path: "R/f.cs", from: 3, to: 5 }), "R/f.cs:3-5");
assert.equal(renderPrompt(DEFAULT_PROMPTS.ref, { path: "R/f.cs", from: 3, to: 3 }), "R/f.cs:3");
assert.equal(renderPrompt("{path} {line}", { path: "R/f.cs" }), "R/f.cs ");
console.log("diff engine ok");

import { globContains } from "../lib.js";
assert.equal(globContains("Go.a"), "*[gG][oO].[aA]*");
assert.equal(globContains("a*b"), "*[aA][*][bB]*");
console.log("glob ok");

// folded gaps: expanding everything must give back every line of both files exactly once, in order
import { gapList, expandRows, flatRows as flat } from "../lib.js";
let gseed = 7; const grnd = (n) => { gseed = (gseed * 1103515245 + 12345) & 0x7fffffff; return gseed % n; };
for (let round = 0; round < 200; round++) {
  const oldL = Array.from({ length: 1 + grnd(90) }, (_, i) => `o${i}`), newL = [...oldL];
  for (let e = grnd(6); e >= 0; e--) {
    const at = grnd(newL.length + 1), op = grnd(3);
    if (op === 0) newL.splice(at, 0, `n${e}x${grnd(9)}`); else if (op === 1 && newL.length) newL.splice(Math.min(at, newL.length - 1), 1); else if (newL.length) newL[Math.min(at, newL.length - 1)] = `m${e}`;
  }
  const hunks = diffLines(oldL.join("\n"), newL.join("\n"));
  if (!hunks.length) continue;
  const gaps = gapList(hunks, newL.length), hs = hunks.map((h) => flat([h])), hu = hunks.map((h) => unifiedRows([h]));
  const all = new Map(gaps.map((g) => [g.k, { top: 1e9, bottom: 0 }]));
  const full = expandRows(hunks, hs, hu, gaps, newL, all);
  const body = full.rows.filter((r) => r.head === undefined);
  assert.ok(!body.some((r) => r.gap), `round ${round}: nothing left folded`);
  assert.deepEqual(body.filter((r) => r.r).map((r) => r.r.n), newL.map((_, i) => i + 1), `round ${round}: new side`);
  assert.deepEqual(body.filter((r) => r.l).map((r) => r.l.n), oldL.map((_, i) => i + 1), `round ${round}: old side`);
  for (const r of body) { if (r.r) assert.equal(r.r.text, newL[r.r.n - 1]); if (r.l) assert.equal(r.l.text, oldL[r.l.n - 1]); }
  const ub = full.urows.filter((r) => r.head === undefined);
  assert.deepEqual(ub.filter((r) => r.n).map((r) => r.n), newL.map((_, i) => i + 1), `round ${round}: unified new side`);
  const folded = expandRows(hunks, hs, hu, gaps, newL, new Map());
  const hidden = folded.rows.filter((r) => r.gap).reduce((n, r) => n + r.gap.rest, 0);
  assert.equal(folded.rows.filter((r) => r.r).length + hidden, newL.length, `round ${round}: folded count`);
  const unknown = expandRows(hunks, hs, hu, gapList(hunks, null), null, new Map());
  assert.ok(unknown.rows.filter((r) => r.r).length <= newL.length);
}
console.log("gap ok");

// explainError: actionable text for the common failures, unknown errors untouched
assert.match(explainError("curl failed (7): x"), /VPN/); assert.match(explainError("HTTP 401"), /token/); assert.match(explainError("HTTP 404"), /\/mcp/);
assert.match(explainError("path is outside the sandbox"), /Settings/); assert.equal(explainError("something odd"), "something odd");
// parseOutline: header line and unknown lines are skipped
assert.deepEqual(parseOutline("// Outline: X\nL  14  [class]  public class A\nL 8 [fn]  f()\nnoise"), [{ line: 14, kind: "class", text: "public class A" }, { line: 8, kind: "fn", text: "f()" }]);
assert.deepEqual(parseOutline(""), []);
// recent / pins
assert.deepEqual(touchRecent(["a", "b", "c"], "b"), ["b", "a", "c"]); assert.deepEqual(touchRecent(undefined, "x"), ["x"]); assert.equal(touchRecent(["a", "b", "c"], "d", 3).length, 3);
assert.deepEqual(togglePin(["a"], "b"), ["a", "b"]); assert.deepEqual(togglePin(["a", "b"], "a"), ["b"]);
// tab titles: last segment when unique, else the whole path
assert.deepEqual(rootLabels(["A", "B/Front", "C/Front", "D/Web"]), { A: "A", "B/Front": "B/Front", "C/Front": "C/Front", "D/Web": "Web" });

import { winPath, isConnectionError, pollDelay } from "../lib.js";
assert.equal(winPath("D:\\", "Qoo10DevJP/Front/a.cs"), "D:\\Qoo10DevJP\\Front\\a.cs");
assert.equal(winPath("D:", "A"), "D:\\A"); assert.equal(winPath("d:/work/", "A/B"), "d:\\work\\A\\B"); assert.equal(winPath("\\\\host\\share", "A"), "\\\\host\\share\\A");
assert.equal(winPath("", "A"), ""); assert.equal(winPath("/mnt/x", "A"), ""); assert.equal(winPath("D:\\", ""), "D:\\");
assert.ok(isConnectionError("curl failed (7)")); assert.ok(isConnectionError("HTTP 502")); assert.ok(!isConnectionError("HTTP 401")); assert.ok(!isConnectionError("path outside sandbox"));
assert.deepEqual([0, 1, 2, 3, 4, 9].map((n) => pollDelay(5, n)), [5, 10, 20, 40, 60, 60]); assert.equal(pollDelay(3, 0), 3);

assert.match(explainError("PATH_NOT_FOUND: path not found: X"), /allows.*allowed roots/);
