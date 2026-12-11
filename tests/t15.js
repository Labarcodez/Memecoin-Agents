// t15: adversarial audit of the live tier (shadow). Halts, flows, breakers, corrupt saves, pruning, sleep, input refusal, separation fuzz.
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const near = (x, y, e = 1e-9) => Math.abs(x - y) < e;
Math.random = () => 1e-9; // every order lands (and gauss() cannot spin on a zero)
CFG.UNTESTED_TARGET = 0; CFG.LIVE_GATE_TRADES = 30;
const K = 30 * 1.073e9;
const mkTok = (mint, v = 40) => {
  const t = { mint, sym: mint, venue: 'curve', vSol: v, vTok: K / v, rTok: 600e6, rSol: 10, supply: 1e9, progress: 0.3, updatedAt: now(), createdAt: now() - 60e3, firstSeen: now() - 60e3, hist: [], ath: 0, mcap: 50, src: 'ws', lastChange: now() };
  setV(t, v); tokens.set(mint, t); return t;
};
const setV = (t, v) => { t.vSol = v; t.vTok = K / v; t.price = v / t.vTok; t.q = v; t.updatedAt = now(); t.mcap = t.price * 1e9; t.ath = Math.max(t.ath, t.price); t.lastChange = now(); t.dead = false; };
const wins = Array.from({ length: 40 }, (_, i) => (i % 4 === 3 ? -0.04 : 0.05 + (i % 5) * 0.01));
const mkTier2 = (rets, over = {}) => {
  const a = newAgent('NEW', randomGenes('NEW'), [], 1, 'Random');
  a.tier = 2; a.base = { closed: 0, wins: 0, losses: 0, realized: 0, fees: 0 }; a.closed = rets.length; a.wins = rets.filter(r => r > 0).length; a.losses = rets.length - a.wins;
  a.book = rets.map(r => ({ ret: r, pnl: r * 0.5 })); a.realized = a.book.reduce((s, r) => s + r.pnl, 0); a.capital = CFG.START_SOL; a.eq = a.capital + a.realized; a.cash = a.eq; a.bestPnl = Math.max(...a.book.map(r => r.pnl));
  a.learn.reviewAt = a.closed; Object.assign(a, over); return a;
};
// paper agents that can never trade (cash 0) but pass the gate on their cached equity
const paperPool = n => { agents = []; for (let i = 0; i < n; i++) { const a = mkTier2(wins); a.cash = 0; } };
const openLedger = (manual = 10, n = 1) => {
  liveLoad(null); engineHooks.clock = 0; paperPool(Math.max(n, 3));
  liveConfig({ mode: 'shadow', manual }); L.deployAt = now(); liveTick();
  for (let i = 0; i < n; i++) { L.deployAt = 0; liveTick(); }
};
const buy = (a, mint, size) => { a.cooldown.clear(); if (size) a.genes.sizePct = size; a.genes.maxOpen = 10; return tryBuy(a, { side: 'BUY', mint, reason: 't', snap: snapOf(tokens.get(mint)), tries: 0 }); };
const idDelta = () => livePnl() - (L.deadPnl + liveAgents.reduce((s, a) => s + (equity(a) - a.capital), 0)); // must be 0: P&L = dead P&L + live agents' P&L
const nonFinite = (o, path = '', seen = new Set(), out = []) => { if (typeof o === 'number') { if (!Number.isFinite(o)) out.push(path); } else if (o && typeof o === 'object' && !seen.has(o)) { seen.add(o); for (const [k, v] of (o instanceof Map ? o.entries() : Object.entries(o))) nonFinite(v, path + '.' + k, seen, out); } return out; };
const quiet = fn => { const o = console.log; console.log = () => {}; try { return fn(); } finally { console.log = o; } };
const M1 = mkTok('M1'), M2 = mkTok('M2'), M3 = mkTok('M3');

