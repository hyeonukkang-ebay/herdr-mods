// Read-only smoke test in plain node: VDI_FS_URL=... VDI_FS_TOKEN=... node probe.mjs <vdi-fs path>
// Prints counts and shapes only, never file contents or the token.
import { execFile } from "node:child_process";
import { createClient } from "../client.js";

const exec = (cmd, args) => new Promise((resolve) =>
  execFile(cmd, args, { maxBuffer: 8 << 20 }, (e, stdout, stderr) => resolve({ code: e ? (e.code ?? 1) : 0, stdout, stderr })));

const path = process.argv[2];
const c = createClient({ exec, url: process.env.VDI_FS_URL });
const t0 = Date.now();
const entries = await c.listDirectory(path);
console.log(`list_directory ${path}: ${entries.length} entries (${entries.filter((e) => e.dir).length} dirs) in ${Date.now() - t0}ms`);
console.log("first:", entries.slice(0, 5).map((e) => e.name + (e.dir ? "/" : "")).join(", "));
const root = await c.gitRoot(path);
console.log("git_root:", root);
if (root) {
  const st = await c.gitStatus(root);
  console.log("git_status entries:", st.length, st.slice(0, 3).map((s) => `${s.x}${s.y} ${s.file}`));
}
try { await c.call("write_file", { path: "x", content: "" }); } catch (e) { console.log("write guard:", e.message); }
