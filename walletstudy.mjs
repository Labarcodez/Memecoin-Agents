// Launch-feature study on a recording made with the creator/dev-buy fields (node walletstudy.mjs rec/file.ndjson.gz).
// Rebuilds each token's price history from the recording, then asks: does any launch feature predict the forward
// return of a buy made `age` seconds after launch, after round-trip costs? Train = earlier half of launches, test = later half.
// Paper research only. A feature counts as an edge only if its group beats the rest in BOTH halves with a t-stat above 2 in the pooled sample.
import { loadRecording, mean, stdev } from './replay.mjs';

const file = process.argv[2];
const R = loadRecording(file);
const toks = new Map(); // id -> token record
const byMint = new Map();
function addTok(id, f, hist) {
  const t = { id, ...f, log: [], first: null };
  if (Array.isArray(hist)) for (const e of hist) t.log.push(e === 1 ? [f.updatedAt, f.price, f.q] : e.slice());
  toks.set(id, t); if (f.mint && !byMint.has(f.mint)) byMint.set(f.mint, t);
}
function applyDelta(t, hd) {
  if (!hd) return;
  if (hd.h) for (const e of hd.h) t.log.push(e === 1 ? [t.updatedAt, t.price, t.q] : e.slice());
}
for (const r of R.ticks) {
  for (const [id, f, h] of r.a || []) addTok(id, f, h);
  for (const [id, ch, hd] of r.f || []) { const t = toks.get(id); if (!t) continue; Object.assign(t, ch); applyDelta(t, hd); }
}
for (const r of R.recs) if (r.k === 'sh') for (const [id, ch, hd] of r.f || []) { const t = toks.get(id); if (!t) continue; Object.assign(t, ch); applyDelta(t, hd); }

const all = [...byMint.values()].filter(t => t.venue === 'curve' && t.createdAt && t.log.length > 3);
const withCreator = all.filter(t => t.creator);
console.log(`recording ${file}: ${R.ticks.length} ticks, ${((R.tLast - R.tFirst) / 60e3).toFixed(1)} min; ${byMint.size} tokens, ${all.length} curve tokens with history, ${withCreator.length} with creator`);

// serial launchers: creators with more than one launch in the recording (count launches seen strictly before this one)
const seenBy = new Map();
withCreator.sort((a, b) => a.createdAt - b.createdAt);
for (const t of withCreator) { t.priorLaunches = seenBy.get(t.creator) || 0; seenBy.set(t.creator, t.priorLaunches + 1); }
const totalByCreator = seenBy;

const COST = 0.03; // round trip: 2 x 1.25% curve fee + priority/base fee on a small position
const priceAt = (t, ts) => { let p = null; for (const e of t.log) { if (e[0] > ts) break; if (e[1] > 0) p = e; } return p; };
function forward(t, ageS, holdS, stop = 0.3, tp = 1.0) {
  const e0 = t.log.find(e => e[1] > 0 && e[0] - t.createdAt >= ageS * 1000);
  if (!e0) return null;
  const tEnd = e0[0] + holdS * 1000, last = t.log[t.log.length - 1];
  if (last[0] < tEnd) return null; // not observed for the full hold
  let exit = null;
  for (const e of t.log) {
    if (e[0] <= e0[0] || e[1] <= 0) continue;
    const r = e[1] / e0[1] - 1;
    if (r <= -stop) { exit = r; break; }
    if (r >= tp) { exit = r; break; }
    if (e[0] >= tEnd) { exit = r; break; }
  }
  if (exit === null) return null;
  return { r: exit - COST, early: (() => { const e30 = priceAt(t, t.createdAt + 30000); const first = t.log.find(e => e[1] > 0); return e30 && first ? e30[1] / first[1] - 1 : null; })() };
}

const feats = {
  'devBuy>0': t => t.devBuy > 0,
  'devBuy>=1 SOL': t => t.devBuy >= 1,
  'devBuy>=2.5 SOL': t => t.devBuy >= 2.5,
  'devBuy=0': t => t.devBuy === 0,
  'serial launcher (>=1 prior)': t => t.priorLaunches >= 1,
  'first-time creator': t => t.priorLaunches === 0 && totalByCreator.get(t.creator) === 1,
  'mayhem': t => !!t.mayhem,
  'not mayhem': t => !t.mayhem,
  'cashback': t => !!t.cashback,
};
const T = (xs) => { const n = xs.length; if (n < 2) return 0; return mean(xs) / (stdev(xs) / Math.sqrt(n) || 1e9); };
const fmt = (xs) => xs.length ? `n ${String(xs.length).padStart(3)} mean ${(mean(xs) * 100).toFixed(1).padStart(6)}% win ${(xs.filter(x => x > 0).length / xs.length * 100).toFixed(0).padStart(3)}% t ${T(xs).toFixed(1).padStart(5)}` : 'n   0';
const cut = withCreator[Math.floor(withCreator.length / 2)]?.createdAt || 0;

for (const [ageS, holdS] of [[20, 60], [45, 120], [90, 300]]) {
  console.log(`\n=== buy ${ageS}s after launch, hold up to ${holdS}s (stop -30%, target +100%), costs ${COST * 100}% ===`);
  const rows = withCreator.map(t => ({ t, f: forward(t, ageS, holdS) })).filter(x => x.f);
  const base = rows.map(x => x.f.r);
  console.log(`all launches        ${fmt(base)}`);
  console.log(`  train (first half) ${fmt(rows.filter(x => x.t.createdAt < cut).map(x => x.f.r))} | test ${fmt(rows.filter(x => x.t.createdAt >= cut).map(x => x.f.r))}`);
  for (const [name, fn] of Object.entries(feats)) {
    const g = rows.filter(x => fn(x.t)), o = rows.filter(x => !fn(x.t));
    const gt = g.filter(x => x.t.createdAt < cut).map(x => x.f.r), gs = g.filter(x => x.t.createdAt >= cut).map(x => x.f.r);
    console.log(`${name.padEnd(28)} ${fmt(g.map(x => x.f.r))} | train ${(mean(gt) * 100 || 0).toFixed(1)}% (n${gt.length}) test ${(mean(gs) * 100 || 0).toFixed(1)}% (n${gs.length}) | rest ${(mean(o.map(x => x.f.r)) * 100 || 0).toFixed(1)}%`);
  }
  // early path: tokens that already ran or already dumped in the first 30 s
  for (const [name, fn] of [['early +10% by 30s', x => x.f.early > 0.1], ['early -10% by 30s', x => x.f.early < -0.1], ['early flat (±10%)', x => Math.abs(x.f.early) <= 0.1]]) {
    const g = rows.filter(x => x.f.early !== null && fn(x));
    const gt = g.filter(x => x.t.createdAt < cut).map(x => x.f.r), gs = g.filter(x => x.t.createdAt >= cut).map(x => x.f.r);
    console.log(`${name.padEnd(28)} ${fmt(g.map(x => x.f.r))} | train ${(mean(gt) * 100 || 0).toFixed(1)}% (n${gt.length}) test ${(mean(gs) * 100 || 0).toFixed(1)}% (n${gs.length})`);
  }
}
const dev = withCreator.map(t => t.devBuy);
console.log(`\ndev buy sizes: ${dev.filter(x => x === 0).length} zero, ${dev.filter(x => x > 0 && x < 1).length} under 1 SOL, ${dev.filter(x => x >= 1 && x < 2.5).length} 1-2.5, ${dev.filter(x => x >= 2.5).length} above 2.5 SOL; creators with >1 launch: ${[...totalByCreator.values()].filter(n => n > 1).length} of ${totalByCreator.size}`);
