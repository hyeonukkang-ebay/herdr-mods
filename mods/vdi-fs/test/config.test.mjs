// config.js: URL and token sources, problem messages. No network; exec is faked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, configProblem } from "../config.js";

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
  assert.match(configProblem(await load('{"url":"http://a/mcp"}'), "/h"), /roots/);
  assert.match(configProblem(await load("{not json"), "/h"), /not valid JSON/);
});
test("the token is never returned", async () => {
  const c = await load('{"url":"http://a/mcp","roots":["R"]}');
  assert.ok(!("token" in c));
});
