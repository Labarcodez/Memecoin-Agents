# Tests for the arena engine

Build a test copy of an engine (network loops and HTTP server stripped) with one test script appended, then run it:

    ENGINE=/path/to/your/arena.mjs HARNESS=/tmp/<you>/harness.mjs node make-harness.mjs t1.js
    cd /tmp/<you> && timeout 120 node harness.mjs        # lines start with "ok" or "FAIL"

The harness saves state next to itself (arena-state.json) - delete it between runs.
t2.js needs STATE_FILE=<a copy of old-state.json> (an older save, to test migration).
t1 journals/learning, t2 old-save migration, t3 costs/fills, t4 null simulation (keep/undo rule), t5 fee schedule, rent, RPC budget.