// ---------------------------------------------------------------- 1. a soft halt must not disable the hard breakers
openLedger(10, 3);
ok(liveAgents.length === 3, 'setup: three live agents');
for (const a of liveAgents) buy(a, 'M1', 0.9);
ok(liveAgents.every(a => a.positions.size === 1), 'setup: every live agent holds a position');
L.fails = Array(12).fill(1); liveBreakers();
ok(L.halt && !L.halt.hard, 'setup: fail-rate soft halt');
L.peakAdj = (liveBank() - L.flows) / (1 - CFG.LIVE_MAX_DD) * 1.01; liveBreakers();
ok(L.halt?.hard && liveAgents.every(a => a.positions.size === 0), 'drawdown limit during a SOFT halt still hard-halts and sells everything');
// manual halt while a soft halt is active
openLedger(10, 2); for (const a of liveAgents) buy(a, 'M2', 0.9);
L.fails = Array(12).fill(1); liveBreakers();
liveConfig({ op: 'halt' });
ok(L.halt?.hard && liveAgents.every(a => a.positions.size === 0), 'the manual halt button sells everything even when a soft halt is already on');
ok(L.halt && (L.halt.until || 0) === 0, 'a hard halt never carries an expiry');
// a hard halt cannot be downgraded by a later soft one
L.fails = Array(12).fill(1); liveBreakers(); ok(L.halt.hard, 'a later soft halt does not downgrade a hard one');

// ---------------------------------------------------------------- 2. halting with orders in the queue
openLedger(10, 2);
const [A, B] = liveAgents;
A.pending.push({ side: 'BUY', mint: 'M1', reason: 'q', snap: snapOf(M1), tries: 0 }, { side: 'BUY', mint: 'M2', reason: 'q', snap: snapOf(M2), tries: 0 });
buy(B, 'M3', 0.9); B.pending.push({ side: 'SELL', mint: 'M3', reason: 'q', snap: snapOf(M3), tries: 0 });
L.fails = Array(12).fill(1); liveBreakers();
ok(A.pending.every(o => o.side !== 'BUY') && B.pending.some(o => o.side === 'SELL'), 'a halt drops queued BUYs and keeps queued SELLs');
executePending();
ok(A.positions.size === 0 && !B.positions.has('M3'), 'after the halt nothing new opens and the queued SELL still fills');
// a halt set directly (not through liveHalt) and an order already in the queue
openLedger(10, 1); const C = liveAgents[0];
C.pending.push({ side: 'BUY', mint: 'M1', reason: 'q', snap: snapOf(M1), tries: 0 }); L.halt = { why: 'x', at: now(), hard: false, until: 0 };
executePending(); ok(C.positions.size === 0, 'a queued BUY does not fill while the tier is halted, whatever set the halt');
L.halt = null; L.mode = 'off'; C.pending.push({ side: 'BUY', mint: 'M1', reason: 'q', snap: snapOf(M1), tries: 0 }); executePending(); ok(C.positions.size === 0, 'a queued BUY does not fill once the tier is switched off');
L.mode = 'shadow';

// ---------------------------------------------------------------- 3. deposits and withdrawals: the ledger principal must follow the wallet exactly
openLedger(10, 3); for (const a of liveAgents) buy(a, 'M1', 0.9);
const holds = liveAgents.map(a => a.positions.size);
const pnl0 = livePnl();
L.manual = 25; liveTick();
ok(near(L.flows, 15) && near(livePnl(), pnl0, 1e-9) && liveAgents.map(a => a.positions.size).join() === holds.join(), 'a deposit with positions open: flows +15, P&L unchanged, positions kept');
ok(near(idDelta(), 0, 1e-9), 'identity: P&L == dead P&L + live agents P&L after the deposit');
L.manual = 10; for (let i = 0; i < 3; i++) liveTick();
ok(near(L.startBank + L.flows, L.ref, 1e-9) && near(livePnl(), pnl0, 1e-9), `a withdrawal back to 10 with positions open: principal tracks the wallet (start+flows=${(L.startBank + L.flows).toFixed(3)}, ref=${L.ref})`);
// a bigger withdrawal than the pool holds (the money is inside the agents): it must not be silently half-applied and then double counted on recovery
openLedger(10, 3); for (const a of liveAgents) buy(a, 'M1', 0.9);
const pnlG = livePnl();
L.manual = 0; liveTick();
ok(near(L.startBank + L.flows, L.ref, 1e-9), `a withdrawal larger than the pool: principal (${(L.startBank + L.flows).toFixed(3)}) equals the reference balance (${L.ref}); nothing is dropped on the floor`);
L.manual = 10; liveTick(); liveTick();
ok(near(L.startBank + L.flows, L.manual, 1e-6) && near(livePnl(), pnlG, 1e-6), `a one-tick balance glitch (10 -> 0 -> 10) leaves the ledger principal at 10 (got ${(L.startBank + L.flows).toFixed(3)}) and the P&L unchanged`);
ok(liveBank() <= 10 + pnlG + 1e-6, `the ledger balance does not exceed the wallet plus P&L after the glitch (${liveBank().toFixed(3)})`);
// no new entries while a withdrawal is still waiting to be covered
openLedger(10, 3); for (const a of liveAgents) buy(a, 'M1', 0.9);
L.manual = 1; liveTick();
if (L.ref > L.manual + 1e-9) ok(!liveEntryOpen(), 'entries stay closed while a withdrawal is not yet covered');
else ok(true, 'the withdrawal was fully covered at once');
// zero and tiny balances
for (const m of [0, 1e-9, 0.04, 0.2, 1]) {
  openLedger(m, 1); for (let i = 0; i < 4; i++) { liveTick(); decide(); executePending(); }
  const bad = nonFinite(snapshot().live);
  ok(bad.length === 0 && Number.isFinite(liveBank()) && liveTradeCap() >= 0 && !liveEntryOpen() === (liveBank() - CFG.LIVE_RESERVE_SOL < 4 * CFG.MIN_ORDER_SOL), `balance ${m}: no NaN/Infinity anywhere in the live snapshot ${bad.slice(0, 3)}`);
}

