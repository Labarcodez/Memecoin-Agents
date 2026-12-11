#!/bin/sh
# Runs t1-t5 against ENGINE (default: ../arena.mjs). Usage: sh tests/run-all.sh [engine.mjs]
ENGINE=$(realpath "${1:-$(dirname "$0")/../arena.mjs}")
T=$(realpath "$(dirname "$0")")
W=$(mktemp -d /tmp/arena-tests.XXXXXX)
cp "$T/old-state.json" "$W/old-state.json"
fail=0
for n in 1 2 3 4 5; do
  rm -f "$W/arena-state.json"
  ENGINE="$ENGINE" HARNESS="$W/harness.mjs" node "$T/make-harness.mjs" "$T/t$n.js" || { echo "t$n: harness build failed"; fail=1; continue; }
  if [ "$n" = 2 ]; then cp "$W/old-state.json" "$W/s2.json"; out=$(cd "$W" && STATE_FILE="$W/s2.json" timeout 120 node harness.mjs 2>&1); else out=$(cd "$W" && STATE_FILE="$W/arena-state.json" timeout 120 node harness.mjs 2>&1); fi
  echo "$out" | grep -E "^(ok|FAIL)" | sed "s/^/t$n /"
  echo "$out" | grep -q "^FAIL" && fail=1
done
rm -rf "$W"
exit $fail
