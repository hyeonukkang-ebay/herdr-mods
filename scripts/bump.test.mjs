// node --test scripts/bump.test.mjs — version bump and changelog rewrite, in a temp folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const script = resolve(import.meta.dirname, "bump.mjs");
function setup(changelog) {
  const dir = mkdtempSync(join(tmpdir(), "bump-")); mkdirSync(join(dir, "mods/x"), { recursive: true });
  writeFileSync(join(dir, "mods/x/mod.json"), '{\n  "title": "X",\n  "version": "1.4.9",\n  "focusable": true\n}\n');
  writeFileSync(join(dir, "mods/x/CHANGELOG.md"), changelog);
  return dir;
}
const bump = (dir, kind) => spawnSync("node", [script, "x", kind], { cwd: dir, encoding: "utf8" });

test("patch / minor / major, formatting kept, notes move under the new heading", () => {
  for (const [kind, want] of [["patch", "1.4.10"], ["minor", "1.5.0"], ["major", "2.0.0"]]) {
    const dir = setup("# x\n\nNotes go under the `## Unreleased` heading.\n\n## Unreleased\n- did a thing\n\n## 1.4.9\n- old\n");
    const r = bump(dir, kind);
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), want);
    assert.match(readFileSync(join(dir, "mods/x/mod.json"), "utf8"), new RegExp(`\\n  "version": "${want}",\\n`));
    const log = readFileSync(join(dir, "mods/x/CHANGELOG.md"), "utf8");
    assert.match(log, /under the `## Unreleased` heading\./, "prose mention untouched");
    assert.match(log, new RegExp(`\\n## Unreleased\\n\\n## ${want.replaceAll(".", "\\.")} \\(\\d{4}-\\d\\d-\\d\\d\\)\\n- did a thing\\n\\n## 1\\.4\\.9`));
  }
});
test("refuses an empty Unreleased section and leaves files alone", () => {
  const log = "# x\n\n## Unreleased\n\n## 1.4.9\n- old\n", dir = setup(log), r = bump(dir, "patch");
  assert.notEqual(r.status, 0); assert.match(r.stderr, /release notes/);
  assert.equal(readFileSync(join(dir, "mods/x/CHANGELOG.md"), "utf8"), log); assert.match(readFileSync(join(dir, "mods/x/mod.json"), "utf8"), /1\.4\.9/);
});
test("refuses a missing Unreleased heading", () => assert.notEqual(bump(setup("# x\n\n## 1.4.9\n- old\n"), "patch").status, 0));
