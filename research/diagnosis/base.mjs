// Baseline: random entries on recorded tokens, fixed hold, gross vs net of round-trip costs. No agents, no strategy.
import { reconstruct } from './recon.mjs';
const files = ['../backtest/rec/market-60m.ndjson.gz', '../backtest/rec/market-wallet-45m.ndjson.gz'];
const mean = x => x.reduce((a, b) => a + b, 0) / (x.length || 1);
const sd = x => { const m = mean(x); return Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, x.length - 1)); };
let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const priceAt = (pts, t) => { let lo = 0, hi = pts.length - 1; if (t < pts[0][0] || t > pts[hi][0]) return null; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (pts[m][0] <= t) lo = m; else hi = m - 1; } return pts[lo][1]; };
const rows = [];
for (const f of files) {
  const m = reconstruct(f);
  for (const tk of m.toks) {
    if (tk.pts.length < 20) continue;
    const pts = tk.pts; const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
    for (let i = 0; i < 40; i++) {
      const te = t0 + rnd() * (t1 - t0);
      const p0 = priceAt(pts, te); if (!p0) continue;
      const mc = pts.find(p => p[0] >= te)?.[2];
      const venue = pts.find(p => p[0] >= te)?.[6];
      for (const H of [15, 30, 60, 120, 300, 600]) {
        const p1 = priceAt(pts, te + H * 1000); if (!p1) continue;
        rows.push({ f, H, mc, venue, r: p1 / p0 - 1, age: (te - tk.firstSeen) / 1000 });
      }
    }
  }
}
console.log('n rows', rows.length);
const RT_CURVE = 0.0125 * 2; // 1.25% each way pump.fun curve fee; AMM 0.25%+? use measured separately
for (const venue of ['curve', 'amm']) for (const H of [15, 30, 60, 120, 300, 600]) {
  const s = rows.filter(r => r.H === H && r.venue === venue); if (s.length < 30) continue;
  const g = s.map(r => r.r);
  console.log(venue.padEnd(6), 'hold', String(H).padStart(3) + 's', 'n', String(s.length).padStart(6), 'gross mean', (mean(g) * 100).toFixed(2) + '%', 'median', (g.sort((a, b) => a - b)[g.length >> 1] * 100).toFixed(2) + '%', 'win%', (g.filter(x => x > 0).length / g.length * 100).toFixed(0), 'p10', (g[Math.floor(g.length * .1)] * 100).toFixed(1), 'p90', (g[Math.floor(g.length * .9)] * 100).toFixed(1));
}
