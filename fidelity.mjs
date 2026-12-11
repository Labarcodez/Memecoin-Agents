#!/usr/bin/env node
// How well does a replay match the live run that produced the recording?
//   node fidelity.mjs rec/market-60m.ndjson.gz [--seeds 40] [--out results/fidelity.json]
// 1. MIRROR: same agents + the live run's own random draws -> the replay must equal the live run (trades, equity).
// 2. DETERMINISM: same seed twice (main thread and worker thread) -> identical digests; another seed -> different.
// 3. LANDING RANDOMNESS: the live run's starting population replayed with N different seeds. Landing rolls are the one thing
//    a replay cannot reproduce without the recorded draws, so this shows how far the live result sits inside the spread.
import fs from 'node:fs';
import path from 'node:path';
import { loadRecording, buildEngine, runReplay, digest, totalPnl, compareMirror, mean, stdev, sum } from './replay.mjs';
import { Lab, spearman, pearson } from './lab.mjs';

const argv = process.argv.slice(2), A = {};
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) A[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
const file = path.resolve(A._ || argv.find(x => !x.startsWith('--')) || 'rec/market-60m.ndjson.gz'), NS = Number(A.seeds || 40);
const R = loadRecording(file), F = await buildEngine();
const out = { file, ticks: R.ticks.length, minutes: (R.tLast - R.tFirst) / 60e3 };
const say = (...x) => console.log(...x);
say(`recording ${file}: ${R.ticks.length} ticks, ${out.minutes.toFixed(1)} min, live end line: ${R.end ? 'yes' : 'NO'}`);
const live = R.end?.snap;

// 1. mirror
if (live) {
  const res = await runReplay(R, F, { mode: 'mirror' });
  const c = compareMirror(R, res);
  out.mirror = { ...c, rows: undefined };
  say(`\n1. MIRROR (replay with the live run's own random draws):`);
  say(`   live trades ${c.liveTrades}, replay trades ${c.replayTrades}; identical sequence: ${c.identicalTrades}${c.identicalTrades ? '' : ' (first difference at #' + c.firstDiff + ')'}`);
  say(`   all ${c.rows.length} live agents' final equity and closed-trade counts equal: ${c.agentsSame}; total P&L live ${c.livePnl} vs replay ${c.replayPnl} SOL`);
  say(`   random draws unused ${c.rngUnder} ticks, requested beyond the recording ${c.rngOver}; recorded error ticks ${c.errTicks}`);
  for (const r of c.rows.filter(r => !r.same)) say(`   DIFF ${r.name}: live ${r.live} (${r.liveClosed}) vs replay ${r.replay} (${r.replayClosed})`);
  if (res._engine) { const E = res._engine; out.mirror.gapTicks = res.gap; out.mirror.stickyKept = res.stickyKept; out.mirror.ghostAdds = res.ghostAdds; }
}

// 2. determinism
{
  const archs = R.hdr.agents.map(a => ({ squad: a.squad, genes: a.genes, style: a.style, key: a.name }));
  const o = { mode: 'evolve', seed: 5, agents: archs };
  const a = await runReplay(R, F, o), b = await runReplay(R, F, o), c = await runReplay(R, F, { ...o, seed: 6 });
  const lab = new Lab(file, { workers: 2 }); await lab.ready;
  const [w1, w2] = await lab.all([o, o]);
  lab.close();
  out.determinism = { sameSeedTwice: digest(a) === digest(b), workerEqualsMain: digest(w1) === digest(a) && digest(w2) === digest(a), otherSeedDiffers: digest(c) !== digest(a), digest: digest(a) };
  say(`\n2. DETERMINISM (evolution on, ${archs.length} agents): same seed twice ${digest(a) === digest(b) ? 'IDENTICAL' : 'DIFFERENT'} (${digest(a)}); worker threads vs main thread ${out.determinism.workerEqualsMain ? 'IDENTICAL' : 'DIFFERENT'}; seed 6 ${out.determinism.otherSeedDiffers ? 'differs (as it should)' : 'SAME (suspicious)'}`);
}

// 3. landing randomness
if (live) {
  const agents = R.hdr.agents.map(a => ({ squad: a.squad, genes: a.genes, style: a.style, key: a.name }));
  const lab = new Lab(file, { workers: 2 }); await lab.ready;
  const seeds = Array.from({ length: NS }, (_, i) => 500 + i);
  const full = await lab.all(seeds.map(seed => ({ mode: 'evolve', seed, agents })));
  const T0 = 590, early = await lab.all(seeds.map(seed => ({ mode: 'evolve', seed, agents, to: T0 })));
  lab.close();
  const tot = full.map(r => totalPnl(r));
  const lp = live.totals.pnl, below = tot.filter(x => x <= lp).length;
  say(`\n3. LANDING RANDOMNESS (live starting population, evolution on, ${NS} seeds):`);
  say(`   whole run total P&L: live ${lp.toFixed(2)} SOL; replays mean ${mean(tot).toFixed(2)}, sd ${stdev(tot).toFixed(2)}, range ${Math.min(...tot).toFixed(2)}..${Math.max(...tot).toFixed(2)}; live sits at the ${Math.round(100 * below / NS)}th percentile of the replays`);
  const lt = live.trades.filter(t => t.side === 'SELL');
  const t0 = R.tFirst;
  const names = R.hdr.agents.map(a => a.name);
  const livePnl = Object.fromEntries(names.map(n => [n, sum(lt.filter(t => t.agent === n && t.t - t0 <= T0 * 1000).map(t => t.pnl))]));
  const liveN = Object.fromEntries(names.map(n => [n, lt.filter(t => t.agent === n && t.t - t0 <= T0 * 1000).length]));
  const repPnl = names.map(n => mean(early.map(r => sum(r.trades.filter(t => t[1] === n && t[4] !== 'FAIL').map(t => t[5])))));
  const repN = names.map(n => mean(early.map(r => r.trades.filter(t => t[1] === n && t[4] !== 'FAIL').length)));
  // (agent, mint) closed-trade overlap in the first 10 minutes (before evolution can change the population)
  const liveSet = new Set(lt.filter(t => t.t - t0 <= T0 * 1000).map(t => t.agent + '|' + t.mint));
  const ov = early.map(r => { const s = new Set(r.trades.filter(t => t[4] !== 'FAIL').map(t => t[1] + '|' + t[3])); let both = 0; for (const k of s) if (liveSet.has(k)) both++; return { rep: s.size, both }; });
  say(`   first ${T0}s (same 12 agents, before any evaluation): live closed ${sum(Object.values(liveN))} trades, replays mean ${mean(early.map(r => r.trades.filter(t => t[4] !== 'FAIL').length)).toFixed(1)}`);
  say(`   per-agent closed-trade count: live vs mean replay correlation ${pearson(names.map(n => liveN[n]), repN).toFixed(2)}; per-agent realized P&L correlation ${pearson(names.map(n => livePnl[n]), repPnl).toFixed(2)}`);
  say(`   same (agent, coin) closed trade as the live run: ${(100 * sum(ov.map(o => o.both)) / Math.max(1, sum(ov.map(o => o.rep)))).toFixed(0)}% of the replay's trades exist live; ${(100 * mean(ov.map(o => o.both)) / Math.max(1, liveSet.size)).toFixed(0)}% of the live trades appear in a replay`);
  out.landing = { seeds: NS, livePnl: lp, replayMean: mean(tot), replaySd: stdev(tot), replayMin: Math.min(...tot), replayMax: Math.max(...tot), livePercentile: below / NS,
    early: { liveTrades: sum(Object.values(liveN)), replayTrades: mean(early.map(r => r.trades.filter(t => t[4] !== 'FAIL').length)), corrN: pearson(names.map(n => liveN[n]), repN), corrPnl: pearson(names.map(n => livePnl[n]), repPnl) } };
}
if (A.out) { fs.mkdirSync(path.dirname(path.resolve(A.out)), { recursive: true }); fs.writeFileSync(path.resolve(A.out), JSON.stringify(out, null, 1)); }