// ---------------------------------------------------------------- 4. breakers scale with the money actually at risk (flow-adjusted)
liveLoad({ mode: 'shadow', manual: 10, startBank: 100, flows: -90, ref: 10, pool: 7.9, peakAdj: 100, dayAdj0: 100, dayAt: now() });
liveBreakers();
ok(L.halt?.hard, `after withdrawing 90 of 100, losing 2.1 of the remaining 10 (21%) halts the tier (halt: ${L.halt?.why})`);
liveLoad({ mode: 'shadow', manual: 10, startBank: 100, flows: -90, ref: 10, pool: 9.1, peakAdj: 100, dayAdj0: 100, dayAt: now() });
liveBreakers();
ok(L.halt && !L.halt.hard && /24 h/.test(L.halt.why), `after withdrawing 90 of 100, losing 0.9 of the remaining 10 (9%) trips the day-loss halt (halt: ${L.halt?.why})`);
liveLoad({ mode: 'shadow', manual: 10, startBank: 10, flows: 90, ref: 100, pool: 98.0, peakAdj: 10, dayAdj0: 10, dayAt: now() });
liveBreakers(); ok(!L.halt, 'after a 90 deposit, a 2 SOL loss (2% of the balance) does not halt');
ok(snapshot().live.drawdown >= 0 && snapshot().live.drawdown < 0.05, `the reported drawdown follows the same basis (${snapshot().live.drawdown})`);
// zero peak / zero day baseline never divides by zero
liveLoad({ mode: 'shadow', manual: 0, startBank: 0, flows: 0, ref: 0, pool: 0, peakAdj: 0, dayAdj0: 0, dayAt: now() });
let thrown = null; try { liveBreakers(); liveTick(); snapshot(); } catch (e) { thrown = e; }
ok(!thrown && !L.halt && nonFinite(snapshot().live).length === 0, 'a ledger opened with 0 SOL: breakers and snapshot are finite and quiet');

