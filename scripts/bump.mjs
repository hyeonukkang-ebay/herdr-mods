// node scripts/bump.mjs <mod> <patch|minor|major>
// Bumps "version" in mods/<mod>/mod.json (keeping the file's formatting) and turns "## Unreleased" in its CHANGELOG.md into
// "## <version> (<date>)". Fails when Unreleased has no notes. Prints the new version.
import { readFileSync, writeFileSync } from "node:fs";

const [mod, kind] = process.argv.slice(2);
if (!mod || !["patch", "minor", "major"].includes(kind)) { console.error("usage: node scripts/bump.mjs <mod> <patch|minor|major>"); process.exit(2); }
const dir = `mods/${mod}`, json = `${dir}/mod.json`, log = `${dir}/CHANGELOG.md`;

const text = readFileSync(json, "utf8");
const m = /("version"\s*:\s*")(\d+)\.(\d+)\.(\d+)(")/.exec(text);
if (!m) { console.error(`${json}: no "version": "x.y.z"`); process.exit(1); }
let [maj, min, pat] = [+m[2], +m[3], +m[4]];
if (kind === "major") { maj++; min = 0; pat = 0; } else if (kind === "minor") { min++; pat = 0; } else pat++;
const next = `${maj}.${min}.${pat}`;

const notes = readFileSync(log, "utf8"), head = /^## Unreleased[ \t]*$/m.exec(notes);   // the heading only, not a mention in prose
if (!head) { console.error(`${log}: no "## Unreleased" heading`); process.exit(1); }
const end = head.index + head[0].length, body = notes.slice(end).split(/^## /m)[0];
if (!body.trim()) { console.error(`${log}: write the release notes under "## Unreleased" first`); process.exit(1); }

writeFileSync(json, text.replace(m[0], `${m[1]}${next}${m[5]}`));
writeFileSync(log, `${notes.slice(0, end)}\n\n## ${next} (${new Date().toLocaleDateString("sv-SE")})${notes.slice(end)}`);
console.log(next);
