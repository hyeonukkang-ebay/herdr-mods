#!/usr/bin/env bash
# Publishes a new version of one mod:  ./scripts/release.sh <mod> <patch|minor|major> [-y]
# Needs notes under "## Unreleased" in mods/<mod>/CHANGELOG.md. Runs the tests, bumps mod.json, commits, tags <mod>-v<version>
# and pushes. Teammates then get it with  ./install.sh update
# SKIP_KEYCHAIN_TESTS=1 skips the tests that use a throw-away macOS Keychain item (locked Keychain, SSH session).
set -euo pipefail

main() {
  cd "$(dirname "$0")/.."
  local mod=${1:-} kind=${2:-} yes=${3:-} new a
  [ -n "$mod" ] && [ -n "$kind" ] || { echo "usage: $0 <mod> <patch|minor|major> [-y]" >&2; return 2; }
  [ -f "mods/$mod/mod.json" ] || { echo "unknown mod: $mod" >&2; return 1; }
  [ "$yes" = "-y" ] || [ -t 0 ] || { echo "no terminal to ask on: pass -y" >&2; return 1; }
  [ -z "$(git status --porcelain)" ] || { echo "commit or stash your changes first" >&2; return 1; }
  [ "$(git branch --show-current)" = main ] || { echo "release from main" >&2; return 1; }
  git pull --ff-only
  bash scripts/test.sh
  new=$(node scripts/bump.mjs "$mod" "$kind")
  git diff --stat
  if [ "$yes" != "-y" ]; then
    read -r -p "Commit, tag $mod-v$new and push? [y/N] " a
    [[ $a == [yY]* ]] || { git checkout -- .; echo "cancelled, files restored"; return 1; }
  fi
  git add "mods/$mod"
  git commit -m "release($mod): v$new" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
  git tag -a "$mod-v$new" -m "$mod v$new"
  git push --atomic origin main "$mod-v$new" || { echo "push failed. Undo with: git tag -d $mod-v$new && git reset --hard HEAD~1   (then run this again)" >&2; return 1; }
  echo "released $mod $new"
}
# the pull above can replace this file while it runs: all code is in main, and exit comes before any new text is read
main "$@"; exit $?