// ---------------------------------------------------------------- 5. the gate
const mkG = (rets, over) => { agents = []; return mkTier2(rets, over); };
ok(liveTStat(mkG([0.1, 0.1, 0.1, 0.1])) === null, 'fewer than 5 trades: no t-statistic');
ok(!liveGate(mkG(Array(40).fill(NaN)))[0] && liveTStat(mkG(Array(40).fill(NaN))) === null, 'NaN returns: no t-statistic, not eligible');
ok(!liveGate(mkG(Array(40).fill(-0.05)))[0] && !(liveTStat(mkG(Array(40).fill(-0.05))) > 0), 'zero variance, negative mean: not eligible');
ok(Number.isFinite(liveTStat(mkG(Array(40).fill(0.05)))), 'zero variance, positive mean: the t-statistic is finite');
{
  const g = mkG(wins, { base: { closed: wins.length, wins: 0, losses: 0, realized: 0, fees: 0 } }); // just promoted: zero trades at this tier, but the 40 old ones are still in the book
  ok(liveTStat(g) === null && !liveGate(g)[0], `an agent with zero trades at tier 2 has no t-statistic from its old book (got ${liveTStat(g)})`);
  const g2 = mkG(wins, { base: { closed: 36, wins: 0, losses: 0, realized: 0, fees: 0 } }); // 4 trades at this tier
  ok(liveTStat(g2) === null, 'four trades at this tier: still no t-statistic');
  const saved = CFG.LIVE_GATE_TRADES; CFG.LIVE_GATE_TRADES = 0;
  ok(!liveGate(g)[0], 'even with a zero trade threshold, the old tier-1 book cannot qualify an agent');
  CFG.LIVE_GATE_TRADES = saved;
}
{
  const a = mkG(wins); a.alive = true;
  ok(liveGate(a)[0], 'control: the steady agent qualifies');
  a.tier = 1; ok(tierOf(a) === 1, 'a tier-1 agent is never a candidate (deploy filters tier 2)');
  const s = liveSnapshot(); ok(!s.candidates.some(c => c.name === a.name), 'a tier-1 agent is not listed as a candidate');
  a.tier = 2; a.eq = a.capital - 0.01; ok(!liveGate(a)[0], 'behind its account: not eligible');
  a.eq = a.capital + 1; a.bestPnl = 5; ok(!liveGate(a)[0], 'ahead only through one trade: not eligible');
}
{
  // a tier-2 paper agent that is dead, is already copied, or was retired in the last 24 h is never copied
  openLedger(10, 1); const tw = liveAgents[0].twin; const p = agents.find(a => a.id === tw);
  L.deployAt = 0; liveTick(); ok(liveAgents.filter(a => a.twin === tw).length === 1, 'the same paper agent is never copied twice');
  p.alive = false; const n = liveAgents.length; liveRetire(liveAgents[0], 'test'); L.deployAt = 0; liveTick();
  ok(!liveAgents.some(a => a.twin === tw), 'a dead or recently retired paper agent is not copied');
}

// ---------------------------------------------------------------- 6. corrupt or old saves must not crash load() or the paper arena
{
  paperPool(5); liveLoad(null); const N = agents.length;
  const goodGenes = () => randomGenes('NEW');
  const cases = {
    'positions as an object': { mode: 'shadow', startBank: 10, pool: 2, agents: [{ name: 'LV-X', squad: 'NEW', genes: goodGenes(), positions: {}, capital: 2, cash: 2 }] },
    'null agent': { mode: 'shadow', startBank: 10, pool: 2, agents: [null] },
    'bogus squad': { mode: 'shadow', startBank: 10, pool: 2, agents: [{ name: 'LV-X', squad: 'BOGUS', genes: {} }] },
    'no genes': { mode: 'shadow', startBank: 10, pool: 2, agents: [{ name: 'LV-X', squad: 'NEW', capital: 2, cash: 2 }] },
    'null in positions': { mode: 'shadow', startBank: 10, pool: 2, agents: [{ name: 'LV-X', squad: 'NEW', genes: goodGenes(), positions: [null], capital: 2, cash: 2 }] },
    'cooldown not iterable': { mode: 'shadow', startBank: 10, pool: 2, agents: [{ name: 'LV-X', squad: 'NEW', genes: goodGenes(), cooldown: 5, capital: 2, cash: 2 }] },
    'no eqHist': { mode: 'shadow', startBank: 10, pool: 2, agents: [{ name: 'LV-X', squad: 'NEW', genes: goodGenes(), capital: 2, cash: 2, eq: 2, alive: true, closed: 0, wins: 0, losses: 0 }] },
    'book is a string': { mode: 'shadow', startBank: 10, pool: 2, agents: [{ name: 'LV-X', squad: 'NEW', genes: goodGenes(), capital: 2, cash: 2, eq: 2, alive: true, book: 'abc', eqHist: [] }] },
    'live is a string': 'garbage', 'live is a number': 42, 'live is an array': [1, 2], 'agents is a string': { mode: 'shadow', agents: 'x' },
    'halt is odd': { mode: 'shadow', startBank: 10, pool: 10, halt: { until: 'x' }, retired: [], fails: 'zzz' },
  };
  for (const [name, live] of Object.entries(cases)) {
    quiet(() => save());
    const d = JSON.parse(fs.readFileSync(CFG.STATE_FILE, 'utf8')); d.live = live; fs.writeFileSync(CFG.STATE_FILE, JSON.stringify(d));
    agents = []; liveAgents = []; let loaded = false, err = null;
    try { loaded = quiet(() => load()); } catch (e) { err = e; }
    ok(!err && loaded === true && agents.length === N, `corrupt live section (${name}): load() succeeds and keeps all ${N} paper agents (loaded=${loaded}, agents=${agents.length}${err ? ', ' + err.message : ''})`);
    let e2 = null; try { quiet(() => { liveTick(); decide(); executePending(); liveTick(); snapshot(); buildSave(0); buildSave(3); }); } catch (e) { e2 = e; }
    let nf = []; try { nf = nonFinite(liveSave(0)); } catch (e) { e2 ||= e; }
    ok(!e2 && nf.length === 0 && Number.isFinite(liveBank()), `corrupt live section (${name}): the next tick, snapshot and save run clean ${e2 ? e2.message : ''} ${nf.slice(0, 3)}`);
  }
  paperPool(5);
}
// round trip exactness with open positions, through a real save() and load()
openLedger(10, 2); for (const a of liveAgents) buy(a, 'M1', 0.9); L.manual = 12; liveTick();
const snap0 = () => JSON.stringify({ bank: liveBank(), pool: L.pool, flows: L.flows, start: L.startBank, ref: L.ref, peak: L.peakAdj, day: L.dayAdj0, dayAt: L.dayAt, halt: L.halt, dead: L.deadPnl, ag: liveAgents.map(a => [a.name, a.id, a.capital, a.cash, a.peakEq, a.closed, a.realized, [...a.positions.values()].map(p => [p.mint, p.solIn, p.tokens, p.lastValue])]) });
const before = snap0(); quiet(() => save());
const nAgents = agents.length; agents = []; liveAgents = []; liveLoad(null); quiet(() => load());
ok(snap0() === before && agents.length === nAgents, 'a real save() then load() restores the live ledger and positions exactly (bank, pool, flows, peak, positions)');
ok(liveAgents.every(a => a.live && a.tier === 3 && a.frozen && a.id > 1e6), 'loaded live agents keep their live marks');

