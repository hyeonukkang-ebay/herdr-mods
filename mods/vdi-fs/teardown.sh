#!/usr/bin/env bash
# Called by ../../install.sh uninstall. Offers to delete the stored token; keeps vdi-fs.json.
set -euo pipefail
SVC=herdr-vdi-fs; ME=$(id -un)
if security find-generic-password -s "$SVC" -a "$ME" >/dev/null 2>&1 && [ -t 0 ]; then
  read -r -p "Delete the Keychain item '$SVC'? [y/N] " a
  [[ $a == [yY]* ]] && security delete-generic-password -s "$SVC" -a "$ME" >/dev/null && echo "Keychain item deleted"
fi
echo "Settings file kept: ${APP:-~/.config/herdr-app}/vdi-fs.json. Remove the vdi-fs line from keys.json yourself."
