#!/usr/bin/env bash
# Per-user setup of the vdi-fs mod. Called by ../../install.sh after the files are copied (APP and DEST are exported).
# Idempotent: it only asks for what is not there yet and never overwrites settings or the stored token.
# The token is never written to a file or a command line: `security` asks for it on the terminal and keeps it in the
# macOS Keychain; the mod reads it back through "tokenCommand" in vdi-fs.json.
set -euo pipefail
: "${APP:?run through install.sh}"
SVC=herdr-vdi-fs
ME=$(id -un)
CFG=$APP/vdi-fs.json
HERE=$(cd "$(dirname "$0")" && pwd)
ask() { local a; [ -t 0 ] || return 1; read -r -p "$1 [y/N] " a; [[ $a == [yY]* ]]; }

# settings
if [ -f "$CFG" ]; then
  echo "kept existing $CFG"
elif [ -t 0 ]; then
  read -r -p "VDI MCP server URL (like http://<host>:8082/mcp): " url
  read -r -p "Roots, comma separated VDI folder names (like Qoo10DevJP,EbayJapanDev): " roots
  [[ $url =~ ^https?://[^[:space:]\"\\]+$ ]] || { echo "That does not look like a URL." >&2; exit 1; }
  roots=${roots// /}; [[ $roots =~ ^[A-Za-z0-9_.-]+(,[A-Za-z0-9_.-]+)*$ ]] || { echo "Roots: names separated by commas, no other characters." >&2; exit 1; }
  json_roots=$(printf '"%s"' "${roots//,/\",\"}")
  printf '{\n  "url": "%s",\n  "roots": [%s],\n  "tokenCommand": "security find-generic-password -s %s -a %s -w 2>/dev/null",\n  "pollSeconds": 5\n}\n' "$url" "$json_roots" "$SVC" "$ME" > "$CFG"
  chmod 600 "$CFG"; echo "wrote $CFG"
else
  cp "$HERE/vdi-fs.example.json" "$CFG"; echo "wrote $CFG from the example: edit url and roots"
fi

# token -> Keychain
if security find-generic-password -s "$SVC" -a "$ME" >/dev/null 2>&1; then
  echo "token found in the Keychain ($SVC)"
elif [ -t 0 ]; then
  echo "Type or paste the token when asked (it is hidden):"; security add-generic-password -U -s "$SVC" -a "$ME" -w
else
  echo "No terminal: add the token yourself with:  security add-generic-password -U -s $SVC -a $ME -w"
fi

# key binding (shown, not edited: keys.json is yours)
if grep -q 'mod.open:vdi-fs' "$APP/keys.json" 2>/dev/null; then echo "keys.json already opens vdi-fs"
else echo 'Add this line to the keys section of keys.json (any free key):  "cmd-shift-h": "mod.open:vdi-fs",'; fi
