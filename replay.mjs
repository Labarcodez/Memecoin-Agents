#!/usr/bin/env node
// Replay a recording (record.mjs) through the REAL engine code: decide, fills, fees, learning, evolution.
//
//   node replay.mjs mirror rec/market-60m.ndjson.gz            fidelity: same agents + the live run's random draws -> must equal the live run
//   node replay.mjs determinism rec/market-60m.ndjson.gz       same seed twice -> identical results
//   node replay.mjs fixed rec/market-60m.ndjson.gz --seed 1    the 6 archetypes (+ --agents file.json), no evolution
//   node replay.mjs evolve rec/market-60m.ndjson.gz --seed 1   the full engine (evaluate/kill/spawn) over the recording
//
// How it works: the engine source (arena.mjs, or --engine path) is turned into a factory function `createEngine(opts)`
// by the same stripping make-harness.mjs does (platform layer swapped, network loops and HTTP server removed), plus:
//   - the clock is virtual (driven by the recording), Math is local to each engine instance (seeded RNG),
//   - refreshMarket() is replaced by "apply the recorded market state of this tick", everything else in tick() is the
//     engine's own code (executePending, riskCheck, learnTick, decide, evaluate, prune, ...).
// Each run builds a fresh engine closure, so runs are independent and can be repeated thousands of times.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ------------------------------------------------------------------ recording
export function loadRecording(file) {
  // tolerant of a file that is still being written (the recorder appends complete gzip members every few seconds)
  const raw = fs.readFileSync(file); // plain NDJSON is read as is
  const lines = (/\.gz$/.test(file) ? zlib.gunzipSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH }) : raw).toString('utf8').split('\n');
  const recs = []; let hdr = null, end = null;
  for (const l of lines) {
    if (!l) continue;
    let o; try { o = JSON.parse(l); } catch { continue; } // a torn last line from a killed recorder
    if (o.k === 'hdr') hdr = o; else if (o.k === 'end') end = o; else recs.push(o);
  }
  if (!hdr) throw new Error('no header in ' + file);
  const ticks = recs.filter(r => r.k === 'tk');
  return { hdr, recs, end, ticks, t0: hdr.at, tFirst: ticks[0]?.R ?? hdr.at, tLast: ticks[ticks.length - 1]?.R ?? hdr.at, file };
}

// ------------------------------------------------------------------ engine factory
const PLATFORM = `// replay platform layer
const ENV = __OPTS.env || {};
const IN_BROWSER = false;
const DEFAULT_RPC = 'https://solana-rpc.publicnode.com';
const DEFAULT_STATE_FILE = () => '';
const fromB64 = s => Buffer.from(s, 'base64');
const store = { load: () => null, save: () => {}, final: () => {}, exit: () => {} };`;

