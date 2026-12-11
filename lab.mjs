// Research harness on top of replay.mjs: a pool of worker threads that each load the recording and the engine once and
// run replay tasks, plus the entry-rule registry and the statistics helpers used by research.mjs.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadRecording, buildEngine, runReplay, makeRng, hashStr, sum, mean, stdev } from './replay.mjs';

// ------------------------------------------------------------------ entry rules (research candidates)
// Each rule only ADDS a condition on top of the genome's own entry test (it never widens it). ctx = {feat, now, priced}.
// A rule is {name, k: threshold}. Rules are plain data so they can be sent to workers.
const spread = (t, win, ctx) => ctx.feat(t, win);
export const RULES = {
  // price is still rising over the last `win` seconds (the move is not already over)
  stillUp: (a, t, c, p) => c.feat(t, p.win).chg > p.min,
  // do not chase a vertical move: price change over the last `win` s is below max
  noChase: (a, t, c, p) => c.feat(t, p.win).chg < p.max,
  // buying pressure right now: net SOL inflow over the last `win` s at least `min`
  flowNow: (a, t, c, p) => c.feat(t, p.win).inflow >= p.min,
  // liquidity: SOL reserve behind the price (curve virtual SOL or pool quote reserve) at least `min`
  minDepth: (a, t, c, p) => (t.venue === 'curve' ? t.vSol : t.quoteR) >= p.min,
  // seen for at least `s` seconds (let the first noisy seconds pass)
  minSeen: (a, t, c, p) => (c.now() - t.firstSeen) / 1000 >= p.s,
  // round trip impact: price impact of an entry of the agent's size must stay below `max` (fraction)
  maxImpact: (a, t, c, p) => {
    const size = a.cash * 0 + a.eq * a.genes.sizePct; const net = size * 0.9875;
    const pool = t.venue === 'curve' ? t.vSol : t.quoteR; return net / pool < p.max;
  },
  // not yet bonded too far for the squad's own sizing: curve progress below `max`
  maxProgress: (a, t, c, p) => t.venue !== 'curve' || t.progress <= p.max,
  // calm: the price range over the last 30 s (high/low - 1) is below `max`
  calm: (a, t, c, p) => {
    const T = c.now() - 30000; let hi = 0, lo = Infinity;
    for (let i = t.hist.length - 1; i >= 0 && t.hist[i][0] >= T; i--) { const x = t.hist[i][1]; if (x > hi) hi = x; if (x < lo) lo = x; }
    return hi === 0 || hi / lo - 1 < p.max;
  },
};
RULES.minAgeS = (a, t, c, p) => (c.now() - (t.migratedAt || t.createdAt)) / 1000 >= p.s; // seconds since graduation (amm) or creation (curve)
RULES.minMcapSol = (a, t, c, p) => t.mcap >= p.min; // market cap in SOL (price x 1B supply) at least `min`
RULES.maxMcapSol = (a, t, c, p) => t.mcap <= p.max;
// r.squads (optional): the rule only applies to agents of those squads. `byKey` gives extra rules per agent key, so many
// variants can run side by side in one population (agents never interact).
export function makeEntryExtra(rules, byKey) {
  const compile = rs => (rs && rs.length ? rs.map(r => [RULES[r.name], r]) : null);
  const g = compile(rules), bk = byKey ? Object.fromEntries(Object.entries(byKey).map(([k, v]) => [k, compile(v)])) : null;
  if (!g && !bk) return null;
  return (a, t, ctx) => {
    for (const list of [g, bk && bk[a.key]]) if (list) for (const [f, p] of list) { if (p.squads && !p.squads.includes(a.squad)) continue; if (!f(a, t, ctx, p)) return false; }
    return true;
  };
}
// Exit-side experiments, as plain data: {stopMult, stopGrace:{s, sl2}, sellTol:{mode:'escalate'|'wide', k, cap}, squads}
// `global` applies to every agent, `byKey[key]` overrides it for one agent.
export function makeExitMods(global, byKey) {
  if (!global && !byKey) return {};
  const mods = a => (byKey && byKey[a.key]) || global || null;
  const any = k => (global && global[k]) || (byKey && Object.values(byKey).some(m => m && m[k]));
  const out = {};
  if (any('stopMult') || any('stopGrace')) out.stopSl = (a, p, held) => {
    const m = mods(a); if (!m || (m.squads && !m.squads.includes(a.squad))) return a.genes.sl;
    if (m.stopGrace && held < m.stopGrace.s) return m.stopGrace.sl2 ?? Infinity;
    return Math.min(0.99, a.genes.sl * (m.stopMult || 1));
  };
  if (any('sellTol')) out.sellTol = (a, p, o) => {
    const m0 = mods(a), base = a.genes.slip, m = m0 && m0.sellTol;
    if (!m || o.reason !== 'stop-loss' || (m0.squads && !m0.squads.includes(a.squad))) return base;
    if (m.mode === 'wide') return Math.max(base, m.cap ?? 0.9);
    return Math.min(m.cap ?? 0.9, Math.max(base, base * (1 + (m.k ?? 1) * (p.fails || 0))));
  };
  return out;
}

