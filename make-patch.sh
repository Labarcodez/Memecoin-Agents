#!/bin/sh
# Regenerates changes.patch: `diff -u` of every changed or new source file against /home/claude/work/base-v3 (apply with `patch -p1`).
# Recordings, results, caches and build output are not part of the patch.
cd "$(dirname "$0")" || exit 1
BASE=/home/claude/work/base-v3
: > changes.patch
for f in arena.mjs README.md record.mjs replay.mjs lab.mjs research.mjs fidelity.mjs record-next.sh make-patch.sh tests/run-all.sh tests/replay-smoke.mjs tests/smoke-rec.ndjson; do
  [ -f "$f" ] || continue
  if [ -f "$BASE/$f" ]; then diff -u --label "a/$f" --label "b/$f" "$BASE/$f" "$f" >> changes.patch
  else diff -u --label /dev/null --label "b/$f" /dev/null "$f" >> changes.patch; fi
done
grep -c '^+++ ' changes.patch | sed 's/^/files in patch: /'
