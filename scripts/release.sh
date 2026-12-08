#!/usr/bin/env bash
# Publishes a new version of one mod:  ./scripts/release.sh <mod> <patch|minor|major> [-y]
# Needs notes under "## Unreleased" in mods/<mod>/CHANGELOG.md. Runs the tests, bumps mod.json, commits, tags <mod>-v<version>
# and pushes. Teammates then get it with  ./install.sh update
set -euo pipefail
cd "$(dirname "$0")/.."
mod=${1:-}; kind=${2:-}; yes=${3:-}
[ -n "$mod" ] && [ -n "$kind" ] || { echo "usage: $0 <mod> <patch|minor|major> [-y]" >&2; exit 2; }
[ -f "mods/$mod/mod.json" ] || { echo "unknown mod: $mod" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "commit or stash your changes first" >&2; exit 1; }
[ "$(git branch --show-current)" = main ] || { echo "release from main" >&2; exit 1; }
git pull --ff-only
bash scripts/test.sh
new=$(node scripts/bump.mjs "$mod" "$kind")
git diff --stat
if [ "$yes" != "-y" ]; then read -r -p "Commit, tag $mod-v$new and push? [y/N] " a; [[ $a == [yY]* ]] || { git checkout -- .; echo "cancelled, files restored"; exit 1; }; fi
git add "mods/$mod"
git commit -m "release($mod): v$new" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
git tag -a "$mod-v$new" -m "$mod v$new"
git push origin main "$mod-v$new"
echo "released $mod $new"
