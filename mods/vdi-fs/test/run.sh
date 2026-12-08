#!/usr/bin/env bash
# All tests of this mod (no VDI needed).
set -euo pipefail
cd "$(dirname "$0")"
node smoke.mjs
node --test client.test.mjs config.test.mjs token.test.mjs lib.test.mjs
