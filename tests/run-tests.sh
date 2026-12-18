#!/bin/sh
# run t1..t21 against ENGINE=$1 (default ./arena.mjs) from tests dir $2
ENGINE=$(realpath "${1:-arena.mjs}"); T=$(realpath "${2:-tests}")
W=$(mktemp -d /tmp/arena-tests.XXXXXX); cp "$T/old-state.json" "$W/old-state.json"; fail=0
for n in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21; do
  [ -f "$T/t$n.js" ] || continue
  rm -f "$W/arena-state.json"
  ENGINE="$ENGINE" HARNESS="$W/harness.mjs" FIXTURES="$T/fixtures-mayhem.json" node "$T/make-harness.mjs" "$T/t$n.js" || { echo "t$n: harness build failed"; fail=1; continue; }
  if [ "$n" = 2 ]; then cp "$W/old-state.json" "$W/s2.json"; out=$(cd "$W" && STATE_FILE="$W/s2.json" FIXTURES="$T/fixtures-mayhem.json" timeout 300 node harness.mjs 2>&1); else out=$(cd "$W" && STATE_FILE="$W/arena-state.json" FIXTURES="$T/fixtures-mayhem.json" timeout 300 node harness.mjs 2>&1); fi
  echo "$out" | grep -E "^(ok|FAIL)" | sed "s/^/t$n /"
  echo "$out" | grep -q "^FAIL" && fail=1
  echo "$out" | grep -qE "^(ok|FAIL)" || { echo "t$n: NO RESULT LINES"; echo "$out" | tail -5; fail=1; }
done
rm -rf "$W"; exit $fail
