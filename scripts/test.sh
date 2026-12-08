#!/usr/bin/env bash
# Runs test/run.sh of every mod that has one.
set -euo pipefail
cd "$(dirname "$0")/.."
node --test scripts/bump.test.mjs
for d in mods/*/; do
  if [ -x "$d/test/run.sh" ]; then echo "== ${d%/}"; "$d/test/run.sh"; fi
done
