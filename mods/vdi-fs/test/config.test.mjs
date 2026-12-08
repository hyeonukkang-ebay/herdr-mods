// config.js: URL and token sources, problem messages. No network; exec is faked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, configProblem, saveConfig, cleanRoots, validRef } from "../config.js";

const fake = ({ env = "", tokenOk = true } = {}) => async (_cmd, args) =>
  args[1].startsWith("printf") ? { code: 0, stdout: env, stderr: "" } : { code: tokenOk ? 0 : 1, stdout: "", stderr: "" };
const load = (json, o) => loadConfig({ exec: fake(o), readTextFile: async () => json, appHome: () => "/h" });

test("url from vdi-fs.json, environment wins", async () => {
  assert.equal((await load('{"url":"http://a/mcp","roots":["R"]}')).url, "http://a/mcp");
  assert.equal((await load('{"url":"http://a/mcp","roots":["R"]}', { env: "http://env/mcp" })).url, "http://env/mcp");
});
test("complete settings give no problem", async () => {
  const c = await load('{"url":"http://a/mcp","roots":["R"],"tokenCommand":"security find-generic-password -w"}');
  assert.equal(configProblem(c, "/h"), null); assert.match(c.tokenCmd, /^security/);
});
test("each missing piece is named", async () => {
  assert.match(configProblem(await load('{"roots":["R"]}'), "/h"), /server URL/);
  assert.match(configProblem(await load('{"url":"http://a/mcp","roots":["R"]}', { tokenOk: false }), "/h"), /token/);
  assert.match(configProblem(await load('{"url":"http://a/mcp"}'), "/h"), /at least one folder/);
  assert.match(configProblem(await load("{not json"), "/h"), /not valid JSON/);
});
test("roots are cleaned, saveConfig keeps other keys and refuses a stale or broken file", async () => {
  const c = await load('{"url":"u","roots":[" A/ ","/B/C","A",5,""]}'); assert.deepEqual(c.roots, ["A", "B/C"]);
  const files = { "/h/vdi-fs.json": JSON.stringify({ url: "u", roots: ["A"], prompts: { explain: "x" }, pollSeconds: 7 }) };
  const io = { appHome: () => "/h", readTextFile: async (p) => files[p] ?? null, writeTextFile: async (p, t, expected) => { if ((files[p] ?? null) !== expected) throw new Error("stale"); files[p] = t; } };
  await saveConfig(io, { roots: ["A", "B"], pollSeconds: undefined, baseRef: "" , tokenCommand: "security x" });
  assert.deepEqual(JSON.parse(files["/h/vdi-fs.json"]), { url: "u", roots: ["A", "B"], prompts: { explain: "x" }, tokenCommand: "security x" });
  await assert.rejects(saveConfig({ ...io, readTextFile: async () => "{broken" }, { roots: ["A"] }), /not a valid JSON/);
  const fresh = { "/h/vdi-fs.json": undefined }; delete files["/h/vdi-fs.json"];
  await saveConfig(io, { url: "http://n/mcp", roots: ["Z"] }); assert.deepEqual(JSON.parse(files["/h/vdi-fs.json"]), { url: "http://n/mcp", roots: ["Z"] });
});
test("roots are normalised, refs are checked, a non-object file is refused", async () => {
  assert.deepEqual(cleanRoots(["A//B/", "A/B", ".", "A/./B", "x\\y", "../z"]), ["A/B", "x/y"]);
  for (const ok of ["origin/master", "release/1.2", "HEAD~3", "v1.0"]) assert.ok(validRef(ok), ok);
  for (const bad of ["--output=/tmp/x", "-x", "a b", "a;b", "", null]) assert.ok(!validRef(bad), String(bad));
  assert.equal((await load('{"baseRef":"--output=/tmp/x","roots":["R"]}')).baseRef, "origin/master");
  const io = { appHome: () => "/h", readTextFile: async () => "[]", writeTextFile: async () => { throw new Error("must not write"); } };
  await assert.rejects(saveConfig(io, { roots: ["A"] }), /not a valid JSON object/);
});
test("the token is never returned", async () => {
  const c = await load('{"url":"http://a/mcp","roots":["R"]}');
  assert.ok(!("token" in c));
});

import { validWinRoot } from "../config.js";
test("winRoot accepts a drive or a share only", () => {
  for (const ok of ["D:\\", "D:", "d:/", "\\\\host\\share", "D:\\Dev Root"]) assert.ok(validWinRoot(ok), ok);
  for (const bad of ["", "/mnt/x", "D", "C:\\a\"b", "\\\\host", 5, null]) assert.ok(!validWinRoot(bad), String(bad));
});
