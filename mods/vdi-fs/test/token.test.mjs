// token.js: the token goes to the Keychain through stdin, never on a command line. Uses a throw-away Keychain item.
// Run: node --test test/token.test.mjs   (the Keychain tests run on macOS only)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, mkdtemp, mkdir, readdir } from "node:fs/promises";
import { tmpdir, platform } from "node:os";
import { join } from "node:path";
import { storeToken, keychainCmd, tokenExpiry, TOKEN_RE } from "../token.js";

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

test("verify sees the NEW token through a command, and a refusal leaves the Keychain and the disk untouched", { skip: platform() !== "darwin" || process.env.SKIP_KEYCHAIN_TESTS }, async () => {
  const service = `herdr-vdi-fs-test-v${process.pid}`, home = await mkdtemp(join(tmpdir(), "vfs-tok-")), user = (await run("id", ["-un"])).stdout.trim();
  const stored = () => run("security", ["find-generic-password", "-s", service, "-a", user, "-w"]).then((r) => r.stdout.trim(), () => null);
  try {
    let seen = null;
    await assert.rejects(storeToken({ exec, writeTextFile, home, token: "new.value-1", service, verify: async (cmd) => { seen = (await run("zsh", ["-c", cmd])).stdout; throw new Error("The server rejected this token, so nothing was changed."); } }), /rejected/);
    assert.equal(seen, "new.value-1", "the command prints the new token");
    assert.equal(await stored(), null, "nothing stored after a refusal");
    assert.deepEqual(await readdir(home), [], "token file and folder removed");
    await storeToken({ exec, writeTextFile, home, token: "good.value-2", service, verify: async () => {} });
    assert.equal(await stored(), "good.value-2");
    await assert.rejects(storeToken({ exec, writeTextFile, home, token: "bad.value-3", service, verify: async () => { throw new Error("no"); } }));
    assert.equal(await stored(), "good.value-2", "the working token is kept");
    assert.deepEqual(await readdir(home), []);
  } finally { await run("security", ["delete-generic-password", "-s", service, "-a", user]).catch(() => {}); }
});

test("tokenExpiry reads exp from a JWT inside a shell; anything else gives null", async () => {
  const b64u = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
  const payload = b64u('{"a":"~~~???>>>","exp":4102444800}');
  assert.match(payload, /[-_]/, "fixture uses url-safe characters");
  const jwt = (p) => `${b64u({ alg: "HS256" })}.${p}.sig`;
  assert.equal(await tokenExpiry(exec, `printf %s ${jwt(payload)}`), 4102444800);
  assert.equal(await tokenExpiry(exec, `printf %s ${jwt(b64u({ sub: "x" }))}`), null, "no exp");
  assert.equal(await tokenExpiry(exec, "printf %s not-a-jwt"), null);
  assert.equal(await tokenExpiry(exec, "false"), null);
});