// ---------------------------------------------------------------- 7. pruning, sleeping, retirement
mkTok('M1'); mkTok('M2'); mkTok('M3');
openLedger(10, 1); const V = liveAgents[0]; buy(V, 'M2', 0.9); buy(V, 'M3', 0.9);
const t2 = tokens.get('M2'); t2.dead = true; const t3 = tokens.get('M3'); t3.lastChange = now() - 3600e3; t3.createdAt = now() - 3600e3;
V.pending.push({ side: 'BUY', mint: 'PEND', reason: 'q', snap: null, tries: 0 }); tokens.set('PEND', { ...mkTok('PEND'), dead: true });
quiet(() => prune());
ok(tokens.has('M2') && tokens.has('M3') && tokens.has('PEND'), 'prune keeps a dead, quiet or pending token while a live agent holds or queues it');
V.cooldown.set('OLD1', now() - 3600e3); quiet(() => prune());
ok(!V.cooldown.has('OLD1'), 'expired live-agent cooldown entries are pruned (the save does not grow without bound)');
{
  const eq0 = liveBank(), pos0 = [...V.positions.values()].map(p => p.openedAt), n0 = V.pending.length;
  quiet(() => pauseFor(600e3));
  ok(V.pending.length === 0 && n0 > 0 && [...V.positions.values()].every((p, i) => p.openedAt === pos0[i] + 600e3) && near(liveBank(), eq0, 1e-9), 'a sleep drops live queued orders, shifts live position clocks, and does not move live money');
}
{ // retire with a vanished market: closes at the last mark, money goes to the pool, identity holds
  const pool0 = L.pool, bank0 = liveBank(); tokens.delete('M2'); tokens.delete('M3'); liveRetire(V, 'test');
  ok(liveAgents.length === 0 && L.pool > pool0 && near(idDelta(), 0, 1e-9) && V.positions.size === 0, 'retiring an agent whose tokens vanished closes at the last mark and returns the money');
  ok(bank0 - liveBank() >= -1e-9, 'a vanished market never creates money');
}
mkTok('M2'); mkTok('M3');

