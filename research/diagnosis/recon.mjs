// Rebuild per-token price paths from the recorder's tick stream (read-only analysis, no engine, no network)
import { loadRecording } from '../backtest/replay.mjs';
export function reconstruct(file) {
  const R = loadRecording(file); const toks = new Map(); // id -> {mint, venue, firstT, pts:[[t, price, mcap, progress, vSol, quoteR, venue]], ...}
  const cur = new Map(); // id -> state
  for (const tk of R.ticks) {
    const t = tk.R;
    for (const id of tk.d || []) { const s = cur.get(id); if (s) s.dropAt = t; cur.delete(id); }
    for (const [id, f] of tk.a || []) { const s = { ...f, id, firstT: t, pts: [], hist: null }; cur.set(id, s); toks.set(id, s); }
    for (const e of tk.f || []) { const s = cur.get(e[0]); if (s) Object.assign(s, e[1]); }
    for (const [id, s] of cur) {
      if (!(s.price > 0)) continue;
      const last = s.pts[s.pts.length - 1];
      if (!last || last[0] !== t) s.pts.push([t, s.price, s.mcap, s.progress, s.vSol, s.quoteR, s.venue, s.vTok, s.baseR]);
    }
  }
  return { R, toks: [...toks.values()], t0: R.tFirst, t1: R.tLast };
}
if (process.argv[1].endsWith('recon.mjs')) {
  for (const f of process.argv.slice(2)) {
    const m = reconstruct(f); const L = m.toks.filter(t => t.pts.length > 5);
    console.log(f.split('/').pop(), 'ticks', m.R.ticks.length, 'span min', ((m.t1 - m.t0) / 60000).toFixed(1), 'tokens', m.toks.length, 'with>5pts', L.length);
    const v = {}; for (const t of L) { const k = t.pts[0][6] + (t.pts.some(p => p[6] === 'amm') ? '>amm' : ''); v[k] = (v[k] || 0) + 1; } console.log(' venues', v);
    const s = L[Math.floor(L.length / 2)]; console.log(' sample', JSON.stringify({ ...s, pts: s.pts.slice(0, 2), n: s.pts.length }).slice(0, 700));
  }
}