// ------------------------------------------------------------------ worker pool
if (!isMainThread && workerData?.lab) {
  const R = loadRecording(workerData.file), F = await buildEngine(workerData.engine);
  parentPort.on('message', async ({ id, task }) => {
    try {
      const res = await runReplay(R, F, { ...task, entryExtra: makeEntryExtra(task.rules, task.ruleByKey), ...makeExitMods(task.mods, task.modsByKey) });
      delete res._engine;
      parentPort.postMessage({ id, res });
    } catch (e) { parentPort.postMessage({ id, err: String(e.stack || e) }); }
  });
  parentPort.postMessage({ ready: true });
}

export class Lab {
  constructor(file, { workers = Math.max(1, os.cpus().length), engine } = {}) {
    this.file = file; this.pending = new Map(); this.nextId = 1; this.queue = []; this.idle = []; this.ws = [];
    this.ready = Promise.all(Array.from({ length: workers }, () => new Promise((resolve, reject) => {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { lab: true, file, engine } });
      w.on('message', m => { if (m.ready) { this.idle.push(w); resolve(); this._pump(); return; } const p = this.pending.get(m.id); this.pending.delete(m.id); this.idle.push(w); this._pump(); if (m.err) p.reject(new Error(m.err)); else p.resolve(m.res); });
      w.on('error', e => { reject(e); for (const p of this.pending.values()) p.reject(e); });
      this.ws.push(w);
    })));
  }
  _pump() { while (this.idle.length && this.queue.length) { const w = this.idle.pop(), j = this.queue.shift(); w.postMessage({ id: j.id, task: j.task }); } }
  run(task) { return new Promise((resolve, reject) => { const id = this.nextId++; this.pending.set(id, { resolve, reject }); this.queue.push({ id, task }); this._pump(); }); }
  async all(tasks, onDone) { await this.ready; let n = 0; return Promise.all(tasks.map(t => this.run(t).then(r => { onDone?.(++n, tasks.length); return r; }))); }
  close() { for (const w of this.ws) w.terminate(); }
}

// ------------------------------------------------------------------ genome helpers
export function sampleGenome(GENES, squad, rng) {
  const g = {};
  for (const [k, [lo, hi, kind]] of Object.entries(GENES[squad])) { const v = lo + rng() * (hi - lo); g[k] = kind === 'int' ? Math.round(v) : v; }
  return g;
}
// nudge one gene by ~25% of its value (at least 8% of its range), both directions; clamped by the engine's fixGenes
export function nudges(GENES, squad, genes) {
  const out = [];
  for (const [k, [lo, hi, kind]] of Object.entries(GENES[squad])) {
    const d = Math.max(0.25 * Math.abs(genes[k]), 0.08 * (hi - lo));
    for (const sgn of [-1, 1]) { let v = genes[k] + sgn * d; v = Math.min(hi, Math.max(lo, v)); if (kind === 'int') v = Math.round(v); if (Math.abs(v - genes[k]) > 1e-9) out.push({ gene: k, dir: sgn, value: v }); }
  }
  return out;
}

// ------------------------------------------------------------------ statistics
export const median = xs => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export function ranks(xs) {
  const idx = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]), r = new Array(xs.length);
  for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; const avg = (i + j) / 2 + 1; for (let k = i; k <= j; k++) r[idx[k][1]] = avg; i = j + 1; }
  return r;
}
export function pearson(x, y) {
  const mx = mean(x), my = mean(y); let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}
export const spearman = (x, y) => pearson(ranks(x), ranks(y));
// Bootstrap over clusters (a cluster = all trades on one coin, since several agents trade the same coin):
// returns the mean of `val` over trades with a 95% interval.
export function clusterBoot(trades, val, key, B = 2000, seed = 7) {
  const groups = new Map();
  for (const t of trades) { const k = key(t); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(val(t)); }
  const G = [...groups.values()].map(v => [sum(v), v.length]);
  const n = sum(G.map(g => g[1])), m = n ? sum(G.map(g => g[0])) / n : 0;
  if (G.length < 2) return { n, clusters: G.length, mean: m, lo: NaN, hi: NaN, se: NaN };
  const rng = makeRng(seed), ms = [];
  for (let b = 0; b < B; b++) { let s = 0, c = 0; for (let i = 0; i < G.length; i++) { const g = G[Math.floor(rng() * G.length)]; s += g[0]; c += g[1]; } ms.push(c ? s / c : 0); }
  ms.sort((a, b) => a - b);
  return { n, clusters: G.length, mean: m, lo: ms[Math.floor(0.025 * B)], hi: ms[Math.floor(0.975 * B)], se: stdev(ms) };
}
export const pct = (x, d = 1) => (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
export const f3 = x => (x >= 0 ? '+' : '') + x.toFixed(3);
export { sum, mean, stdev, makeRng, hashStr };
