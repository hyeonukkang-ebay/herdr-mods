// The token must reach the server as a Bearer header and must never appear in a process list.
// Starts a local HTTP server (no VDI). Run: node --test test/client.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "../client.js";

const run = promisify(execFile);
const exec = (cmd, args, o = {}) => new Promise((res) => execFile(cmd, args, { maxBuffer: 8 << 20, ...o }, (e, stdout, stderr) => res({ code: e ? (e.code ?? 1) : 0, stdout, stderr })));
const TOKEN = "tok-SECRET-0123456789abcdef";
// zsh reads $ZDOTDIR/.zshenv; point it at an empty folder so the developer's own VDI_FS_TOKEN cannot replace the test token.
const dir = mkdtempSync(join(tmpdir(), "vfs-client-")); process.env.ZDOTDIR = dir;
writeFileSync(join(dir, "token"), TOKEN);

async function withServer(fn) {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    seen.push(req.headers.authorization);
    await new Promise((r) => setTimeout(r, 1200));   // keep curl alive long enough to inspect `ps`
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "ok" }] } }));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}/mcp`, seen); } finally { srv.close(); }
}

for (const [label, env, tokenCmd, sent] of [
  ["env var", { VDI_FS_TOKEN: TOKEN }, undefined, `Bearer ${TOKEN}`],
  ["env var with Bearer prefix", { VDI_FS_TOKEN: `Bearer ${TOKEN}` }, undefined, `Bearer ${TOKEN}`],
  ["tokenCommand", {}, `cat ${join(dir, "token")}`, `Bearer ${TOKEN}`],
]) {
  test(`token via ${label}: header sent, not visible in ps`, async () => {
    Object.assign(process.env, { VDI_FS_TOKEN: "", ...env });
    await withServer(async (url, seen) => {
      const c = createClient({ exec, url, tokenCmd });
      const pending = c.call("git_root", { path: "x" });
      let stdout = "";
      for (let i = 0; i < 20 && !stdout.includes("127.0.0.1"); i++) { await new Promise((r) => setTimeout(r, 50)); stdout = (await run("ps", ["-axo", "args"])).stdout; }
      assert.ok(stdout.includes("127.0.0.1"), "curl is running while we look");
      assert.ok(!stdout.includes("SECRET"), "token must not be on any command line");
      assert.equal(await pending, "ok");
      assert.equal(seen[0], sent);
    });
  });
}

test("a URL that is not http(s) is refused, so curl never reads it as an option", async () => {
  for (const url of ["-o/tmp/x", "file:///etc/passwd", "", undefined]) await assert.rejects(createClient({ exec, url }).call("git_root", { path: "x" }), /must start with http/);
});
test("a tool outside the read-only list is refused before any request", async () => {
  const c = createClient({ exec, url: "http://127.0.0.1:1/mcp" });
  await assert.rejects(c.call("write_file", { path: "x", content: "" }), /not allowed/);
});