// The driver lives inside the engine closure, so it can read and assign the engine's own variables.
const DRIVER = `
// ================= replay driver (appended by replay.mjs) =================
const __rt = { cur: null, byId: new Map(), onTrade: null, gap: 0, gapMax: 0, applied: 0, ghostAdds: 0, stickyKept: 0, errTicks: 0 };
__OPTS.ctx = { feat, now, priced, tokens: () => tokens };
const __held = mint => agents.some(a => a.positions.has(mint) || a.pending.some(o => o.mint === mint) || (a.book || []).some(r => r.watchUntil && r.mint === mint));
const __inMap = tok => tokens.get(tok.mint) === tok;
function __histApply(tok, hd) {
  if (!hd) return;
  if (hd.r) tok.hist = [];
  else if (!Array.isArray(tok.hist)) tok.hist = [];
  if (hd.h) for (const e of hd.h) tok.hist.push(e === 1 ? [tok.updatedAt, tok.price, tok.q] : e.slice());
  if (hd.l !== undefined) while (tok.hist.length > hd.l) tok.hist.shift();
}
function __change(tok, ch, gone) {
  if (ch.venue === 'amm' && tok.venue === 'curve') switchToAmm(tok, ch.addr ?? tok.addr, ch.migratedAt); // the engine's own side effects on agents
  Object.assign(tok, ch);
  if (gone) for (const g of gone) delete tok[g];
}
function __apply(rec) {
  const rt = __rt;
  for (const id of rec.d || []) { // the recorded run stopped tracking these
    const tok = rt.byId.get(id);
    if (!tok || !__inMap(tok)) { rt.byId.delete(id); continue; }
    if (__held(tok.mint)) { rt.stickyKept++; tok._sticky = true; continue; } // the engine never drops a token an agent holds: keep it, fed by shadow polls
    tokens.delete(tok.mint); dropped.set(tok.mint, { at: now(), ath: tok.ath, venue: tok.venue }); rt.byId.delete(id);
  }
  for (const [id, fields, hd] of rec.a || []) {
    const ex = tokens.get(fields.mint);
    if (ex) { // we still hold an older object for this mint (kept alive by a position): treat the re-add as updates to it
      rt.byId.set(id, ex); rt.ghostAdds++;
      if (fields.venue === 'amm' && ex.venue === 'curve') switchToAmm(ex, fields.addr, fields.migratedAt);
      for (const k of ['price', 'q', 'mcap', 'progress', 'vSol', 'vTok', 'rTok', 'rSol', 'baseR', 'quoteR', 'supply', 'updatedAt', 'lastChange', 'dead', 'complete', 'migrating', 'venue', 'addr', 'migratedAt']) if (k in fields) ex[k] = fields[k];
      if (fields.ath > ex.ath) ex.ath = fields.ath;
      continue;
    }
    const d = dropped.get(fields.mint);
    if (d && now() - (d.at ?? d) < 10 * 60e3) continue; // the engine refuses to re-add a coin dropped less than 10 min ago
    const tok = { ...fields, hist: [] };
    __histApply(tok, hd);
    tokens.set(tok.mint, tok); rt.byId.set(id, tok);
  }
  for (const e of rec.f || []) { const tok = rt.byId.get(e[0]); if (tok && __inMap(tok)) __change(tok, e[1], e[3]); }
  for (const id of rec.u || []) { const tok = rt.byId.get(id); if (tok && __inMap(tok)) tok.updatedAt = rec.U; }
  for (const e of rec.f || []) { if (e[2]) { const tok = rt.byId.get(e[0]); if (tok && __inMap(tok)) __histApply(tok, e[2]); } }
  if (rec.fee) feeMkt = structuredClone(rec.fee);
  if ('sol' in rec) solUsd = rec.sol;
  // a held coin whose data stopped (no recorded updates any more): count it, so the report can say how often that happens
  for (const a of agents) for (const p of a.positions.values()) {
    const t = tokens.get(p.mint);
    if (t && t.updatedAt && !t.migrating && now() - t.updatedAt > 30000) { rt.gap++; rt.gapMax = Math.max(rt.gapMax, now() - t.updatedAt); }
  }
}
function __shadow(rec) {
  if (!rec.f && !rec.u) return;
  for (const e of rec.f || []) { const tok = __rt.byId.get(e[0]); if (tok && __inMap(tok)) __change(tok, e[1], e[3]); }
  for (const id of rec.u || []) { const tok = __rt.byId.get(id); if (tok && __inMap(tok)) tok.updatedAt = rec.U; }
  for (const e of rec.f || []) { if (e[2]) { const tok = __rt.byId.get(e[0]); if (tok && __inMap(tok)) __histApply(tok, e[2]); } }
}
async function __replayRefresh() {
  const rec = __rt.cur;
  __apply(rec); __rt.applied++;
  if (rec.err) { __rt.errTicks++; throw new Error(rec.err); }
}
const __api = {
  tick, snapshot, CFG, GENES, ARCHETYPES, SQUADS, LEARN,
  get tokens() { return tokens; }, get agents() { return agents; }, get trades() { return trades; }, get graveyard() { return graveyard; },
  get deadAgg() { return deadAgg; }, get stats() { return stats; }, get rt() { return __rt; }, get evalCount() { return evalCount; },
  get seq() { return seq; }, get feeMkt() { return feeMkt; },
  playShadow: rec => __shadow(rec),
  async playTick(rec) { __rt.cur = rec; try { await tick(); } catch (e) { stats.lastError = e.message; } },
  // mirror mode: restore the live run's starting state exactly (what load() would do, plus pending orders)
  restore(h) {
    startedAt = h.startedAt; lastEvalAt = h.lastEvalAt; evalCount = h.evalCount; seq = structuredClone(h.seq); deadAgg = structuredClone(h.deadAgg);
    graveyard = []; trades = []; events = []; totalHist = [];
    agents = h.agents.map(a => { const c = structuredClone(a); return { ...c, positions: new Map(c.positions.map(p => [p.mint, p])), cooldown: new Map(c.cooldown) }; });
    feeMkt = structuredClone(h.feeMkt); solUsd = h.solUsd;
  },
  // fixed/evolve mode: replace the boot population
  setPopulation(list, t0) {
    agents = []; seq = { NEW: 0, FINAL: 0, MIGRATED: 0, id: 0, j: 0 }; graveyard = []; deadAgg = emptyAgg(); trades = []; events = []; totalHist = []; evalCount = 0;
    startedAt = t0; lastEvalAt = t0;
    for (const s of list) {
      const a = newAgent(s.squad, fixGenes({ ...s.genes }, s.squad), [], s.gen || 1, s.style || 'Test');
      a.key = s.key ?? a.name; a._genes0 = { ...a.genes };
      jot(a, 'note', 'replay agent');
    }
  },
  bootPopulation(t0) { startedAt = t0; lastEvalAt = t0; for (const a of agents) { a.key = a.name; a._genes0 = { ...a.genes }; a.bornAt = t0; a.eqHist = [[t0, CFG.START_SOL]]; } },
  setEvalClock(t) { lastEvalAt = t; },
  checksum() { let s = 0; for (const a of agents) s += a.cash * 1.000001 + a.positions.size * 7 + a.pending.length * 13 + a.closed * 3 + (a.fees || 0) * 0.5; return s; },
  finalize() { for (const a of agents) a.eq = equity(a); sampleHistories(); },
  agentRow(a) {
    ensureCost(a);
    return { name: a.name, key: a.key, squad: a.squad, style: a.style, gen: a.gen, genes: a.genes, genes0: a._genes0 || null, pnl: a.eq - a.capital, eq: a.eq, capital: a.capital, closed: a.closed, wins: a.wins,
      fees: a.fees, maxDD: a.maxDD, crowns: a.crowns, alive: a.alive, kept: a.learn.kept, reverted: a.learn.reverted, changes: a.learn.changes, cost: a.cost, open: a.positions.size };
  },
};
return __api;
`;

