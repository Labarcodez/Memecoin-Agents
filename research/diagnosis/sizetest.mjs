import { loadRecording, buildEngine, runReplay, archetypeAgents, sum } from '/home/claude/work/backtest/replay.mjs';
const factory = await buildEngine('/home/claude/work/backtest/arena.mjs');
const recs = ['market-60m', 'market-wallet-45m'].map(n => loadRecording(`/home/claude/work/backtest/rec/${n}.ndjson.gz`));
const F0 = factory.createEngine ? null : null;
for (const start of [10, 3, 1, 0.5]) {
  let pnl = 0, vol = 0, n = 0, wins = 0; const bySq = {};
  for (const R of recs) for (const seed of [1, 2, 3]) {
    const res = await runReplay(R, factory, { agents: archetypeAgents(R.hdr.ARCHETYPES), mode: 'fixed', seed, cfg: { START_SOL: start }, learn: false });
    for (const a of res.agents) { pnl += a.pnl; }
    for (const t of res.trades) if (t[4] !== 'FAIL') { n++; if (t[5] > 0) wins++; vol += (t[7] - t[5]); const s = t[2]; (bySq[s] ||= { n: 0, pnl: 0, vol: 0 }); bySq[s].n++; bySq[s].pnl += t[5]; bySq[s].vol += (t[7] - t[5]); }
  }
  console.log(`START_SOL ${start}: net pnl ${(pnl / 6).toFixed(3)} SOL per run, ${n} closed trades, win ${(wins / n * 100).toFixed(1)}%, pnl/entry-cost ${(pnl / vol * 100).toFixed(2)}%  ` + Object.entries(bySq).map(([k, v]) => `${k}:${(v.pnl / v.vol * 100).toFixed(1)}%(${v.n})`).join(' '));
}
