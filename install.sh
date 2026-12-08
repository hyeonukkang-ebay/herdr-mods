#!/usr/bin/env bash
# Installs and updates the herdr mods of this repository for the current user.
#   ./install.sh list                    mods here, with the repo version and what is installed
#   ./install.sh install <mod>... [-y]   install (or reinstall) mods; -y = do not ask before replacing a mod this script did not install
#   ./install.sh update                  git pull, then reinstall every installed mod whose version changed (prints its changelog)
#   ./install.sh uninstall <mod>...      remove mods (never deletes your settings)
# A mod is a folder under mods/<name>/ with mod.json. Optional per-mod hooks, not installed into herdr:
#   setup.sh (after copy, idempotent: settings, secrets), teardown.sh (on uninstall), CHANGELOG.md, test/.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")" && pwd)
APP=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
MARK=.herdr-mods   # written into every installed mod: tells updates which mods this repo manages
export APP
YES=""

die() { echo "error: $*" >&2; exit 1; }
ask() { local a; [ -t 0 ] || return 1; read -r -p "$1 [y/N] " a; [[ $a == [yY]* ]]; }
version() { sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1/mod.json" 2>/dev/null | head -1 || true; }
mods() { for d in "$ROOT"/mods/*/; do [ -f "$d/mod.json" ] && basename "$d"; done; return 0; }
managed() { [ -f "$APP/mods/$1/$MARK" ]; }
# every release newer than the installed one ($2), newest first; the Unreleased section is skipped
changelog() { awk -v old="$2" 'BEGIN{skip=1} /^## Unreleased/{skip=1; next} /^## /{skip=0; if ($0 ~ "^## " old "( |$)") exit; print; next} !skip' "$ROOT/mods/$1/CHANGELOG.md" 2>/dev/null | sed '/./,$!d' || true; }

[ "$(uname)" = Darwin ] || die "macOS only"
[ -d "$APP" ] || die "herdr-app home not found: $APP (start herdr-app once, or set HERDR_APP_HOME)"

install_one() {
  local n=$1 src="$ROOT/mods/$1" dest="$APP/mods/$1"
  [ -f "$src/mod.json" ] || die "unknown mod '$n' (see: ./install.sh list)"
  mkdir -p "$APP/mods"
  if [ -d "$dest" ] && ! managed "$n"; then
    # not ours (a shipped mod or a hand-made copy): keep it outside mods/, where herdr would load it as a mod
    [ -n "$YES" ] || ask "$dest exists and was not installed by this repo. Move it to backups/ and replace it?" || die "left $dest alone"
    mkdir -p "$APP/backups"; local bk="$APP/backups/$n-$(date +%Y%m%d-%H%M%S)"; mv "$dest" "$bk"; echo "previous copy moved to $bk"
  fi
  mkdir -p "$dest"
  rsync -a --delete --exclude test --exclude setup.sh --exclude teardown.sh --exclude CHANGELOG.md \
    --exclude gpui-kit.d.ts --exclude jsconfig.json --exclude "$MARK" "$src/" "$dest/"   # the last three are written by herdr itself
  echo "$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo nogit)" > "$dest/$MARK"
  echo "installed $n $(version "$dest")"
  [ -x "$src/setup.sh" ] && "$src/setup.sh"
  herdr-app check "$dest" || die "herdr-app check failed for $n (files are in place; to go back: git checkout <older tag>, ./install.sh install $n)"
}

cmd_list() {
  printf '%-18s %-10s %-10s %s\n' MOD REPO INSTALLED STATUS
  local n r i s
  for n in $(mods); do
    r=$(version "$ROOT/mods/$n"); i=$(version "$APP/mods/$n" 2>/dev/null || true)
    if ! [ -d "$APP/mods/$n" ]; then s="not installed"
    elif ! managed "$n"; then s="installed by hand (install replaces it)"
    elif [ "$i" = "$r" ]; then s="up to date"
    else s="update available"; fi
    printf '%-18s %-10s %-10s %s\n' "$n" "$r" "${i:--}" "$s"
  done
}

cmd_update() {
  if git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1; then
    git -C "$ROOT" pull --ff-only || die "git pull failed (local changes? run it yourself in $ROOT)"
  else echo "not a git checkout: skipping pull"; fi
  local n r i any=""
  for n in $(mods); do
    managed "$n" || continue
    r=$(version "$ROOT/mods/$n"); i=$(version "$APP/mods/$n")
    [ "$r" != "$i" ] || continue
    any=1; echo "== $n $i -> $r"; changelog "$n" "$i"
    install_one "$n"
  done
  [ -n "$any" ] || echo "everything is up to date"
}

cmd_uninstall() {
  local n
  for n in "$@"; do
    [ -d "$APP/mods/$n" ] || { echo "$n is not installed"; continue; }
    managed "$n" || [ -n "$YES" ] || ask "$n was not installed by this repo. Remove it anyway?" || continue
    [ -x "$ROOT/mods/$n/teardown.sh" ] && "$ROOT/mods/$n/teardown.sh"
    mkdir -p "$APP/backups"; mv "$APP/mods/$n" "$APP/backups/$n-$(date +%Y%m%d-%H%M%S)"; echo "removed $n (moved to backups/)"
  done
}

main() {
cmd=${1:-help}; shift || true
args=(); for a in "$@"; do [ "$a" = "-y" ] && YES=1 || args+=("$a"); done
case "$cmd" in
  list) cmd_list ;;
  install) [ ${#args[@]} -gt 0 ] || die "usage: ./install.sh install <mod>... (see: ./install.sh list)"; for n in "${args[@]}"; do install_one "$n"; done ;;
  update) cmd_update ;;
  uninstall) [ ${#args[@]} -gt 0 ] || die "usage: ./install.sh uninstall <mod>..."; cmd_uninstall "${args[@]}" ;;
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
}
# bash reads a script while it runs and `update` pulls new files: everything is in functions and the last line exits before any new text is read
main "$@"; exit $?
