// Market recorder for replay.mjs. Loaded by arena.mjs when RECORD=path is set (Node only):
//
//   RECORD=rec/run.ndjson.gz RPC_URL=https://solana-rpc.publicnode.com FRESH=1 RUN_MIN=60 node arena.mjs
//
// The engine runs exactly as usual (same agents, same network loops). After each tick's refreshMarket the recorder
// writes what changed in the engine's `tokens` Map: tokens added and removed, every primitive field that changed
// (reserves, price, flags, venue, ...), new `hist` entries and trims, plus the fee market and SOL price. It also writes
// the random numbers the synchronous part of the tick drew (landing rolls, mutations) so a replay can reproduce the
// live run exactly ("mirror" mode), and the live run's final results for comparison.
//
// Shadow polling: tokens the engine stops tracking (prune) are still polled every SHADOW_EVERY ticks for SHADOW_MIN
// minutes through the engine's own refreshMarket. A replayed population that holds a token the live run had dropped
// then still has prices for it, as it would have had live (the engine never drops a token it holds).
//
// Output: gzip members appended every few seconds (a valid multi-member .gz), one JSON object per line:
//   {k:'hdr', ...}  engine config, initial agents, clocks           (first line)
//   {k:'tk',  n, t0, R, U, u, a, d, f, fee, sol, rnd, err}         one per tick (R = clock of the tick's sync part)
//   {k:'sh',  t, U, u, f, d}                                        shadow poll results
//   {k:'end', t, snap, rpc}                                         live results when the engine exits
// Token entries use a numeric id per token object. a: [id, fields, hist]; f: [id, changedFields, histDelta]; d: [id].
// histDelta: {r:1 (reset), h:[entries, 1 = [updatedAt, price, q]], l: length after trimming (only if trimmed)}.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const num = (v, d) => (v !== undefined && v !== '' ? Number(v) : d);

