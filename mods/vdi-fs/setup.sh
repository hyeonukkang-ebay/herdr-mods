#!/usr/bin/env bash
# Per-user setup of the vdi-fs mod. Called by ../../install.sh after the files are copied (APP is exported).
# Server URL, token and folders are entered on the mod's own Settings screen, which opens by itself on first use.
# The token is kept in the macOS Keychain (never in a file); settings live in $APP/vdi-fs.json.
set -euo pipefail
: "${APP:?run through install.sh}"
if grep -q 'mod.open:vdi-fs' "$APP/keys.json" 2>/dev/null; then echo "keys.json already opens vdi-fs"
else echo 'Add this line to the keys section of keys.json (any free key):  "cmd-shift-h": "mod.open:vdi-fs",'; fi
[ -f "$APP/vdi-fs.json" ] || echo "Open vdi-fs: the Settings screen asks for the server URL, the token and your folders."