export function engineSource(src) {
  let s = src.replace(/^#!.*\n/, '');
  const must = (re, to, what) => { if (!re.test(s)) throw new Error('replay: cannot patch the engine (' + what + ' not found)'); s = s.replace(re, to); };
  must(/\/\/ @node-begin[\s\S]*?\/\/ @node-end/, () => PLATFORM, '@node-begin block');
  s = s.replace(/\/\/ @node-tail-begin[\s\S]*?\/\/ @node-tail-end\n?/g, '');
  s = s.replace(/^(?:if \([^)\n]*\) )?(?:\w+Loop\([^)\n]*\);[ \t]*)+$/gm, ''); // feedLoop(...), gtLoop(); ... mainLoop();
  const left = s.match(/^[a-zA-Z][^\n]*\b\w+Loop\([^\n]*$/gm)?.filter(l => !/^(async )?function /.test(l));
  if (left?.length) throw new Error('replay: a network loop is still started at top level: ' + left[0]);
  must(/^const now = .*$/m, 'const now = () => __OPTS.clock.t;', 'now()');
  must(/async function refreshMarket\(/, 'async function __liveRefreshMarket(', 'refreshMarket');
  must(/function recordTrade\(([^)]*)\) \{/, (m, p) => `function recordTrade(${p}) { if (__rt.onTrade) __rt.onTrade(${p});`, 'recordTrade');
  // per-agent landing rolls: an agent's results do not depend on which other agents are in the run
  if (/const lands = a => Math\.random\(\)/.test(s)) s = s.replace(/const lands = a => Math\.random\(\)/, 'const lands = a => (__OPTS.rollFor ? __OPTS.rollFor(a) : Math.random())');
  else s = '/* replay: per-agent landing rolls unavailable */\n' + s;
  // optional extra entry rule for research (restricts, never widens). A coin the live run had dropped and only a
  // replayed position keeps alive ("sticky") is never entered, so one agent's holding cannot create chances for another.
  must(/function wantsEntry\(a, t\) \{/, 'function wantsEntry(a, t) {\n  if (t._sticky || (__OPTS.entryExtra && !__OPTS.entryExtra(a, t, __OPTS.ctx))) return false;', 'wantsEntry');
  // research hooks (inert unless a task sets them): effective stop-loss threshold, and sell slippage tolerance
  must(/if \(ret <= -g\.sl\) return 'stop-loss';/, "if (ret <= -(__OPTS.stopSl ? __OPTS.stopSl(a, p, held) : g.sl)) return 'stop-loss';", 'stop-loss rule');
  must(/if \(!force && gross < expect \* \(1 - a\.genes\.slip\)\) \{/, 'if (!force && gross < expect * (1 - (__OPTS.sellTol ? __OPTS.sellTol(a, p, o) : a.genes.slip))) {', 'sell slippage check');
  const driver = DRIVER.replace('return __api;', 'async function refreshMarket() { return __replayRefresh(); }\nreturn __api;');
  return `// generated by replay.mjs from the engine source; do not edit\nexport function createEngine(__OPTS) {\nconst Math = __OPTS.Math; const console = __OPTS.console;\n${s}\n${driver}\n}\n`;
}

const factoryCache = new Map();
export async function buildEngine(enginePath = path.join(HERE, 'arena.mjs')) {
  const src = fs.readFileSync(enginePath, 'utf8');
  const hash = crypto.createHash('sha256').update(src).update(DRIVER).digest('hex').slice(0, 12);
  if (factoryCache.has(hash)) return factoryCache.get(hash);
  const dir = path.join(HERE, '.cache'); fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `engine-replay-${hash}.mjs`);
  const gen = engineSource(src);
  if (!fs.existsSync(out) || fs.readFileSync(out, 'utf8') !== gen) fs.writeFileSync(out, gen);
  const mod = await import(pathToFileURL(out).href + '?v=' + hash);
  const f = { createEngine: mod.createEngine, hash, srcHash: crypto.createHash('sha256').update(src).digest('hex').slice(0, 16), perAgentRng: !/per-agent landing rolls unavailable/.test(gen) };
  factoryCache.set(hash, f);
  return f;
}

// ------------------------------------------------------------------ RNG
export function makeRng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const hashStr = s => { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; };

// ------------------------------------------------------------------ run one replay
// opts: {mode: 'mirror'|'fixed'|'evolve', seed, agents:[{squad, genes, style, key}], from, to (seconds from the first tick),
//        env: {...engine env overrides}, cfg: {...CFG overrides}, learn: false (turn self-learning off), entryExtra: fn,
//        noKill: true (fixed mode default), trades: false (skip collecting closed trades)}
export async function runReplay(R, factory, opts = {}) {
  const mode = opts.mode || 'fixed', seed = opts.seed ?? 1;
  const clock = { t: R.hdr.at };
  const q = { queue: null, i: 0, under: 0, over: 0 };
  const seeded = makeRng(hashStr('root:' + seed));
  const rng = () => { if (q.queue) { if (q.i < q.queue.length) return q.queue[q.i++]; q.over++; } return seeded(); };
  const Mth = Object.create(globalThis.Math, { random: { value: rng } });
  const env = { ...R.hdr.env, ...(opts.env || {}) };
  if (opts.learn === false) env.REVIEW_EVERY = '1000000';
  const quiet = { log() {}, error() {}, warn() {} };
  const E = factory.createEngine({
    env, clock, Math: Mth, console: quiet, ctx: null,
    rollFor: mode === 'mirror' ? null : a => { let r = a._rng; if (!r) r = a._rng = makeRng(hashStr(`${seed}:${a.key ?? a.name}`)); return r(); },
    entryExtra: opts.entryExtra || null,
    stopSl: opts.stopSl || null, sellTol: opts.sellTol || null,
  });
  Object.assign(E.CFG, { SAVE_MS: 1e15 }, opts.cfg || {});
  const bootPop = mode !== 'mirror' && !opts.agents ? E.agents.map(a => ({ squad: a.squad, style: a.style, genes: { ...a.genes } })) : null; // the engine's own boot population (archetypes + seeded random genomes)
  for (const [sq, genes] of Object.entries(opts.genesRange || {})) for (const [k, r] of Object.entries(genes)) E.GENES[sq][k] = r; // widen a gene's range for an experiment
  const closed = [];
  if (opts.trades !== false) E.rt.onTrade = (a, side, t, sol, amount, reason, pnl, ret) => {
    if (side === 'SELL') closed.push([clock.t, a.key ?? a.name, a.squad, t?.mint || '', reason, pnl, ret, sol, t?.venue || '']);
    else if (side === 'FAIL') closed.push([clock.t, a.key ?? a.name, a.squad, t?.mint || '', 'FAIL', 0, 0, 0, t?.venue || '']);
  };
  const t0 = R.tFirst, fromT = t0 + (opts.from ?? 0) * 1000, toT = opts.to != null ? t0 + opts.to * 1000 : Infinity;
  let booted = false;
  const boot = () => {
    booted = true;
    if (mode === 'mirror') E.restore(R.hdr);
    else if (opts.agents) E.setPopulation(opts.agents, clock.t);
    else { E.bootPopulation(clock.t); E.setEvalClock(clock.t); } // the engine's own boot population: archetypes + random genomes (seeded)
    if (mode === 'fixed' || opts.noKill) { E.CFG.EVAL_MIN = 1e9; E.CFG.KILL_DRAWDOWN = 10; }
  };
  // The boot population (when none is given) exists from engine construction; the pre-start warm-up only moves the
  // market, so park the agents until `from`.
  let parked = null;
  if (mode !== 'mirror' && fromT > t0) { parked = E.agents.slice(); E.agents.length = 0; }
  if (mode === 'mirror') boot();
  else if (fromT <= t0) { clock.t = t0; boot(); }
  let nTick = 0, lastR = t0, firstBad = -1;
  for (const rec of R.recs) {
    if (rec.k === 'sh') { clock.t = Math.max(clock.t, rec.t); E.playShadow(rec); continue; }
    if (rec.R > toT) break;
    clock.t = rec.R; lastR = rec.R;
    if (!booted && rec.R >= fromT) {
      if (parked && !opts.agents) E.agents.push(...parked);
      boot();
    }
    if (mode === 'mirror') { q.queue = rec.rnd || []; q.i = 0; }
    await E.playTick(rec);
    if (mode === 'mirror' && q.i < q.queue.length) q.under++;
    if (mode === 'mirror' && rec.cs !== undefined && firstBad < 0 && E.checksum() !== rec.cs) firstBad = nTick; // first tick whose end state differs from the live run's
    nTick++;
  }
  if (!booted) boot();
  E.finalize();
  const rows = E.agents.map(a => E.agentRow(a));
  const dead = E.graveyard.map(g => ({ name: g.name, squad: g.squad, style: g.style, gen: g.gen, pnl: g.pnl, closed: g.closed, wins: g.wins, genes: g.genes, cause: g.cause }));
  const out = { mode, seed, boot: bootPop, ticks: nTick, from: fromT - t0, to: lastR - t0, agents: rows, dead, deadAgg: E.deadAgg, trades: closed, evalCount: E.evalCount,
    gap: E.rt.gap, gapMax: E.rt.gapMax, stickyKept: E.rt.stickyKept, ghostAdds: E.rt.ghostAdds, errTicks: E.rt.errTicks, rngUnder: q.under, rngOver: q.over, firstBadTick: firstBad, perAgentRng: factory.perAgentRng, hash: factory.hash };
  if (mode === 'mirror') out._engine = E;
  return out;
}

// ------------------------------------------------------------------ comparison helpers
export const sum = xs => xs.reduce((s, x) => s + x, 0);
export const mean = xs => (xs.length ? sum(xs) / xs.length : 0);
export const stdev = xs => { if (xs.length < 2) return 0; const m = mean(xs); return Math.sqrt(sum(xs.map(x => (x - m) ** 2)) / (xs.length - 1)); };
export const totalPnl = r => sum(r.agents.map(a => a.pnl)) + (r.deadAgg?.pnl || 0);
export const digest = r => crypto.createHash('sha256').update(JSON.stringify([r.agents.map(a => [a.name, +a.eq.toFixed(9), a.closed, a.wins, +a.fees.toFixed(9)]), r.trades.map(t => [t[0], t[1], t[3], t[4], +(+t[5]).toFixed(9)]), +(r.deadAgg?.pnl || 0).toFixed(9)])).digest('hex').slice(0, 16);

// mirror: compare the replayed engine with the live run's final snapshot (recorded in the 'end' line)
export function compareMirror(R, res) {
  const E = res._engine, live = R.end?.snap;
  if (!live) return { ok: null, note: 'recording has no end line (live run was killed): cannot compare' };
  const key = t => JSON.stringify([t.t, t.agent, t.side, t.mint, t.sol, t.pnl, t.ret, t.reason, t.venue]);
  const lt = live.trades.map(key), rt = E.trades.map(key);
  let firstDiff = -1; const n = Math.max(lt.length, rt.length);
  for (let i = 0; i < n; i++) if (lt[i] !== rt[i]) { firstDiff = i; break; }
  const la = Object.fromEntries(live.agents.map(a => [a.name, a])), ra = Object.fromEntries(E.agents.map(a => [a.name, a]));
  const rows = [];
  for (const name of new Set([...Object.keys(la), ...Object.keys(ra)])) {
    const l = la[name], r = ra[name];
    rows.push({ name, live: l ? +l.equity.toFixed(4) : null, replay: r ? +r.eq.toFixed(4) : null, liveClosed: l?.closed, replayClosed: r?.closed, same: !!(l && r && Math.abs(l.equity - r.eq) < 5e-4 && l.closed === r.closed) });
  }
  return { liveTrades: lt.length, replayTrades: rt.length, firstDiff, identicalTrades: firstDiff < 0, agentsSame: rows.every(x => x.same), rows,
    livePnl: live.totals.pnl, replayPnl: +(totalPnl(res)).toFixed(4), rngUnder: res.rngUnder, rngOver: res.rngOver, errTicks: res.errTicks };
}

// ------------------------------------------------------------------ CLI
function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const k = a.slice(2), v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; o[k] = v; } else o._.push(a); }
  return o;
}
export function archetypeAgents(ARCH) {
  const out = [];
  for (const [squad, list] of Object.entries(ARCH)) list.forEach(g => { const { style, ...genes } = g; out.push({ squad, genes, style, key: `${squad}:${style}` }); });
  return out;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  const [mode, file] = args._;
  if (!mode || !file) { console.log('usage: node replay.mjs <mirror|determinism|fixed|evolve> <recording.ndjson.gz> [--seed N] [--from sec] [--to sec] [--engine path] [--agents file.json]'); process.exit(1); }
  const R = loadRecording(file), F = await buildEngine(args.engine ? path.resolve(args.engine) : undefined);
  console.log(`recording ${file}: ${R.ticks.length} ticks over ${((R.tLast - R.tFirst) / 60e3).toFixed(1)} min, ${R.recs.filter(r => r.k === 'sh').length} shadow polls, live end line: ${R.end ? 'yes' : 'no'}, engine ${F.srcHash}${R.hdr.engineHash ? (R.hdr.engineHash === F.srcHash ? ' (same engine file as the recording)' : ' (recording made with engine ' + R.hdr.engineHash + ')') : ''}`);
  const t1 = Date.now();
  if (mode === 'mirror') {
    const res = await runReplay(R, F, { mode: 'mirror' });
    const c = compareMirror(R, res);
    console.log(JSON.stringify({ ...c, rows: undefined }, null, 1));
    for (const r of c.rows || []) console.log(`${r.same ? 'same' : 'DIFF'} ${r.name.padEnd(6)} live ${r.live} (${r.liveClosed} closed) replay ${r.replay} (${r.replayClosed} closed)`);
    console.log(`${(Date.now() - t1)} ms`);
    process.exitCode = c.identicalTrades && c.agentsSame ? 0 : 1;
  } else if (mode === 'determinism') {
    const opts = { mode: args.evolve ? 'evolve' : 'fixed', seed: Number(args.seed ?? 1), agents: archetypeAgents(R.hdr.ARCHETYPES) };
    const a = await runReplay(R, F, opts), b = await runReplay(R, F, opts), c = await runReplay(R, F, { ...opts, seed: opts.seed + 1 });
    console.log(`seed ${opts.seed} twice: ${digest(a)} ${digest(b)} -> ${digest(a) === digest(b) ? 'IDENTICAL' : 'DIFFERENT'}; seed ${opts.seed + 1}: ${digest(c)} (should differ)`);
    console.log(`${(Date.now() - t1)} ms`);
    process.exitCode = digest(a) === digest(b) ? 0 : 1;
  } else {
    const agents = args.agents ? JSON.parse(fs.readFileSync(args.agents, 'utf8')) : mode === 'fixed' ? archetypeAgents(R.hdr.ARCHETYPES) : undefined;
    const res = await runReplay(R, F, { mode, seed: Number(args.seed ?? 1), agents, from: args.from != null ? Number(args.from) : 0, to: args.to != null ? Number(args.to) : undefined });
    for (const a of res.agents) console.log(`${(a.key || a.name).padEnd(26)} ${a.squad.padEnd(8)} pnl ${a.pnl.toFixed(3).padStart(8)} closed ${String(a.closed).padStart(3)} win ${a.closed ? Math.round(100 * a.wins / a.closed) + '%' : '-'} fees ${a.fees.toFixed(3)}`);
    console.log(`total pnl ${totalPnl(res).toFixed(3)} SOL, ${res.trades.filter(t => t[4] !== 'FAIL').length} closed trades, gap-ticks ${res.gap}, evals ${res.evalCount}, ${Date.now() - t1} ms`);
  }
}