// ---------------------------------------------------------------- 8. tier-3 agents in paper helpers: nothing paper-side touches a live agent
openLedger(10, 2); const W = liveAgents[0]; buy(W, 'M1', 0.9);
W.idleEvals = 50; W.tradesWindow = 0; W.eq = W.capital * 0.5; W.maxDD = 0.5; W.closed = 20; W.realized = -1; // would be cut by every paper rule
const frozen = () => JSON.stringify(liveAgents.map(a => [a.name, a.alive, a.genes, a.capital, a.cash, a.closed, a.tier, a.positions.size, a.lessons.length]));
for (const a of agents) a.cash = a.eq; // paper agents hold their cash again so the paper rules have nothing of their own to act on
const f0 = frozen(), gy0 = graveyard.length, dc0 = deadAgg.count, tr0 = trades.length;
quiet(() => { ladder(); riskCheck(); evaluate(); topUpUntested(); learnTick(); sampleHistories(); for (let i = 0; i < 30; i++) spawn('NEW', 'x', true); });
ok(frozen() === f0 && graveyard.length === gy0 && deadAgg.count === dc0 && trades.length === tr0, 'ladder, riskCheck, evaluate, topUp, learnTick, sampleHistories and spawn leave live agents, the graveyard, deadAgg and the paper tape untouched');
ok(tierOf(W) === 3 && examNeed(W) === 0 && !examDue(W) && !untested(W), 'a tier-3 agent has no exam and is not untested');
ok(agents.every(a => !a.parents.some(p => /^LV-/.test(p))) && agents.every(a => !a.live), 'no newborn paper agent has a live parent, and no live agent sits in the paper list');
ok(!agents.some(a => a.id >= 1e6) && new Set([...agents, ...liveAgents].map(a => a.id)).size === agents.length + liveAgents.length, 'live ids (1e6+n) never collide with paper ids');
{
  const s = JSON.stringify(snapshot(true).totals) + JSON.stringify(snapshot().agents.map(a => a.name)) + JSON.stringify(snapshot().graveyard) + JSON.stringify(snapshot().trades);
  ok(!/LV-/.test(s), 'paper totals, agent list, graveyard and trade tape name no live agent');
  const ls = snapshot().live; ok(ls.agents.length > 0 && ls.agents.every(a => a.name.startsWith('LV-') && a.id > 1e6) && ls.graveyard.every(g => g.name.startsWith('LV-')), 'the live snapshot lists only live agents (candidates aside)');
}
const bad = nonFinite(snapshot(true).live); ok(bad.length === 0, `the full live snapshot has no NaN or Infinity (${bad.slice(0, 3)})`);

