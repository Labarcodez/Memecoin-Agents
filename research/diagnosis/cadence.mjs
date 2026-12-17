import { reconstruct } from './recon.mjs';
const q = (a, p) => a.sort((x, y) => x - y)[Math.floor(a.length * p)];
for (const f of ['../backtest/rec/market-60m.ndjson.gz', '../backtest/rec/market-wallet-45m.ndjson.gz']) {
  const m = reconstruct(f); const gaps = []; const srcs = {}; let held = 0;
  for (const tk of m.toks) { srcs[tk.src] = (srcs[tk.src] || 0) + 1; let last = null; for (const p of tk.pts) { if (last && p[1] !== last[1]) gaps.push((p[0] - last[0]) / 1000); if (!last || p[1] !== last[1]) last = p; } }
  console.log(f.split('/').pop(), 'distinct-price-change intervals n', gaps.length, 'median', q(gaps, .5).toFixed(1) + 's', 'p25', q(gaps, .25).toFixed(1), 'p75', q(gaps, .75).toFixed(1), 'p90', q(gaps, .9).toFixed(1), ' src', JSON.stringify(srcs));
}
