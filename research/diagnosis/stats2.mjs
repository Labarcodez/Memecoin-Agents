import { loadRecording, buildEngine, runReplay, archetypeAgents } from '/home/claude/work/backtest/replay.mjs';
import fs from 'node:fs';
const factory = await buildEngine('/home/claude/work/backtest/arena.mjs');
const recs = ['market-60m', 'market-wallet-45m'].map(n => loadRecording(`/home/claude/work/backtest/rec/${n}.ndjson.gz`));
const mean = x => x.reduce((a, b) => a + b, 0) / (x.length || 1);
const sd = x => { const m = mean(x); return Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, x.length - 1)); };
const slOf = {}; for (const R of recs) for (const a of archetypeAgents(R.hdr.ARCHETYPES)) slOf[a.key] = a.genes.sl;
const all = [];
for (const R of recs) for (const seed of [1, 2, 3]) { const res = await runReplay(R, factory, { agents: archetypeAgents(R.hdr.ARCHETYPES), mode: 'fixed', seed, cfg: { START_SOL: 10 }, learn: false }); for (const t of res.trades) if (t[4] !== 'FAIL') all.push({ sq: t[2], reason: t[4], ret: t[6], pnl: t[5], key: t[1] }); }
fs.writeFileSync('trades.json', JSON.stringify(all));
const f = x => (x * 100).toFixed(1) + '%';
console.log('STOP-LOSS SHORTFALL (actual stop return vs planned -sl):');
let totalGapPerTrade = {};
for (const sq of ['NEW', 'FINAL', 'MIGRATED']) {
  const L = all.filter(x => x.sq === sq), S = L.filter(x => x.reason === 'stop-loss');
  const planned = mean(S.map(x => -(slOf[x.key] ?? 0.2))), actual = mean(S.map(x => x.ret));
  const gap = (actual - planned) * S.length / L.length; totalGapPerTrade[sq] = gap;
  console.log(`  ${sq.padEnd(9)} stops ${S.length}/${L.length}  planned ${f(planned)}  actual ${f(actual)}  gap ${f(actual - planned)} per stop => ${f(gap)} per trade (all trades)`);
}
const ALL = all.map(x => x.ret); const SD = sd(ALL);
console.log('\nper-trade return SD (all squads):', f(SD), ' mean', f(mean(ALL)));
for (const sq of ['NEW', 'FINAL', 'MIGRATED']) console.log('  SD', sq, f(sd(all.filter(x => x.sq === sq).map(x => x.ret))));
// P(agent with TRUE mean mu passes an exam of n trades with realized mean > 0)
const Phi = z => { const t = 1 / (1 + 0.2316419 * Math.abs(z)); const d = 0.3989423 * Math.exp(-z * z / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; };
console.log('\nEXAM LUCK: chance an agent whose TRUE edge is mu per trade shows a positive average over n trades (SD ' + f(SD) + ')');
for (const n of [3, 12, 30, 60]) console.log('  n=' + String(n).padStart(2) + ': ' + [-0.10, -0.03, 0, 0.03, 0.06].map(mu => `mu ${f(mu).padStart(6)} -> ${(100 * (1 - Phi((0 - mu) / (SD / Math.sqrt(n)))) ).toFixed(0)}%`).join('   '));
console.log('\nTRADES NEEDED to detect a true edge of X per trade at 95% confidence/80% power, one test only:');
for (const e of [0.02, 0.03, 0.05, 0.10]) console.log('  edge ' + f(e) + ': n = ' + Math.ceil(((1.645 + 0.84) * SD / e) ** 2));