// ---------------------------------------------------------------- 9. input refusal and no outbound order
{
  const key88 = '5Kd3NBUAdUnhyzenEwVLy9pBKxSwXvE9FMPyR4UKZvpe6E3AgLr4KUBuS6WpPDtkRqNDQ4rR2f58xJcmH5jjyiVN';
  const arr = JSON.stringify(Array.from({ length: 64 }, (_, i) => (i * 37) % 256));
  const bads = [key88, key88.slice(0, 45), arr, 'abandon ability able about above absent absorb abstract absurd abuse access accident', '0'.repeat(40), 'O'.repeat(40), 'l'.repeat(40), 'I'.repeat(40), '1'.repeat(31), '1'.repeat(45), 'a'.repeat(50), '1111111111111111111111111111111\n1', '11111111111111111111111111111111​', '１１１１１１１１１１１１１１１１１１１１１１１１１１１１１１１１', { a: 1 }, 12345678901234567890123456789012345, true];
  for (const b of bads) {
    liveLoad(null); const dump = JSON.stringify(b);
    const r = liveConfig({ wallet: b, manual: 5, mode: 'shadow' });
    ok(r.ok === false && L.wallet === '' && L.mode === 'off' && !JSON.stringify(L).includes(String(b)) && !JSON.stringify(r).includes(String(b).slice(0, 12)) && !JSON.stringify(events).includes(String(b).slice(0, 12)), `refused, nothing stored, nothing echoed: ${dump.slice(0, 30)}`);
  }
  for (const m of ['armed', 'ARMED', ' armed', 'live', 'real', 'Shadow', 'on', 1, true, ['armed'], { armed: 1 }, null]) {
    liveLoad(null); const r = liveConfig({ mode: m }); ok(r.ok === false && L.mode === 'off', `mode ${JSON.stringify(m)} is refused`);
  }
  liveLoad(null); const r = liveConfig({ wallet: '11111111111111111111111111111111', mode: 'armed' });
  ok(r.ok === false && L.wallet === '' && L.mode === 'off', 'an armed request refuses the whole message, wallet included');
  const r2 = liveConfig({ wallet: '11111111111111111111111111111111', manual: 'abc' });
  ok(r2.ok === false && L.wallet === '', 'a bad field refuses the whole message: nothing is half applied');
  const r3 = liveConfig({ wallet: '11111111111111111111111111111111', mode: 'bogus' });
  ok(r3.ok === false && L.wallet === '', 'a bad mode refuses the whole message: nothing is half applied');
  let t = null; try { t = liveConfig(null); } catch (e) { t = e; } ok(!(t instanceof Error) && t && t.ok === false, 'liveConfig(null) returns a refusal and does not throw');
  ok(liveConfig({ wallet: '  11111111111111111111111111111111\n' }).ok === true && L.wallet === '11111111111111111111111111111111', 'a valid address with stray whitespace is trimmed');
  ok(liveSnapshot().armedAvailable === false && liveSnapshot().executor.sends === false, 'the snapshot says armed is unavailable and the executor sends nothing');
  // no outbound call other than a read-only getBalance
  const methods = []; const realRpc = rpc; const realFetch = globalThis.fetch;
  rpc = async (ep, method, params) => { methods.push(method); return { value: 5e9 }; };
  globalThis.fetch = async () => { throw new Error('network is forbidden in this test'); };
  openLedger(10, 2); liveConfig({ op: 'reset' }); liveConfig({ wallet: '11111111111111111111111111111111', mode: 'shadow' });
  for (let i = 0; i < 6; i++) { L.realAt = 0; liveTick(); await new Promise(r => setTimeout(r, 2)); for (const a of liveAgents) buy(a, 'M1', 0.9); decide(); executePending(); }
  ok(methods.length > 0 && methods.every(m => m === 'getBalance'), `the only network call the live tier makes is getBalance (${[...new Set(methods)]})`);
  rpc = realRpc; globalThis.fetch = realFetch;
}

// ---------------------------------------------------------------- 10. a balance read that comes back after the wallet was changed must be discarded
{
  const A1 = '11111111111111111111111111111111', A2 = '22222222222222222222222222222222';
  const realRpc = rpc; let resolveFirst; const waits = [];
  rpc = (ep, method, params) => new Promise(res => { waits.push([params[0], res]); });
  liveLoad(null); liveConfig({ mode: 'shadow', wallet: A1 }); L.realAt = 0; liveTick(); // read for A1 starts, never answers yet
  const reading = waits[0];
  liveConfig({ wallet: A2 }); // changed before the answer
  reading[1]({ value: 50e9 }); await new Promise(r => setTimeout(r, 5));
  ok(reading[0] === A1 && L.wallet === A2 && L.real === null, `a slow balance read for the old wallet is discarded (real=${L.real})`);
  rpc = realRpc;
}