export async function startRecorder(api) {
  const file = path.resolve(String(api.ENV.RECORD));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.renameSync(file, file + '.old-' + Date.now());
  const SHADOW_EVERY = num(api.ENV.SHADOW_EVERY, 3), SHADOW_MS = num(api.ENV.SHADOW_MIN, 15) * 60e3, SHADOW_MAX = num(api.ENV.SHADOW_MAX, 150);
  const FLUSH_MS = 5000;

  let buf = [], bytes = 0, lines = 0, lastFlush = Date.now();
  const flush = () => {
    if (!buf.length) return;
    const raw = Buffer.from(buf.join(''));
    fs.appendFileSync(file, zlib.gzipSync(raw, { level: 6 }));
    bytes += raw.length; buf = []; lastFlush = Date.now();
  };
  const write = o => { buf.push(JSON.stringify(o) + '\n'); lines++; if (Date.now() - lastFlush > FLUSH_MS) flush(); };

  // ---- token diffing
  const ids = new WeakMap(); let nextId = 0;
  const base = new Map(); // id -> {f: primitive fields, j: JSON of object fields, hRef, hLast, hLen, mint, obj}
  const idOf = t => { let id = ids.get(t); if (id === undefined) { id = ++nextId; ids.set(t, id); } return id; };
  const skipKey = (k, v) => k === 'hist' || k[0] === '_' || typeof v === 'function';
  function fieldsOf(t, st) {
    const out = {};
    for (const k of Object.keys(t)) {
      const v = t[k]; if (skipKey(k, v)) continue;
      out[k] = v;
      if (v !== null && typeof v === 'object') st.j[k] = JSON.stringify(v); else st.f[k] = v;
    }
    return out;
  }
  function histDelta(t, st, U) {
    const h = Array.isArray(t.hist) ? t.hist : [];
    const enc = e => (e.length === 3 && e[0] === t.updatedAt && e[1] === t.price && e[2] === t.q ? 1 : e);
    let from = 0, out = null;
    if (h !== st.hRef) { out = { r: 1 }; st.hRef = h; st.hLen = 0; }
    else if (st.hLast) { const i = h.lastIndexOf(st.hLast); from = i >= 0 ? i + 1 : 0; if (i < 0) { out = { r: 1 }; st.hLen = 0; } }
    const added = h.slice(from);
    if (added.length) { out ||= {}; out.h = added.map(enc); }
    const expect = (out?.r ? 0 : st.hLen) + added.length;
    if (h.length !== expect) { out ||= {}; out.l = h.length; }
    st.hLen = h.length; st.hLast = h[h.length - 1] || null;
    return out;
  }
  function diff(t, st) {
    const ch = {}; let n = 0;
    const seen = new Set();
    for (const k of Object.keys(t)) {
      const v = t[k]; if (skipKey(k, v)) continue; seen.add(k);
      if (v !== null && typeof v === 'object') { const s = JSON.stringify(v); if (st.j[k] !== s) { st.j[k] = s; ch[k] = v; n++; } delete st.f[k]; }
      else if (!(k in st.f) || (st.f[k] !== v && !(v !== v && st.f[k] !== st.f[k]))) { st.f[k] = v; ch[k] = v; n++; delete st.j[k]; }
    }
    const gone = [...Object.keys(st.f), ...Object.keys(st.j)].filter(k => !seen.has(k));
    for (const k of gone) { delete st.f[k]; delete st.j[k]; }
    return { ch, n, gone };
  }
  const newState = t => ({ f: {}, j: {}, hRef: null, hLast: null, hLen: 0, mint: t.mint, obj: t });

  // One pass over a set of token objects: returns {a, f, u, U}
  function scan(list, isMain) {
    const counts = new Map();
    for (const t of list) if (t.updatedAt) counts.set(t.updatedAt, (counts.get(t.updatedAt) || 0) + 1);
    let U = 0, best = 0; for (const [v, c] of counts) if (c > best) { best = c; U = v; }
    const a = [], f = [], u = [];
    for (const t of list) {
      const id = idOf(t);
      let st = base.get(id);
      if (!st) {
        if (!isMain) continue;
        st = newState(t); base.set(id, st);
        const fields = fieldsOf(t, st), hd = histDelta(t, st, U);
        a.push(hd ? [id, fields, hd] : [id, fields]);
        continue;
      }
      const { ch, n, gone } = diff(t, st), hd = histDelta(t, st, U);
      let upd = false;
      if ('updatedAt' in ch && ch.updatedAt === U && U) { delete ch.updatedAt; upd = true; }
      if (upd) u.push(id);
      if (Object.keys(ch).length || gone.length || hd) { const e = [id, ch]; if (hd || gone.length) e.push(hd || 0); if (gone.length) e.push(gone); f.push(e); }
    }
    return { a, f, u, U };
  }

  // ---- shadows: dropped tokens still polled
  const shadow = new Map(); // mint -> {t, until}
  let shadowBusy = false, shadowPolls = 0;
  function pollShadows() {
    const now = Date.now();
    for (const [m, s] of shadow) if (now > s.until || s.t.dead || s.t.migrating || api.tokens.has(m)) { shadow.delete(m); base.delete(idOf(s.t)); }
    if (!shadow.size || shadowBusy) return;
    shadowBusy = true; shadowPolls++;
    const map = new Map([...shadow].map(([m, s]) => [m, s.t]));
    api.refreshMarket(map).then(() => {
      const r = scan([...map.values()], false);
      const d = [...map.values()].filter(t => t.dead || t.migrating).map(t => idOf(t));
      if (r.f.length || r.u.length || d.length) write({ k: 'sh', t: Date.now(), U: r.U, u: r.u, f: r.f, d });
    }, e => write({ k: 'sh', t: Date.now(), err: String(e.message || e) })).finally(() => { shadowBusy = false; });
  }

  // ---- random numbers drawn during the synchronous part of a tick
  const origRandom = Math.random;
  let inTick = false, rnd = [];
  Math.random = function () { const x = origRandom(); if (inTick) rnd.push(x); return x; };

  // ---- header
  const engineFile = fileURLToPath(new URL('./arena.mjs', import.meta.url));
  let engineHash = ''; try { engineHash = crypto.createHash('sha256').update(fs.readFileSync(engineFile)).digest('hex').slice(0, 16); } catch {}
  const redact = s => String(s).replace(/(api[-_]?key=)[^&\s]+/gi, '$1***');
  const cfg = { ...api.CFG, RPC_URLS: api.CFG.RPC_URLS.map(redact), STATE_FILE: undefined };
  const st0 = api.state;
  const envKeys = Object.keys(api.ENV).filter(k => /^(START_SOL|AGENTS_PER_SQUAD|TICK_MS|EVAL_MIN|KILL_DRAWDOWN|REWARD_SOL|MIN_TRADES_TO_JUDGE|IDLE_EVALS|MAX_TRACKED|RUN_MIN|CURVE_FEE|AMM_FEE|BASE_FEE_LAMPORTS|CU_CURVE|CU_AMM|JITO|PLATFORM_FEE|ATA_RENT|ACCT_RENT|FEED|ORDER_TTL|FEE_POLL_MS|MIN_ORDER_SOL|LAND_MIN|LAND_MAX|REVIEW_EVERY|LEARN_MIN_TRADES|LEARN_MEASURE|LEARN_WINDOW|WATCH_S|GT_MS|FRESH)$/.test(k));
  write({
    k: 'hdr', v: 1, at: Date.now(), engineHash, node: process.version, cfg, env: Object.fromEntries(envKeys.map(k => [k, api.ENV[k]])),
    LEARN: api.LEARN, LAND_MIN: api.LAND_MIN, LAND_MAX: api.LAND_MAX, GENES: api.GENES, ARCHETYPES: api.ARCHETYPES,
    startedAt: st0.startedAt, lastEvalAt: st0.lastEvalAt, evalCount: st0.evalCount, seq: st0.seq, deadAgg: st0.deadAgg, graveyardN: st0.graveyard.length,
    agents: api.agentsJson(), feeMkt: api.feeMkt, solUsd: api.solUsd, shadow: { every: SHADOW_EVERY, min: SHADOW_MS / 60e3, max: SHADOW_MAX },
  });
  flush();

  // A cheap fingerprint of the agents' state at the end of each tick: replay.mjs (mirror mode) recomputes it and can name
  // the first tick where a replay stops matching the live run.
  const checksum = agents => { let s = 0; for (const a of agents) s += a.cash * 1.000001 + a.positions.size * 7 + a.pending.length * 13 + a.closed * 3 + (a.fees || 0) * 0.5; return s; };
  // ---- the per-tick hook (called by tick() right after refreshMarket)
  let tickNo = 0, lastFee = JSON.stringify(api.feeMkt), lastSol = api.solUsd;
  api.hooks.refreshed = (t0, err) => {
    const R = Date.now();
    api.hooks.clock = R; // hold the clock still for the rest of this tick (synchronous)
    const main = [...api.tokens.values()];
    const inMain = new Set(main);
    const d = [];
    for (const [id, st] of base) {
      if (inMain.has(st.obj)) continue;
      if (shadow.get(st.mint)?.t === st.obj) continue; // already a shadow
      if (st.main === false) continue;
      st.main = false; d.push(id);
      const t = st.obj;
      if (!t.dead && !t.migrating && t.updatedAt && !api.tokens.has(t.mint) && shadow.size < SHADOW_MAX) shadow.set(t.mint, { t, until: R + SHADOW_MS });
      else if (!shadow.has(t.mint)) base.delete(id);
    }
    for (const [id, st] of base) if (st.main === false && !shadow.has(st.mint)) base.delete(id);
    const r = scan(main, true);
    for (const t of main) { const st = base.get(idOf(t)); if (st) st.main = true; }
    const rec = { k: 'tk', n: ++tickNo, t0, R, U: r.U, u: r.u };
    if (r.a.length) rec.a = r.a;
    if (d.length) rec.d = d;
    if (r.f.length) rec.f = r.f;
    const fee = JSON.stringify(api.feeMkt); if (fee !== lastFee) { rec.fee = api.feeMkt; lastFee = fee; }
    if (api.solUsd !== lastSol) { rec.sol = api.solUsd; lastSol = api.solUsd; }
    if (err) rec.err = String(err.message || err);
    inTick = true; rnd = [];
    queueMicrotask(() => { // runs once the synchronous rest of tick() is done
      inTick = false; api.hooks.clock = 0;
      if (rnd.length) rec.rnd = rnd;
      if (!rec.err) rec.cs = checksum(api.agents);
      write(rec);
      if (tickNo % SHADOW_EVERY === 0) pollShadows();
    });
  };

  process.on('exit', () => {
    try {
      api.hooks.clock = 0; inTick = false;
      write({ k: 'end', t: Date.now(), ticks: tickNo, shadowPolls, stats: api.stats, snap: api.snapshot(true) });
      flush();
      console.log(`recording: ${file} (${lines} lines, ${(bytes / 1e6).toFixed(1)} MB raw, ${(fs.statSync(file).size / 1e6).toFixed(1)} MB gz)`);
    } catch (e) { console.error('recorder exit:', e.message); }
  });
  console.log(`recording the market to ${file} (shadow polls every ${SHADOW_EVERY} ticks for ${SHADOW_MS / 60e3} min)`);
}
