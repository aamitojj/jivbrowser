#!/bin/bash
# QA only (v0.13): starts the MOCK Kite with a simulated opening and runs THIS checkout (unpackaged) against it.
#   QA_DIR      state folder (mock CA/keys, profile, logs)           default /workspace/jiv-v0130-qa
#   OPEN_IN_S   seconds from launch to the simulated 09:15 open        default 180
# The mock streams pre-open IEP quotes until the open, then live ticks for every EQ symbol (--open-stream-all) and
# injects margin rejects / slow fills (--qa-faults). The app follows the same instant (JIV_QA_OPEN_AT), seeds PAPER
# (JIV_QA_SEED=1) and enables PAPER faults (JIV_QA_FAULTS=1). All JIV_QA_* / mock switches are ignored by packaged builds.
set -euo pipefail
cd "$(dirname "$0")/.."
QA_DIR=${QA_DIR:-/workspace/jiv-v0130-qa}; OPEN_IN_S=${OPEN_IN_S:-180}
mkdir -p "$QA_DIR/mock" "$QA_DIR/profile" "$QA_DIR/logs"
OPEN_AT=$(( $(date +%s%3N) + OPEN_IN_S * 1000 ))
nohup node scripts/mock-kite.js --port 8443 --ws-port 8444 --dir "$QA_DIR/mock" --info "$QA_DIR/mock.json" \
  --open-at "$OPEN_AT" --open-stream-all --qa-faults > "$QA_DIR/logs/mock.log" 2>&1 &
MOCK_PID=$!
for _ in $(seq 1 50); do [ -r "$QA_DIR/mock/ca.pem" ] && [ -s "$QA_DIR/mock.json" ] && break; sleep 0.2; done
export MOCK_DIR="$QA_DIR/mock" AIB_USERDATA="$QA_DIR/profile" DISPLAY=${DISPLAY:-:3}
export JIV_QA_OPEN_AT=$OPEN_AT JIV_QA_SEED=1 JIV_QA_FAULTS=1
nohup scripts/jiv-qa-mock-launch.sh > "$QA_DIR/logs/app.log" 2>&1 &
APP_PID=$!
echo "{\"mockPid\":$MOCK_PID,\"appPid\":$APP_PID,\"openAt\":$OPEN_AT,\"openAtIST\":\"$(TZ=Asia/Kolkata date -d @$((OPEN_AT/1000)) +%H:%M:%S)\"}" | tee "$QA_DIR/qa-run.json"
