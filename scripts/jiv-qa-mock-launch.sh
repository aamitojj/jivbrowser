#!/bin/bash
# QA only: run THIS checkout (unpackaged) against the local MOCK Kite started by `node scripts/mock-kite.js`.
# The JIV_KITE_MOCK_* variables are ignored by packaged builds (app.isPackaged ⇒ mock off; see src/main/trading/kite.js mockAllowed).
# Electron is exec'd directly (no npm / node cli wrapper) so the main process is the PID this script had and inherits this env.
# Note: Chromium overwrites the start of its own /proc/<pid>/environ for the process title, so check the env in the main
# process log line "[jiv-trade] MOCK Kite active …" (or /proc/<pid>/environ of the wrapper shell) – not by grepping the main pid.
set -euo pipefail
cd "$(dirname "$0")/.."
MOCK_DIR=${MOCK_DIR:-/workspace/out/jiv-v0110-mock-kite}
export DISPLAY=${DISPLAY:-:3} AIB_USERDATA=${AIB_USERDATA:-/workspace/out/jiv-v0110-qa-profile}
export JIV_KITE_MOCK_ROOT=${JIV_KITE_MOCK_ROOT:-https://127.0.0.1:8443}
export JIV_KITE_MOCK_CA=${JIV_KITE_MOCK_CA:-$MOCK_DIR/ca.pem}
export JIV_KITE_MOCK_WS=${JIV_KITE_MOCK_WS:-ws://127.0.0.1:8444}
export JIV_KITE_MOCK_LOGIN=${JIV_KITE_MOCK_LOGIN:-http://127.0.0.1:8444/connect/login}
export JIV_KITE_MOCK_APIKEY=${JIV_KITE_MOCK_APIKEY:-mockapikey01} JIV_KITE_MOCK_SECRET=${JIV_KITE_MOCK_SECRET:-mockapisecret0001}
[ -r "$JIV_KITE_MOCK_CA" ] || { echo "mock CA $JIV_KITE_MOCK_CA missing – start scripts/mock-kite.js first" >&2; exit 1; }
ELECTRON=./node_modules/electron/dist/electron
[ -x "$ELECTRON" ] || ELECTRON=$(node -p "require('electron')")
exec "$ELECTRON" . "$@"