// ---------------------------------------------------------------- 11. fuzz: random markets, flows, halts, retirements, sleeps and saves; the invariants hold at every step
{
  let seed = +(process.env.FUZZ_SEED || 12345); const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const fails = [], cnt = { BUY: 0, SELL: 0, FAIL: 0, halt: 0, hard: 0, retire: 0, deposit: 0, withdraw: 0 };
  const rt0 = recordTrade, lh0 = liveHalt, lr0 = liveRetire; recordTrade = (a, side, ...r) => { if (a.live) cnt[side]++; return rt0(a, side, ...r); }; liveHalt = (w, h, u) => { if (!L.halt || (h && !L.halt.hard)) { cnt.halt++; if (h) cnt.hard++; } return lh0(w, h, u); }; liveRetire = (a, c) => { cnt.retire++; return lr0(a, c); };
  for (let run = 0; run < +(process.env.FUZZ_RUNS || 12); run++) {
    quiet(() => {
      openLedger(5 + rnd() * 20, 1 + Math.floor(rnd() * 3));
      for (const m of ['M1', 'M2', 'M3']) setV(tokens.get(m), 40);
      const pT = () => agents.reduce((s, a) => s + a.eq - a.capital, 0), paper0 = pT(), paperN = trades.length, gyN = graveyard.length, dcN = deadAgg.count, pn = agents.length;
      let haltedAt = null, opened = 0;
      for (let step = 0; step < 220; step++) {
        const r = rnd(); engineHooks.clock = (engineHooks.clock || Date.now()) + 1500;
        for (const m of ['M1', 'M2', 'M3']) if (rnd() < 0.5) setV(tokens.get(m), Math.max(2, tokens.get(m).vSol * (0.8 + rnd() * 0.4)));
        if (r < 0.06) L.manual = Math.max(0, L.manual + (rnd() - 0.5) * 20);
        else if (r < 0.08) L.manual = 0;
        else if (r < 0.10) liveConfig({ op: 'halt' });
        else if (r < 0.12) liveConfig({ op: 'resume' });
        else if (r < 0.13) pauseFor(120e3);
        else if (r < 0.14) { const s = JSON.parse(JSON.stringify(liveSave(rnd() < 0.5 ? 0 : 3))); liveLoad(s); }
        else if (r < 0.15 && liveAgents.length) liveRetire(liveAgents[0], 'fuzz');
        else if (r < 0.16) L.fails = Array(12).fill(1);
        else if (r < 0.17) liveConfig({ mode: rnd() < 0.5 ? 'off' : 'shadow' });
        else if (r < 0.18) L.deployAt = 0;
        else if (r < 0.185) liveConfig({ op: 'reset' });
        for (const a of liveAgents) if (rnd() < 0.4 && a.positions.size < 3) a.pending.push({ side: 'BUY', mint: ['M1', 'M2', 'M3'][Math.floor(rnd() * 3)], reason: 'f', snap: snapOf(tokens.get('M1')), tries: 0, ef: null });
        const shut = !!L.halt || L.mode !== 'shadow', posBefore = liveAgents.reduce((s, a) => s + a.positions.size, 0), expBefore = liveExposure(), bankBefore = liveBank();
        decide(); executePending();
        const posAfterFill = liveAgents.reduce((s, a) => s + a.positions.size, 0), expAfterFill = liveExposure();
        liveTick();
        const bank = liveBank();
        const probs = [];
        if (shut && posAfterFill > posBefore) probs.push(`a position opened while ${L.halt ? 'halted' : 'off'}`);
        if (expAfterFill > expBefore + 1e-9 && expAfterFill > CFG.LIVE_MAX_EXPOSURE * bankBefore + 0.05) probs.push(`exposure ${expAfterFill.toFixed(3)} grew past the cap ${(CFG.LIVE_MAX_EXPOSURE * bankBefore).toFixed(3)}`);
        if (!near(idDelta(), 0, 1e-7)) probs.push('identity ' + idDelta());
        if (!(L.pool > -1e-9)) probs.push('pool ' + L.pool);
        if (liveAgents.some(a => !(a.cash > -1e-9) || !(a.capital > 0))) probs.push('agent cash/capital');
        if (nonFinite(liveSave(0)).length || !Number.isFinite(bank)) probs.push('non-finite ' + nonFinite(liveSave(0)).slice(0, 2));
        if (L.startBank != null && L.ref != null && !near(L.startBank + L.flows, L.ref, 1e-6)) probs.push(`principal ${(L.startBank + L.flows).toFixed(4)} != ref ${L.ref}`);
        if (liveAgents.length > CFG.LIVE_MAX_AGENTS) probs.push('too many live agents');
        if (agents.some(a => a.live || a.id >= 1e6) || graveyard.length !== gyN || deadAgg.count !== dcN || trades.length !== paperN || agents.length !== pn || !near(pT(), paper0, 1e-9)) probs.push('paper arena touched');
        if (probs.length) { fails.push(`run ${run} step ${step}: ${probs.join('; ')}`); break; }
      }
    });
    if (fails.length > 4) break;
  }
  recordTrade = rt0; liveHalt = lh0; liveRetire = lr0;
  console.log('NOTE fuzz coverage', JSON.stringify(cnt));
  ok(fails.length === 0, `fuzz: ${+(process.env.FUZZ_RUNS || 12)} runs x 220 steps hold every invariant ${fails.slice(0, 4).join(' | ')}`);
}
console.log('ok   t15 live tier audit done');
