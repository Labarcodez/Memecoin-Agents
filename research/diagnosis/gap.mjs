// Overshoot of a -20% stop as a function of how often price is observed, on recorded token paths (marginal price, no sell impact)
import { reconstruct } from './recon.mjs';
let seed = 777; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const mean = x => x.reduce((a, b) => a + b, 0) / (x.length || 1);
const files = ['../backtest/rec/market-60m.ndjson.gz', '../backtest/rec/market-wallet-45m.ndjson.gz'];
// resample each token path to a 1.5 s grid (the recorder's tick), forward fill
const paths = [];
for (const f of files) { const m = reconstruct(f); for (const tk of m.toks) { if (tk.pts.length < 30) continue; const pts = tk.pts; const grid = []; let j = 0; for (let t = pts[0][0]; t <= pts[pts.length - 1][0]; t += 1500) { while (j + 1 < pts.length && pts[j + 1][0] <= t) j++; grid.push(pts[j][1]); } paths.push(grid); } }
console.log('tokens', paths.length, 'grid points', paths.reduce((a, g) => a + g.length, 0));
const SL = 0.20;
for (const k of [1, 2, 4, 8, 16]) { // observe every k grid steps (k*1.5 s)
  const fills = []; let stopped = 0, entries = 0;
  for (const g of paths) for (let r = 0; r < 12; r++) {
    const i0 = Math.floor(rnd() * (g.length - 40)); if (i0 < 0) continue; const p0 = g[i0]; if (!(p0 > 0)) continue; entries++;
    for (let i = i0 + k; i < Math.min(g.length, i0 + 400); i += k) { const ret = g[i] / p0 - 1; if (ret <= -SL) { fills.push(ret); stopped++; break; } }
  }
  const over = fills.map(x => x + SL); // negative = beyond the stop
  const sorted = fills.slice().sort((a, b) => a - b);
  console.log(`observe every ${(k * 1.5).toFixed(1).padStart(4)}s: stops hit ${stopped}/${entries}  mean fill ${(mean(fills) * 100).toFixed(1)}% (planned -20%)  mean overshoot ${(mean(over) * 100).toFixed(1)}pts  median fill ${(sorted[sorted.length >> 1] * 100).toFixed(1)}%  share worse than -35%: ${(fills.filter(x => x < -0.35).length / fills.length * 100).toFixed(0)}%`);
}
