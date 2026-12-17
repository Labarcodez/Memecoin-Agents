import { loadRecording, buildEngine, runReplay, archetypeAgents } from '/home/claude/work/backtest/replay.mjs';
const factory = await buildEngine('/home/claude/work/backtest/arena.mjs');
const recs = ['market-60m', 'market-wallet-45m'].map(n => loadRecording(`/home/claude/work/backtest/rec/${n}.ndjson.gz`));
const mean = x => x.reduce((a, b) => a + b, 0) / (x.length || 1);
const NOFEE = { CURVE_FEE: 0, AMM_FEE: 0, BASE_FEE_LAMPORTS: 0, JITO: false, ATA_RENT: 0, ACCT_RENT: 0, PLATFORM_FEE: 0 };
async function run(cfg) { const all = []; for (const R of recs) for (const seed of [1, 2, 3]) { const res = await runReplay(R, factory, { agents: archetypeAgents(R.hdr.ARCHETYPES), mode: 'fixed', seed, cfg, learn: false }); for (const t of res.trades) if (t[4] !== 'FAIL') all.push({ sq: t[2], reason: t[4], ret: t[6], pnl: t[5], mint: t[3], key: t[1], seed, rec: R.file }); } return all; }
const real = await run({ START_SOL: 10 }), nofee = await run({ START_SOL: 10, ...NOFEE });
const stat = (L) => { const r = L.map(x => x.ret), w = r.filter(x => x > 0), l = r.filter(x => x <= 0); return { n: L.length, avg: mean(r), win: w.length / (r.length || 1), avgW: mean(w), avgL: mean(l), pf: w.reduce((a, b) => a + b, 0) / Math.abs(l.reduce((a, b) => a + b, 0) || 1) }; };
const f = x => (x * 100).toFixed(1) + '%';
for (const sq of ['NEW', 'FINAL', 'MIGRATED']) {
  const a = stat(real.filter(x => x.sq === sq)), b = stat(nofee.filter(x => x.sq === sq));
  const be = -a.avgL / (a.avgW - a.avgL); // win rate needed to break even given these payoffs
  console.log(`${sq.padEnd(9)} n=${a.n}  avg/trade REAL ${f(a.avg)}  NO-FEES ${f(b.avg)}  => fees/costs-of-protocol ${f(b.avg - a.avg)} per trade | win ${f(a.win)} avgWin ${f(a.avgW)} avgLoss ${f(a.avgL)} PF ${a.pf.toFixed(2)} | breakeven win rate at these payoffs ${f(be)}`);
}
console.log('\nBy exit reason (REAL costs), per squad: n, avg ret, share of trades, share of total loss');
for (const sq of ['NEW', 'FINAL', 'MIGRATED']) {
  const L = real.filter(x => x.sq === sq), tot = L.reduce((a, x) => a + x.pnl, 0); const g = {};
  for (const x of L) (g[x.reason] ||= []).push(x);
  console.log(' ' + sq + ' total pnl ' + tot.toFixed(2));
  for (const [k, v] of Object.entries(g).sort((a, b) => b[1].length - a[1].length)) console.log(`   ${k.padEnd(20)} n=${String(v.length).padStart(4)} (${f(v.length / L.length)})  avg ${f(mean(v.map(x => x.ret)))}  pnl ${v.reduce((a, x) => a + x.pnl, 0).toFixed(2)}`);
}
// concentration: how many distinct tokens produce the profits
const byTok = {}; for (const x of real) { const k = x.rec + x.mint; byTok[k] = (byTok[k] || 0) + x.pnl; }
const toks = Object.values(byTok).sort((a, b) => b - a); const pos = toks.filter(x => x > 0).reduce((a, b) => a + b, 0), neg = toks.filter(x => x < 0).reduce((a, b) => a + b, 0);
console.log(`\ntokens traded ${toks.length}; profitable tokens ${toks.filter(x => x > 0).length}; gross winners +${pos.toFixed(1)} vs losers ${neg.toFixed(1)} SOL; top-3 tokens = ${(toks.slice(0, 3).reduce((a, b) => a + b, 0)).toFixed(1)} SOL`);
