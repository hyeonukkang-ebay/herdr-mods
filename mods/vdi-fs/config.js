// Where the vdi-fs mod gets its settings. Nothing secret lives in the mod folder or in vdi-fs.json.
//   <appHome>/vdi-fs.json  { "url": "http://<vdi-host>:8082/mcp", "roots": ["RepoA", "RepoB"], "tokenCommand": "…" }
//     optional: "winRoot" (e.g. "D:\\", where the sandbox root is on the VDI; enables "Copy Windows path"), "pollSeconds", "indexRoots", "baseRef" (default origin/master), "grepExclude" (globs),
//               "prompts" ({explain, usage, change, ref} templates with {ref} {path} {line} {what})
//   Server URL : VDI_FS_URL (environment) wins over "url" in vdi-fs.json.
//   Token      : "tokenCommand" (a shell command that prints it, e.g. a macOS Keychain lookup), else VDI_FS_TOKEN.
//                The token is only ever read inside a shell (see client.js); this file checks that one exists, nothing more.
// exec runs through zsh, which reads ~/.zshenv, so variables exported there are visible.
import { ENV_TOKEN } from "./client.js";

const DEFAULT_EXCLUDE = ["bin/**", "obj/**", "packages/**", "node_modules/**", ".git/**", ".vs/**", "*.min.js", "*.dll", "*.pdb", "*.png", "*.jpg", "*.gif", "*.zip"];

/** Folder paths as written in vdi-fs.json: trimmed, no leading or trailing slash, no empty or repeated entries. */
export const cleanRoots = (list) => [...new Set((Array.isArray(list) ? list : []).filter((r) => typeof r === "string")
  .map((r) => r.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "")).filter((r) => r && !r.split("/").some((s) => s === "." || s === "..")))];

/** A git ref we are willing to put into a diff target: no leading dash (an option), no spaces or odd characters. */
export const validRef = (r) => typeof r === "string" && /^[A-Za-z0-9._\/~^@{}-]+$/.test(r) && !r.startsWith("-");

/** Where the server's sandbox root sits on the VDI: a drive ("D:\\") or a share ("\\\\host\\share"). Only used to build Windows paths for copying. */
export const validWinRoot = (r) => typeof r === "string" && /^([A-Za-z]:|\\\\[^\\/\s]+[\\/][^\\/\s]+)[^"\n]*$/.test(r.trim());

export async function loadConfig({ exec, readTextFile, appHome }) {
  let j = {}, badJson = null;
  try { const file = await readTextFile(`${appHome()}/vdi-fs.json`); if (file) j = JSON.parse(file); } catch (e) { badJson = String(e?.message ?? e); }
  const env = await exec("zsh", ["-c", 'printf "%s" "$VDI_FS_URL"']).catch(() => null);
  const envUrl = (env?.stdout ?? "").trim(), url = envUrl || String(j.url ?? "").trim();
  const tokenCmd = String(j.tokenCommand ?? "").trim() || ENV_TOKEN;
  // exit code only: the token itself does not come back to this process
  const tokenOk = (await exec("zsh", ["-c", `[ -n "$(${tokenCmd})" ]`]).catch(() => null))?.code === 0;
  const missing = [!url && 'server URL (VDI_FS_URL, or "url" in vdi-fs.json)', !tokenOk && `token (${j.tokenCommand ? "tokenCommand printed nothing" : 'VDI_FS_TOKEN, or "tokenCommand" in vdi-fs.json'})`].filter(Boolean);
  return {
    url, urlFromEnv: Boolean(envUrl), tokenCmd, hasTokenCommand: Boolean(j.tokenCommand), missing, badJson,
    roots: cleanRoots(j.roots), indexRoots: j.indexRoots ?? [], pollSeconds: Math.max(3, Number(j.pollSeconds) || 5),
    winRoot: validWinRoot(j.winRoot) ? j.winRoot.trim() : "", baseRef: validRef(j.baseRef) ? j.baseRef : "origin/master", prompts: j.prompts ?? {}, grepExclude: j.grepExclude ?? DEFAULT_EXCLUDE,
  };
}

/** One line telling the user what to fix, or null when the settings are complete. */
export function configProblem(cfg, home) {   // home: where vdi-fs.json lives (shown when it is broken)
  if (cfg.badJson) return `${home}/vdi-fs.json is not valid JSON (${cfg.badJson}). Fix it by hand, then press refresh.`;
  if (cfg.missing.length) return `Missing ${cfg.missing.join(" and ")}. Fill them in on the Settings screen (sliders icon).`;
  if (!cfg.roots.length) return "Add at least one folder (one tab each) on the Settings screen (sliders icon).";
  return null;
}

/** Writes some keys of vdi-fs.json and keeps every other key. A value of undefined, null or "" removes the key.
 *  writeTextFile refuses when the file changed since it was read, so a hand edit made meanwhile is never overwritten. */
export async function saveConfig({ readTextFile, writeTextFile, appHome }, patch) {
  const path = `${appHome()}/vdi-fs.json`, text = await readTextFile(path);
  let obj = {};
  if (text) { try { obj = JSON.parse(text); } catch { obj = null; } if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error(`${path} is not a valid JSON object. Fix it by hand first; nothing was written.`); }
  for (const [k, v] of Object.entries(patch)) { if (v === undefined || v === null || v === "") delete obj[k]; else obj[k] = v; }
  await writeTextFile(path, JSON.stringify(obj, null, 2) + "\n", text);
}
