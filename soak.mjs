#!/usr/bin/env node
// Soak test: drives the real engine (arena.mjs, network loops stripped, like tests/make-harness.mjs) against a synthetic
// pump.fun market on an accelerated clock, and checks accounting, growth, save size, snapshot size and tick time.
//   node soak.mjs [hours=72]
// Environment: SOAK_HOURS, SOAK_TICK_S (sim seconds per tick, 3), SOAK_SEED, SOAK_LAUNCH_PER_MIN (12), SOAK_MAYHEM (0.3),
//   SOAK_SLEEPS ("6:2,19:9,40:0.5" = sleep 2 h at hour 6, ...), SOAK_THROTTLE ("30:1.5" = ticks once a minute for 1.5 h from hour 30),
//   SOAK_RT_MIN (mean sim minutes between save/load round trips, 7), SOAK_FAIL (RPC failure rate per call, 0.01),
//   SOAK_OUT (report json path), ENGINE (engine file, default ./arena.mjs), MAX_TRACKED etc. as for the engine.
// Exit code 1 when any invariant is violated (the report lists each with its first example).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const engineFile = process.env.ENGINE || path.join(here, 'arena.mjs');
let s = fs.readFileSync(engineFile, 'utf8');
s = s.replace(/\/\/ @node-tail-begin[\s\S]*?\/\/ @node-tail-end/g, '');
s = s.replace('if (CFG.FEED) feedLoop(feedOnNewToken, feedOnMigration);', '');
s = s.replace(/gtLoop\(\); migrationLoop\(\); solPriceLoop\(\);( feeLoop\(\);)? mainLoop\(\);/, '');
const body = fs.readFileSync(path.join(here, 'tests', 'soak-body.js'), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-soak-'));
fs.writeFileSync(path.join(dir, 'harness.mjs'), s + '\n' + body);
const env = { ...process.env, STATE_FILE: path.join(dir, 'state.json'), FRESH: '1', SOAK_HOURS: process.argv[2] || process.env.SOAK_HOURS || '72', SOAK_DIR: dir };
const r = spawnSync(process.execPath, ['--expose-gc', path.join(dir, 'harness.mjs')], { env, stdio: 'inherit', cwd: dir, maxBuffer: 1 << 28 });
if (!process.env.SOAK_KEEP) fs.rmSync(dir, { recursive: true, force: true });
process.exit(r.status ?? 1);
