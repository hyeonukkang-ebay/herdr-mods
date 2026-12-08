// token.js: the token goes to the Keychain through stdin, never on a command line. Uses a throw-away Keychain item.
// Run: node --test test/token.test.mjs   (the Keychain tests run on macOS only)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, mkdtemp, mkdir, readdir } from "node:fs/promises";
import { tmpdir, platform } from "node:os";
import { join } from "node:path";
import { storeToken, keychainCmd, TOKEN_RE } from "../token.js";

const run = promisify(execFile);
const SECRET = "tok.AB-12_cd/ef+gh==";
const calls = [];
const exec = (cmd, args) => new Promise((res) => { calls.push([cmd, ...args]); execFile(cmd, args, (e, stdout, stderr) => res({ code: e ? (e.code ?? 1) : 0, stdout, stderr })); });
// herdr's writeTextFile: creates a new file only (expected null)
const writeTextFile = async (path, text, expected) => { assert.equal(expected, null); await writeFile(path, text, { flag: "wx" }); };

test("input checks happen before anything runs", async () => {
  for (const bad of ["", "   ", 'a"b', "a b", "a$b", "a\\b", "a`b"]) {
    const before = calls.length;
    await assert.rejects(storeToken({ exec, writeTextFile, home: tmpdir(), token: bad }));
    assert.equal(calls.length, before, `no process for ${JSON.stringify(bad)}`);
  }
  assert.ok(TOKEN_RE.test(SECRET));
});

test("keychainCmd names the same item that storeToken writes", () => assert.match(keychainCmd("me"), /find-generic-password -s herdr-vdi-fs -a me -w/));

test("macOS: stored, readable back, token on no command line, nothing left behind", { skip: platform() !== "darwin" || process.env.SKIP_KEYCHAIN_TESTS }, async () => {
  const service = `herdr-vdi-fs-test-${process.pid}`, home = await mkdtemp(join(tmpdir(), "vfs-tok-")), user = (await run("id", ["-un"])).stdout.trim();
  calls.length = 0;
  await mkdir(join(home, ".tmp-token.LEFTOVER")); await writeFile(join(home, ".tmp-token.LEFTOVER", "cmd"), "old run\n");   // an interrupted earlier run
  try {
    assert.equal(await storeToken({ exec, writeTextFile, home, token: `Bearer ${SECRET}`, service }), user);
    assert.equal((await run("security", ["find-generic-password", "-s", service, "-a", user, "-w"])).stdout.trim(), SECRET);
    assert.ok(!calls.some((c) => c.some((a) => String(a).includes(SECRET))), "token never in an argument");
    assert.deepEqual(await readdir(home), [], "private folder, command file and an old leftover are gone");
    // replacing an existing item works too
    await storeToken({ exec, writeTextFile, home, token: "second.value", service });
    assert.equal((await run("security", ["find-generic-password", "-s", service, "-a", user, "-w"])).stdout.trim(), "second.value");
  } finally { await run("security", ["delete-generic-password", "-s", service, "-a", user]).catch(() => {}); }
});

test("macOS: a failing Keychain call is reported and still cleans up", { skip: platform() !== "darwin" || process.env.SKIP_KEYCHAIN_TESTS }, async () => {
  const home = await mkdtemp(join(tmpdir(), "vfs-tok-"));
  await assert.rejects(storeToken({ exec, writeTextFile, home, token: "abc", service: "two words" }), /Keychain refused/);
  assert.deepEqual(await readdir(home), []);
});
