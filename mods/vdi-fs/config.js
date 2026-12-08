// Where the vdi-fs mod gets its settings. Nothing secret lives in the mod folder or in vdi-fs.json.
//   <appHome>/vdi-fs.json  { "url": "http://<vdi-host>:8082/mcp", "roots": ["RepoA", "RepoB"], "tokenCommand": "…" }
//     optional: "pollSeconds", "indexRoots", "baseRef" (default origin/master), "grepExclude" (globs),
//               "prompts" ({explain, usage, change, ref} templates with {ref} {path} {line} {what})
//   Server URL : VDI_FS_URL (environment) wins over "url" in vdi-fs.json.
//   Token      : "tokenCommand" (a shell command that prints it, e.g. a macOS Keychain lookup), else VDI_FS_TOKEN.
//                The token is only ever read inside a shell (see client.js); this file checks that one exists, nothing more.
// exec runs through zsh, which reads ~/.zshenv, so variables exported there are visible.
import { ENV_TOKEN } from "./client.js";

const DEFAULT_EXCLUDE = ["bin/**", "obj/**", "packages/**", "node_modules/**", ".git/**", ".vs/**", "*.min.js", "*.dll", "*.pdb", "*.png", "*.jpg", "*.gif", "*.zip"];

export async function loadConfig({ exec, readTextFile, appHome }) {
  let j = {}, badJson = null;
  try { const file = await readTextFile(`${appHome()}/vdi-fs.json`); if (file) j = JSON.parse(file); } catch (e) { badJson = String(e?.message ?? e); }
  const env = await exec("zsh", ["-c", 'printf "%s" "$VDI_FS_URL"']).catch(() => null);
  const url = ((env?.stdout ?? "").trim() || String(j.url ?? "").trim());
  const tokenCmd = String(j.tokenCommand ?? "").trim() || ENV_TOKEN;
  // exit code only: the token itself does not come back to this process
  const tokenOk = (await exec("zsh", ["-c", `[ -n "$(${tokenCmd})" ]`]).catch(() => null))?.code === 0;
  const missing = [!url && 'server URL (VDI_FS_URL, or "url" in vdi-fs.json)', !tokenOk && `token (${j.tokenCommand ? "tokenCommand printed nothing" : 'VDI_FS_TOKEN, or "tokenCommand" in vdi-fs.json'})`].filter(Boolean);
  return {
    url, tokenCmd, missing, badJson,
    roots: j.roots ?? [], indexRoots: j.indexRoots ?? [], pollSeconds: Math.max(3, Number(j.pollSeconds) || 5),
    baseRef: j.baseRef || "origin/master", prompts: j.prompts ?? {}, grepExclude: j.grepExclude ?? DEFAULT_EXCLUDE,
  };
}

/** One line telling the user what to fix, or null when the settings are complete. */
export function configProblem(cfg, home) {
  if (cfg.badJson) return `${home}/vdi-fs.json is not valid JSON (${cfg.badJson}). Fix it, then press refresh.`;
  if (cfg.missing.length) return `Missing ${cfg.missing.join(" and ")}. Run install.sh again, or see README.md. Then press refresh.`;
  if (!cfg.roots.length) return `Add "roots" (vdi-fs folder names, one tab each) to ${home}/vdi-fs.json, then press refresh.`;
  return null;
}
