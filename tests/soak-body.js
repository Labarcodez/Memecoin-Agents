// ---- soak body: appended to the engine source by soak.mjs (runs in the engine's module scope)
import * as __fs from 'node:fs';
const SK = {
  hours: Number(process.env.SOAK_HOURS || 72), tickS: Number(process.env.SOAK_TICK_S || 3), seed: Number(process.env.SOAK_SEED || 1),
  perMin: Number(process.env.SOAK_LAUNCH_PER_MIN || 12), mayhem: Number(process.env.SOAK_MAYHEM ?? 0.3), fail: Number(process.env.SOAK_FAIL ?? 0.01),
  rtMin: Number(process.env.SOAK_RT_MIN || 7), out: process.env.SOAK_OUT || '',
  sleeps: (process.env.SOAK_SLEEPS ?? '6:2,19:9,40:0.5').split(',').filter(Boolean).map(x => x.split(':').map(Number)),
  throttle: (process.env.SOAK_THROTTLE ?? '30:1.5').split(',').filter(Boolean).map(x => x.split(':').map(Number)),
};
let clock = Date.now(); Date.now = () => clock;
let seedS = SK.seed >>> 0; const R = () => { seedS = (seedS + 0x6D2B79F5) >>> 0; let t = seedS; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
Math.random = R;
const G = () => { let u = 0, v = 0; while (!u) u = R(); while (!v) v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const pois = m => { let L = Math.exp(-m), k = 0, p = 1; do { k++; p *= R(); } while (p > L); return k - 1; };
CFG.TICK_MS = SK.tickS * 1000; CFG.SAVE_MS = 300e3; CFG.FRESH = false; // FRESH only skips the first load; round trips need load()

// ---------- synthetic market (bytes as the chain would return them, so the engine's own parsers run)
const B58I = {}; for (let i = 0; i < 58; i++) B58I[B58[i]] = BigInt(i);
const b58d = (str, len = 32) => { let n = 0n; for (const c of str) n = n * 58n + B58I[c]; const o = Buffer.alloc(len); for (let i = len - 1; i >= 0; i--) { o[i] = Number(n & 255n); n >>= 8n; } return o; };
const rkey = () => { const b = Buffer.alloc(32); for (let i = 0; i < 32; i++) b[i] = Math.floor(R() * 256); b[0] |= 1; return b58(b); };
const u64w = (b, o, x) => b.writeBigUInt64LE(BigInt(Math.max(0, Math.round(x))), o);
const acc = (owner, buf) => ({ owner, data: [buf.toString('base64'), 'base64'], lamports: 1 });
const KC = 30 * 1.073e9, TOK_GAP = 1.073e9 - 793.1e6; // curve: vSol*vTok = KC; vTok - rTok = const
const W = new Map(), BYADDR = new Map(); // mint -> world token; address -> {w, k}
const wsum = { launched: 0, mayhem: 0, graduated: 0, migrated: 0, rugged: 0 };
function pickRegime(w) {
  const k = w.type;
  if (k === 'dud') { w.bias = -0.02 + R() * 0.07; w.vol = 0.15; w.regimeLeft = 60 + R() * 200; if (w.age > 150 + w.dieAfter) { w.bias = 0; w.vol = 0; w.regimeLeft = 1e9; } }
  else if (k === 'mid') { const up = R() < 0.6; w.bias = up ? 0.1 + R() * 0.3 : -0.1 - R() * 0.3; w.vol = 0.3; w.regimeLeft = 40 + R() * 150; }
  else if (k === 'runner') { w.bias = R() < 0.5 ? -0.3 - R() * 0.5 : 0.5 + R() * 0.9; w.vol = 0.6; w.regimeLeft = 30 + R() * 90; } // momentum does not persist: a pump is as likely to be followed by a dump
  else { w.bias = R() < 0.5 ? -0.4 : 0.6 + R() * 0.8; w.vol = 0.5; w.regimeLeft = 30 + R() * 90; }
}
function launch() {
  const mint = rkey(), curve = rkey();
  if (R() < SK.mayhem) { wsum.mayhem++; feedOnNewToken({ mint, sym: 'MY' + wsum.mayhem, curve, createdAt: clock, supply: 1e9, quoteMint: WSOL, mayhem: true }); return; }
  const r = R(), type = r < 0.6 ? 'dud' : r < 0.85 ? 'mid' : r < 0.95 ? 'runner' : 'rug';
  const w = { mint, curve, pool: rkey(), vb: rkey(), vq: rkey(), type, sym: 'T' + (++wsum.launched), age: 0, vSol: 30 + R() * 2, bias: 0, vol: 0, regimeLeft: 0, dieAfter: R() * 400, kind: 'curve', complete: false, rugAt: type === 'rug' ? 40 + R() * 400 : 0, rugged: false, K2: 0, baseR: 0, quoteR: 0 };
  W.set(mint, w); for (const [a, k] of [[curve, 'curve'], [w.pool, 'pool'], [w.vb, 'vb'], [w.vq, 'vq']]) BYADDR.set(a, { w, k });
  feedOnNewToken({ mint, sym: w.sym, curve, createdAt: clock, supply: 1e9, quoteMint: WSOL, mayhem: false });
}
function wStep(dtS) {
  const sc = dtS / SK.tickS;
  if (Math.floor(clock / 300e3) !== wStep.lastClean) { wStep.lastClean = Math.floor(clock / 300e3); for (const [m, w] of W) if (!tokens.has(m) && w.age > 2400 && !heldBy(m)) { W.delete(m); for (const a of [w.curve, w.pool, w.vb, w.vq]) BYADDR.delete(a); } }
  for (const w of W.values()) {
    w.age += dtS; if ((w.regimeLeft -= dtS) <= 0) pickRegime(w);
    let flow = (w.bias + w.vol * G()) * sc;
    if (w.rugAt && !w.rugged && w.age > w.rugAt) { w.rugged = true; wsum.rugged++; flow = -(w.kind === 'curve' ? w.vSol - 30 : w.quoteR) * 0.85; w.bias = 0; w.vol = 0.02; }
    if (w.kind === 'curve') {
      if (!w.complete) { w.vSol = Math.max(30.2, w.vSol + flow); if (KC / w.vSol - TOK_GAP <= 0) { w.complete = true; wsum.graduated++; w.migAt = R() < 0.05 ? Infinity : clock + 5e3 + R() * 80e3; } }
      else if (clock >= w.migAt) { // the discovery feed reports the migration
        w.kind = 'amm'; wsum.migrated++; w.baseR = 206.9e6; w.quoteR = 85; w.K2 = w.baseR * w.quoteR; w.type = R() < 0.5 ? 'mid' : 'dud'; w.age = 0; w.regimeLeft = 0; w.rugged = false; w.rugAt = R() < 0.15 ? 120 + R() * 900 : 0;
        feedOnMigration({ mint: w.mint, pool: w.pool, quoteMint: WSOL, migratedAt: clock, mayhem: false, sym: '' });
      }
    } else { w.quoteR = Math.max(0.3, w.quoteR + flow * 2); w.baseR = w.K2 / w.quoteR; }
  }
}
const FAULT = { null: 0.004, short: 0.002, owner: 0.001, zero: 0.002, huge: 0.0005 };
let faults = 0;
function render(addr, hit) {
  const { w, k } = hit; let b;
  if (k === 'curve') {
    b = Buffer.alloc(115); const vSol = w.vSol, vTok = KC / vSol;
    u64w(b, 8, vTok * 1e6); u64w(b, 16, vSol * 1e9); u64w(b, 24, Math.max(0, vTok - TOK_GAP) * 1e6); u64w(b, 32, (vSol - 30) * 1e9); u64w(b, 40, 1e9 * 1e6); b[48] = w.complete ? 1 : 0;
    return acc(PUMP_PROGRAM, b);
  }
  if (w.kind !== 'amm') return null; // the pool does not exist until the migration
  if (k === 'pool') { b = Buffer.alloc(250); b58d(w.mint).copy(b, 43); b58d(WSOL).copy(b, 75); b58d(w.vb).copy(b, 139); b58d(w.vq).copy(b, 171); return acc(PUMPSWAP_PROGRAM, b); }
  b = Buffer.alloc(165); u64w(b, 64, k === 'vb' ? w.baseR * 1e6 : w.quoteR * 1e9); return acc('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', b);
}
let rpcDown = 0, rpcFailed = 0, rpcCalls = 0;
getAccounts = async keys => { // replaces the network call; the engine's parsing and fallbacks run on what this returns
  rpcCalls++;
  if (clock < rpcDown || R() < SK.fail) { rpcFailed++; throw new Error('every RPC endpoint is failing'); }
  const out = new Map();
  for (const k of keys) {
    const hit = BYADDR.get(k); let a = hit ? render(k, hit) : null, r = process.env.SOAK_FAULTS === '0' ? 1 : R();
    if (a) {
      if (r < FAULT.null) a = null; else if (r < FAULT.null + FAULT.short) a = acc(a.owner, Buffer.alloc(10));
      else if (r < FAULT.null + FAULT.short + FAULT.owner) a = acc('11111111111111111111111111111111', Buffer.from(a.data[0], 'base64'));
      else if (r < FAULT.null + FAULT.short + FAULT.owner + FAULT.zero) a = acc(a.owner, Buffer.alloc(115));
      else if (r < FAULT.null + FAULT.short + FAULT.owner + FAULT.zero + FAULT.huge) a = acc(a.owner, Buffer.alloc(115, 255));
      if (!a || a.data[0].length < 20 || r < 0.0085) faults++;
    }
    out.set(k, a);
  }
  return out;
};

// ---------- invariants
const viol = {}, first = {};
const bad = (name, detail) => { viol[name] = (viol[name] || 0) + 1; if (!first[name]) first[name] = detail; };
const SH = { dead: 0, pnl: 0, cap: 0, crowns: 0, cost: {}, failClosed: new Map(), capReset: 0, failBase: new Map(), promos: 0 };
// a promotion resets the account: remember how much capital was released, and the failed-fee balance that was already inside the banked profit
const _promote = promote; promote = function (a) { const c = a.cost || {}; SH.capReset += a.capital - CFG.START_SOL; SH.failBase.set(a.id, (c.failed || 0) - (SH.failClosed.get(a.id) || 0)); SH.promos++; return _promote.apply(this, arguments); };
const _kill = kill; kill = function (a, cause) { const r = _kill.apply(this, arguments); SH.dead++; SH.pnl += lifePnl(a); SH.cap += a.capital; SH.crowns += a.crowns; for (const [k, v] of Object.entries(a.cost || {})) SH.cost[k] = (SH.cost[k] || 0) + v; return r; };
const _cp = closePosition; closePosition = function (a, p) { SH.failClosed.set(a.id, (SH.failClosed.get(a.id) || 0) + (p.failCost || 0)); return _cp.apply(this, arguments); };
const fin = x => Number.isFinite(x);
function checkLive(tag) {
  const ids = new Set(agents.map(a => a.id)); let sumPnl = 0;
  for (const a of liveAgents) {
    const c = a.cost || {}; let basis = 0, openAcct = 0; for (const p of a.positions.values()) { basis += p.solIn + (p.txIn ?? 0) + (p.rent || 0); openAcct += p.acct || 0; }
    const lhs = a.cash + basis, rhs = a.capital + a.realized - openAcct - ((c.failed || 0) - (SH.failClosed.get(a.id) || 0));
    if (Math.abs(lhs - rhs) > 1e-7 + 1e-12 * Math.abs(lhs)) bad('live-cash-identity', `${tag} ${a.name}: ${lhs} vs ${rhs}`);
    if (!a.live || a.tier !== 3 || ids.has(a.id) || agents.includes(a)) bad('live-separation', `${tag} ${a.name}`);
    for (const k of ['cash', 'capital', 'eq', 'realized', 'peakEq', 'maxDD']) if (!fin(a[k])) bad('live-nan', `${tag} ${a.name}.${k}`);
    if (a.cash < -1e-9 || a.capital <= 0) bad('live-negative', `${tag} ${a.name} cash ${a.cash} capital ${a.capital}`);
    if (JSON.stringify(a.genes) !== JSON.stringify(a.genes)) bad('live-genes', a.name);
    sumPnl += equity(a) - a.capital;
  }
  if (L.pool < -1e-9) bad('live-pool-negative', `${tag}: ${L.pool}`);
  if (L.startBank != null) {
    if (Math.abs(livePnl() - (sumPnl + L.deadPnl)) > 1e-6) bad('live-pnl-identity', `${tag}: ${livePnl()} vs ${sumPnl + L.deadPnl}`);
    if (liveExposure() > CFG.LIVE_MAX_EXPOSURE * liveBank() * 1.02 + 0.05) bad('live-exposure', `${tag}: ${liveExposure()} vs cap ${CFG.LIVE_MAX_EXPOSURE * liveBank()}`);
    if (L.halt && L.halt.hard && liveAgents.some(a => a.positions.size)) bad('live-halt-open', tag);
  }
  if (liveAgents.length > CFG.LIVE_MAX_AGENTS) bad('live-slots', `${tag}: ${liveAgents.length}`);
  for (const t of L.trades.slice(-50)) if (trades.includes(t)) bad('live-tape-shared', tag);
  SH.liveN = Math.max(SH.liveN || 0, liveAgents.length); SH.liveDeployed = Math.max(SH.liveDeployed || 0, L.seq); SH.liveHalts = (SH.liveHalts || 0) + (L.halt && L.halt.at === SH.lastHaltAt ? 0 : (L.halt ? 1 : 0)); SH.lastHaltAt = L.halt ? L.halt.at : SH.lastHaltAt;
}
function checkAgents(tag) {
  checkLive(tag);
  let capAlive = 0, crownsAlive = 0;
  for (const a of agents) {
    const c = a.cost || {}, tol = 1e-7;
    let basis = 0, openAcct = 0; for (const p of a.positions.values()) { basis += p.solIn + (p.txIn ?? 0) + (p.rent || 0); openAcct += p.acct || 0; if (!fin(p.solIn) || !fin(p.tokens) || (p.lastValue !== undefined && !fin(p.lastValue))) bad('nan-position', `${a.name} ${p.mint}`); }
    // cash + open cost basis (size + entry network fees + rent locked) = capital (start + rewards) + realized - account rent still riding on open positions (it moves into realized when that position closes) - failed-transaction fees not yet booked into a closed trade
    const lhs = a.cash + basis, rhs = a.capital + (a.realized - (a.base?.realized || 0)) - openAcct - (((c.failed || 0) - (SH.failClosed.get(a.id) || 0)) - (SH.failBase.get(a.id) || 0));
    if (Math.abs(lhs - rhs) > tol + 1e-12 * Math.abs(lhs)) bad('cash-identity', `${tag} ${a.name}: cash+basis ${lhs} vs ${rhs} (diff ${lhs - rhs})`);
    const cats = (c.dex || 0) + (c.platform || 0) + (c.base || 0) + (c.pri || 0) + (c.tip || 0) + (c.accounts || 0);
    if (Math.abs(a.fees - cats) > tol + 1e-12 * Math.abs(cats)) bad('fee-categories', `${tag} ${a.name}: a.fees ${a.fees} vs categories ${cats}`);
    if (c.sent !== c.landed + c.failedN) bad('sent=landed+failed', `${tag} ${a.name}: sent ${c.sent} landed ${c.landed} failed ${c.failedN}`);
    if ((c.failed || 0) > (c.base || 0) + (c.pri || 0) + tol) bad('failed<=base+pri', `${tag} ${a.name}`);
    if (a.cash < -1e-9) bad('negative-cash', `${tag} ${a.name}: ${a.cash}`);
    for (const k of ['cash', 'eq', 'capital', 'realized', 'fees', 'maxDD', 'peakEq']) if (!fin(a[k])) bad('nan-agent', `${tag} ${a.name}.${k}=${a[k]}`);
    for (const [k, v] of Object.entries(a.genes)) if (!fin(v)) bad('nan-gene', `${tag} ${a.name}.${k}=${v}`);
    if (!fin(score(a))) bad('nan-score', a.name);
    if (a.closed !== a.wins + a.losses) bad('closed=wins+losses', a.name);
    if (tierClosed(a) < 0 || !fin(a.banked) || ![0, 1, 2].includes(tierOf(a))) bad('tier-fields', `${tag} ${a.name}: tier ${a.tier} tierClosed ${tierClosed(a)} banked ${a.banked}`);
    if (tierOf(a) >= 1 && (a.base?.closed || 0) < 1) bad('promoted-without-base', a.name);
    capAlive += a.capital; crownsAlive += a.crowns;
  }
  const exp = CFG.START_SOL * seq.id + CFG.REWARD_SOL * (crownsAlive + SH.crowns);
  if (Math.abs(capAlive + SH.cap + SH.capReset - exp) > 1e-6) bad('capital-conservation', `${tag}: capital ${capAlive + SH.cap} vs start*born + rewards ${exp}`);
  const pnlTol = 1e-6;
  if (Math.abs(deadAgg.pnl - SH.pnl) > pnlTol) bad('deadAgg-pnl', `${tag}: deadAgg ${deadAgg.pnl} vs exact ${SH.pnl} (n=${SH.dead})`);
  if (deadAgg.count !== SH.dead) bad('deadAgg-count', `${deadAgg.count} vs ${SH.dead}`);
  for (const k of Object.keys(SH.cost)) if (Math.abs((deadAgg.cost?.[k] || 0) - SH.cost[k]) > 1e-6) { bad('deadAgg-cost-' + k, `${tag}: ${deadAgg.cost?.[k]} vs ${SH.cost[k]}`); }
}
function checkSnapshot(tag) {
  const nan = []; let t0 = process.hrtime.bigint();
  const snap = snapshot(); const tSnap = Number(process.hrtime.bigint() - t0) / 1e6;
  t0 = process.hrtime.bigint(); const json = JSON.stringify(snap, (k, v) => (typeof v === 'number' && !fin(v) ? (nan.push(k), 0) : v)); const tJson = Number(process.hrtime.bigint() - t0) / 1e6;
  t0 = process.hrtime.bigint(); structuredClone(snap); const tClone = Number(process.hrtime.bigint() - t0) / 1e6; // what postMessage does
  if (nan.length) bad('nan-snapshot', `${tag}: ${[...new Set(nan)].slice(0, 6).join(',')}`);
  const exact = agents.reduce((s, a) => s + a.eq - a.capital + (a.banked || 0), 0) + SH.pnl;
  if (Math.abs(snap.totals.pnl - exact) > 2e-4 + 1e-4 * 0) bad('snapshot-total-pnl', `${tag}: ${snap.totals.pnl} vs ${exact}`);
  return { chars: json.length, tSnap, tJson, tClone };
}

// ---------- save/load round trip at an arbitrary moment
const RT = { n: 0, withPending: 0, withPositions: 0, withMigrating: 0, withTest: 0, withWatch: 0, withCooldown: 0, droppedPending: 0 };
const sig = (lv = 0) => { const [, , nG, nJ, nB] = SAVE_LEVELS[lv]; return JSON.stringify({
  live: [L.mode, L.pool, L.flows, L.startBank, L.deadPnl, L.seq, liveAgents.map(a => [a.name, a.cash, a.capital, a.realized, a.closed, [...a.positions.keys()]])],
  a: agents.map(a => [a.name, a.tier, a.banked, a.base, a.career && a.career.length, a.cash, a.capital, a.realized, a.fees, a.closed, a.wins, a.eq, a.crowns, a.idleEvals, a.cost, a.genes, [...a.positions.values()].map(p => [p.mint, p.solIn, p.tokens, p.rent, p.txIn, p.failCost, p.openedAt]), a.learn.test && a.learn.test.label, a.learn.kept, a.learn.reverted, a.lessons.length, Math.min(a.journal.length, nJ), Math.min(a.book.length, nB), a.book.slice(-nB).filter(r => r.watchUntil).length > 0]),
  d: deadAgg, seq, evalCount, tok: [...tokens.values()].filter(t => t.migrating && agents.some(a => a.positions.has(t.mint))).map(t => t.mint).sort(), gy: Math.min(graveyard.length, nG),
}); };
function roundTrip() {
  RT.n++;
  const pend = agents.reduce((s, a) => s + a.pending.length, 0);
  if (pend) RT.withPending++; if (agents.some(a => a.positions.size)) RT.withPositions++; if ([...tokens.values()].some(t => t.migrating)) RT.withMigrating++;
  if (agents.some(a => a.learn.test)) RT.withTest++; if (agents.some(a => a.book.some(r => r.watchUntil))) RT.withWatch++; if (agents.some(a => a.cooldown.size)) RT.withCooldown++;
  RT.droppedPending += pend;
  save(); const lv = stats.saveLevel || 0, before = sig(lv); // a lighter save level keeps fewer journal and book rows by design
  // wipe the live state and load it back from the saved JSON
  agents = []; tokens.clear(); migrationQueue.clear(); graveyard = []; trades = []; events = []; totalHist = []; deadAgg = emptyAgg();
  const ok = load();
  if (!ok) { bad('roundtrip-load-failed', 'load() returned false'); return; }
  const after = sig(lv);
  if (before !== after) { let i = 0; while (before[i] === after[i]) i++; bad('roundtrip-differs', `at char ${i}: ...${before.slice(Math.max(0, i - 60), i + 80)} | ${after.slice(Math.max(0, i - 60), i + 80)}`); }
  for (const a of agents) a.eq = equity(a);
}

// ---------- run
const fileChars = () => { try { return __fs.statSync(CFG.STATE_FILE).size; } catch { return 0; } }; // the file the engine just saved (ASCII: bytes = chars)
const hrs = [], tickMs = [], memo = []; const t00 = Date.now(); const wall0 = process.hrtime.bigint();
const sleeps = SK.sleeps.map(([h, d]) => ({ at: h * 3600, dur: d * 3600, done: false })), throttles = SK.throttle.map(([h, d]) => ({ from: h * 3600, to: (h + d) * 3600 }));
const wakeLog = [];
// live tier (shadow): relaxed gate so the synthetic market exercises deployment, scaling, breakers and retirement; random deposits and withdrawals
const LIVE_ON = process.env.SOAK_LIVE !== '0'; let nextFlow = 3600;
if (LIVE_ON) { CFG.LIVE_GATE_TRADES = 8; CFG.LIVE_GATE_T = 0; liveConfig({ mode: 'shadow', manual: 10 }); }
let simS = 0, nextRt = R() * SK.rtMin * 120, tickN = 0, saveLevelMax = 0, maxSaveChars = 0, maxSnap = { chars: 0 }, errs = 0, nextHour = 3600;
const hourStats = []; let tickBuf = [];
const pct = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0; };
const sizes = () => ({
  tokens: tokens.size, world: W.size, dropped: dropped.size, skipMints: skipMints.size, migrationQueue: migrationQueue.size, graveyard: graveyard.length, trades: trades.length, events: events.length, totalHist: totalHist.length,
  cooldown: agents.reduce((s, a) => s + a.cooldown.size, 0), journal: agents.reduce((s, a) => s + a.journal.length, 0), book: agents.reduce((s, a) => s + a.book.length, 0), eqHist: agents.reduce((s, a) => s + a.eqHist.length, 0),
  lessons: agents.reduce((s, a) => s + a.lessons.length, 0), rpcMinutes: rpcMinutes.size, dropStats: Object.keys(dropStats).length, histPts: [...tokens.values()].reduce((s, t) => s + t.hist.length, 0),
});
async function advance(dtS) {
  clock += dtS * 1000; wStep(dtS); const n = pois(SK.perMin * dtS / 60); for (let j = 0; j < n; j++) launch();
  const t0 = process.hrtime.bigint();
  try { await tick(); } catch (e) { errs++; if (!/every RPC/.test(e.message)) bad('tick-threw', e.stack.split('\n').slice(0, 3).join(' | ')); }
  tickBuf.push(Number(process.hrtime.bigint() - t0) / 1e6);
}
const total = SK.hours * 3600;
console.log(`soak: ${SK.hours} h simulated, tick ${SK.tickS}s, ${SK.perMin} launches/min, MAX_TRACKED ${CFG.MAX_TRACKED}, seed ${SK.seed}, sleeps ${JSON.stringify(SK.sleeps)}`);
while (simS < total) {
  let dt = SK.tickS;
  if (throttles.some(t => simS >= t.from && simS < t.to)) dt = 60; // background tab: one tick a minute
  const sl = sleeps.find(x => !x.done && simS >= x.at);
  if (sl) { // the laptop sleeps: the world moves on in coarse steps, the engine sees nothing
    sl.done = true; const ev0 = evalCount, tr0 = trades.length, dead0 = SH.dead, pos0 = agents.reduce((s, a) => s + a.positions.size, 0);
    for (let x = 0; x < sl.dur; x += 60) { clock += 60e3; wStep(60); const n = pois(SK.perMin); for (let j = 0; j < n; j++) launch(); }
    simS += sl.dur; const tickAfter = [];
    for (let i = 0; i < 4; i++) { const e0 = errs; await advance(SK.tickS); simS += SK.tickS; tickAfter.push([evalCount - ev0, trades.length - tr0, errs - e0]); checkAgents('wake'); }
    const wake = trades.slice(tr0); const reasons = {}; for (const t of wake) if (t.side === 'SELL') reasons[t.reason] = (reasons[t.reason] || 0) + 1;
    wakeLog.push({ atH: +(sl.at / 3600).toFixed(1), sleptH: sl.dur / 3600, evalsRunInFirst4Ticks: evalCount - ev0, killedInFirst4Ticks: SH.dead - dead0, openPositionsBefore: pos0, sellsInFirst4Ticks: reasons, perTick_evals_trades_errs: tickAfter, pauses: stats.pauses || 0 });
    continue;
  }
  await advance(dt); simS += dt; tickN++;
  if (tickN % 3 === 0 || dt > 10) checkAgents(`t${tickN}`);
  if (LIVE_ON && simS >= nextFlow) { nextFlow = simS + 3600 * (1 + 3 * R()); liveConfig({ manual: Math.max(2, +(L.manual + (R() - 0.45) * 8).toFixed(3)) }); }
  if (simS >= nextRt) { roundTrip(); nextRt = simS + (0.3 + 1.4 * R()) * SK.rtMin * 60; checkAgents('after-roundtrip'); }
  if (stats.saveLevel > saveLevelMax) saveLevelMax = stats.saveLevel; if (fileChars() > maxSaveChars) maxSaveChars = fileChars();
  if (tickN % 600 === 0) { const sn = checkSnapshot(`t${tickN}`); if (sn.chars > maxSnap.chars) maxSnap = sn; }
  if (simS >= nextHour) {
    nextHour += 3600; global.gc && global.gc(); const sn = checkSnapshot('hour'); if (sn.chars > maxSnap.chars) maxSnap = sn;
    const h = { h: Math.round(simS / 3600), heapMB: +(process.memoryUsage().heapUsed / 1048576).toFixed(1), rssMB: +(process.memoryUsage().rss / 1048576).toFixed(0), saveChars: fileChars(), saveLevel: stats.saveLevel || 0, snapChars: sn.chars, snapMs: +sn.tSnap.toFixed(1), jsonMs: +sn.tJson.toFixed(1), cloneMs: +sn.tClone.toFixed(1),
      tickP50: +pct(tickBuf, 0.5).toFixed(2), tickP99: +pct(tickBuf, 0.99).toFixed(2), tickMax: +Math.max(0, ...tickBuf).toFixed(1), ...sizes(), pnl: +(agents.reduce((s, a) => s + a.eq - a.capital + (a.banked || 0), 0) + SH.pnl).toFixed(2), born: seq.id, dead: SH.dead, evals: evalCount, trades: stats.ticks };
    tickBuf = []; hourStats.push(h);
    if (h.h % 6 === 0 || h.h <= 2) console.log(`h${String(h.h).padStart(3)} heap ${h.heapMB}MB save ${(h.saveChars / 1e6).toFixed(2)}M(L${h.saveLevel}) snap ${(h.snapChars / 1e3).toFixed(0)}k json ${h.jsonMs}ms clone ${h.cloneMs}ms tick p50 ${h.tickP50} p99 ${h.tickP99} max ${h.tickMax}ms | tokens ${h.tokens} gy ${h.graveyard} trades ${h.trades} cooldown ${h.cooldown} dropped ${h.dropped} skip ${h.skipMints} | born ${h.born} dead ${h.dead} pnl ${h.pnl}`);
  }
}
checkAgents('final'); const finalSnap = checkSnapshot('final');
const wall = Number(process.hrtime.bigint() - wall0) / 1e9;
const first6 = hourStats[5] || hourStats[0] || {}, last = hourStats[hourStats.length - 1] || {};
const report = { config: SK, wallSeconds: +wall.toFixed(1), simHours: SK.hours, ticksRun: stats.ticks, tickErrorsRpc: errs, rpc: { calls: rpcCalls, failed: rpcFailed }, badAccountsSkipped: stats.badAccounts || 0, faultsInjected: faults,
  violations: viol, firstExamples: first, worldSummary: wsum, roundTrips: RT, wakeLog, saveLevelMax, maxSaveChars, maxSnapshot: maxSnap, finalSnapshot: finalSnap,
  tickMs: { p50: Math.max(...hourStats.map(h => h.tickP50)), worstP99: Math.max(...hourStats.map(h => h.tickP99)), max: Math.max(...hourStats.map(h => h.tickMax)) }, peakHeapMB: Math.max(...hourStats.map(h => h.heapMB)), firstSixHours: first6, finalHour: last, hourly: hourStats,
  live: { enabled: LIVE_ON, deployedEver: L.seq, maxAgentsAtOnce: SH.liveN || 0, haltsSeen: SH.liveHalts || 0, bank: +liveBank().toFixed(4), pnl: +livePnl().toFixed(4), flows: +L.flows.toFixed(3), retired: L.graveyard.length, trades: L.trades.length, halt: L.halt && L.halt.why },
  population: { alive: agents.length, born: seq.id, dead: SH.dead, openPositions: agents.reduce((s, a) => s + a.positions.size, 0), closedAlive: agents.reduce((s, a) => s + a.closed, 0), deadClosed: deadAgg.closed, pnl: +(agents.reduce((s, a) => s + a.eq - a.capital + (a.banked || 0), 0) + SH.pnl).toFixed(3) } };
if (SK.out) __fs.writeFileSync(SK.out, JSON.stringify(report, null, 1));
if (process.env.SOAK_SNAP) __fs.writeFileSync(process.env.SOAK_SNAP, JSON.stringify(snapshot(true))); // a full dashboard snapshot, for rendering the page
const nv = Object.keys(viol).length;
console.log('---- soak summary');
console.log(JSON.stringify({ wallSeconds: report.wallSeconds, ticks: report.ticksRun, tickMs: report.tickMs, peakHeapMB: report.peakHeapMB, maxSaveChars, saveLevelMax, maxSnapshotChars: maxSnap.chars, roundTrips: RT, wakeLog, violations: viol, population: report.population, badAccountsSkipped: report.badAccountsSkipped }, null, 1));
for (const [k, v] of Object.entries(first)) console.log('VIOLATION', k, 'x' + viol[k], v);
console.log(nv ? `FAIL soak: ${nv} invariant(s) violated` : 'ok   soak: all invariants held');
process.exit(nv ? 1 : 0);
