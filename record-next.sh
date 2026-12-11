#!/bin/sh
# Waits for the recorder with the given PID to finish, then starts the next recording (one arena instance at a time).
# usage: sh record-next.sh <pid-to-wait-for> <out.ndjson.gz> <minutes>
PID=$1; OUT=$2; MIN=${3:-45}
while kill -0 "$PID" 2>/dev/null; do sleep 5; done
cd "$(dirname "$0")" || exit 1
RECORD="$OUT" RPC_URL=https://solana-rpc.publicnode.com STATE_FILE=/tmp/backtest/state-next.json PORT=8812 RUN_MIN="$MIN" FRESH=1 exec node arena.mjs
