// vdi-fs MCP client. Pure JS: it gets `exec` injected, so the same file runs inside a herdr mod
// (exec from "herdr") and in plain node (test/probe.mjs). No LLM, no tokens spent: one curl per call.
// Read-only by construction: a tool that is not in READ_ONLY is refused before any request is made.

import { parseSearchFiles, parseLog, diffFileList, isTruncated, parseOutline } from "./lib.js";

const PROTOCOL = "2026-07-28";

export const READ_ONLY = new Set([
  "list_directory", "read_file", "read_file_lines", "get_file_info", "search_files", "workspace_grep",
  "get_code_outline", "file_diff", "git_root", "git_status", "git_diff", "git_show", "git_log", "git_branches",
  "get_operation_status", "cancel_operation",   // follow-up calls of an async workspace_grep
]);

// The token never goes on a command line (`ps` shows every argument). A shell reads it (env var or `tokenCommand`), strips an
// optional "Bearer " prefix and quotes, and hands curl a header file through process substitution (/dev/fd/N, not on disk).
export const ENV_TOKEN = 'printf %s "$VDI_FS_TOKEN"';
export const curlScript = (tokenCmd = ENV_TOKEN) =>
  `t=$(${tokenCmd}); t=\${t#[Bb]earer }; t=\${t//[$'\\r\\n"\\\\']/}; curl -K <(printf 'header = "Authorization: Bearer %s"\\n' "$t") "$@"`;

// A reply is either plain JSON or one SSE frame ("data: {...}"). Take the last data line.
function parseReply(text) {
  const t = text.trim();
  if (t.startsWith("{")) return JSON.parse(t);
  const lines = t.split("\n").filter((l) => l.startsWith("data:"));
  if (!lines.length) throw new Error(`unexpected reply: ${t.slice(0, 120)}`);
  return JSON.parse(lines[lines.length - 1].slice(5).trim());
}

export function createClient({ exec, url, tokenCmd = ENV_TOKEN, timeoutMs = 30000 }) {
  const script = curlScript(tokenCmd);
  let id = 0;

  async function callResult(name, args) {
    if (!READ_ONLY.has(name)) throw new Error(`vdi-fs: ${name} is not allowed (read-only client)`);
    if (!/^https?:\/\/\S+$/i.test(url ?? "")) throw new Error("The server URL must start with http:// or https:// (see Settings).");   // also keeps curl from reading it as an option
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: ++id,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL,
          "io.modelcontextprotocol/clientInfo": { name: "herdr-vdi-fs", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    });
    const r = await exec("zsh", ["-c", script, "vdi-fs",
      "-sS", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-X", "POST", url,
      "-H", "Content-Type: application/json",
      "-H", "Accept: application/json, text/event-stream",
      "-H", `MCP-Protocol-Version: ${PROTOCOL}`,
      "-H", "Mcp-Method: tools/call",
      "-H", `Mcp-Name: ${name}`,
      "-d", body,
      "-w", "\n%{http_code}",
    ], { timeout: timeoutMs + 2000 });
    if (r.code !== 0) throw new Error(`curl failed (${r.code}): ${(r.stderr || "").trim().slice(0, 200)}`);
    const cut = r.stdout.lastIndexOf("\n");
    const status = Number(r.stdout.slice(cut + 1));
    if (status !== 200) throw new Error(`HTTP ${status}`);
    const res = parseReply(r.stdout.slice(0, cut));
    if (res.error) throw new Error(res.error.message);
    const out = res.result ?? {};
    const text = out.content?.[0]?.text ?? "";
    if (out.isError) throw new Error(text || "tool error");
    return { text, cursor: out.next_cursor ?? null };
  }

  const call = async (name, args) => (await callResult(name, args)).text;

  return {
    call,

    /** [{name, dir}] — directories first, then names. The server marks directories with a trailing "/". */
    async listDirectory(path) {
      const entries = [];
      let cursor = null;
      do {
        const r = await callResult("list_directory", cursor ? { path, cursor } : { path });
        for (const line of r.text.split("\n")) {
          if (!line.trim() || /^\[next_cursor:/.test(line)) continue;
          entries.push({ name: line.replace(/\/$/, ""), dir: line.endsWith("/") });
        }
        cursor = r.cursor;
      } while (cursor);
      return entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    },

    readFile: (path) => call("read_file", { path }),
    gitRoot: async (path) => (await call("git_root", { path }).catch(() => "")).trim() || null,

    /** [{x, y, file, orig?}] from `git status --porcelain=v1` (x = index, y = worktree). */
    async gitStatus(path) {
      const text = await call("git_status", { path, porcelain: true });
      const out = [];
      for (const line of text.split("\n")) {
        if (line.length < 4) continue;
        const rest = line.slice(3).replace(/^"|"$/g, "");
        const arrow = rest.indexOf(" -> ");
        out.push({ x: line[0], y: line[1], file: arrow < 0 ? rest : rest.slice(arrow + 4), orig: arrow < 0 ? null : rest.slice(0, arrow) });
      }
      return out;
    },

    /** Unified diff text for the working tree (target "") or the index ("staged"). */
    gitDiff: (path, files = [], target = "") => call("git_diff", { path, files, target }),
    /** Current branch name (a short commit when HEAD is detached), or "" when path is not a repository. */
    gitBranch: async (path) => (await call("git_branches", { path, current_only: true }).catch(() => "")).trim(),

    /** search_files: glob over relative paths -> {paths, capped}. */
    searchFiles: async (path, pattern, max = 200) => parseSearchFiles(await call("search_files", { path, pattern, max_results: max })),

    /** [{sha, refs, subject}] newest first. */
    gitLog: async (path, count = 50, ref = "") => parseLog(await call("git_log", { path, max_count: count, ...(ref ? { git_ref: ref } : {}) })),

    /** Files changed in `target` (e.g. "origin/master...HEAD", "<sha>^1..<sha>"). git_diff is cut at 8 KB, so the list is
     *  collected in rounds, each excluding the files already seen. complete=false when the rounds ran out. */
    async changedFiles(repo, target, rounds = 8) {
      const seen = new Map();
      for (let r = 0; r < rounds; r++) {
        const text = await call("git_diff", { path: repo, files: [...seen.keys()].map((p) => `:(exclude,literal)${p}`), target });
        const fresh = diffFileList(text).filter((f) => !seen.has(f.path));
        for (const f of fresh) seen.set(f.path, f);
        if (!isTruncated(text)) return { files: [...seen.values()], complete: true };
        if (!fresh.length) break;
      }
      return { files: [...seen.values()], complete: false };
    },

    /** Background regex search: start -> poll -> (more pages) -> cancel. Replies are the server's JSON objects. */
    grepStart: async (args) => JSON.parse(await call("workspace_grep", { ...args, async_mode: true })),
    grepStatus: async (id, cursor = "") => JSON.parse(await call("get_operation_status", { operation_id: id, max_results: 200, ...(cursor ? { cursor } : {}) })),
    grepCancel: (id) => call("cancel_operation", { operation_id: id }).catch(() => ""),

    /** [{line, kind, text}] symbols of the working-tree file (server: C#, JS/TS, Python, Rust). */
    codeOutline: async (path) => parseOutline(await call("get_code_outline", { path })),

    gitShow: (path, file, ref = "HEAD") => call("git_show", { path, file, git_ref: ref }),
  };
}
