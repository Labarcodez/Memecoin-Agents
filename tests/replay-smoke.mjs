// Replay regression test: node tests/replay-smoke.mjs [engine.mjs]
// Checks that the (possibly merged) engine can still be replayed: the harness builds, the same seed gives identical results,
// and, only when the engine file is byte-identical to the one that made tests/smoke-rec.ndjson, the replay mirrors the live run exactly.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRecording, buildEngine, runReplay, digest, compareMirror, archetypeAgents } from '../replay.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const R = loadRecording(path.join(here, 'smoke-rec.ndjson'));
const F = await buildEngine(process.argv[2] ? path.resolve(process.argv[2]) : undefined);
ok(!!F.createEngine, 'replay harness builds from the engine source');
const o = { mode: 'evolve', seed: 3, agents: R.hdr.agents.map(a => ({ squad: a.squad, genes: a.genes, style: a.style, key: a.name })) };
const a = await runReplay(R, F, o), b = await runReplay(R, F, o), c = await runReplay(R, F, { ...o, seed: 4 });
ok(digest(a) === digest(b), 'same seed twice gives identical results');
ok(digest(a) !== digest(c) || a.trades.length === 0, 'a different seed gives a different run');
ok(a.ticks === R.ticks.length && a.errTicks === 0, `all ${a.ticks} recorded ticks replayed`);
ok(F.perAgentRng, 'per-agent landing rolls are patched in (lands())');
if (F.srcHash === R.hdr.engineHash) {
  const m = await runReplay(R, F, { mode: 'mirror' }), cmp = compareMirror(R, m);
  ok(cmp.identicalTrades && cmp.agentsSame, `mirror: ${cmp.liveTrades} live trades reproduced exactly`);
} else console.log('skip  mirror check: the engine differs from the one that made the recording (' + F.srcHash + ' vs ' + R.hdr.engineHash + '); re-record to check exactness');
