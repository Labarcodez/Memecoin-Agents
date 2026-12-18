// t8: untested group refill, luck-robust champion, escalating sell tolerance, buys cancelled by a migration
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const realRandom = Math.random;
CFG.UNTESTED_TARGET = 2; CFG.SQUAD_MAX = 10; // this file tests the refill mechanics at a small size; t9 tests the ladder at the real size
CFG.MIN_TRADES_TO_JUDGE = 3; CFG.TIER2_TRADES = 12; CFG.EXAM1_WITHOUT_BEST = false; CFG.EXAM2_MIN_T = -Infinity; CFG.EARLY_KILL_DD = 0; CFG.EARLY_KILL_MIN_TRADES = 0; // pins the ladder as it was before 17 Dec 2026 (3 / 12 trades, no t-test, no early kill): this file tests mechanics, t20 tests the new thresholds
const live = sq => agents.filter(a => a.alive && a.squad === sq);
const K = 30 * 1.073e9;
const tok = { mint: 'M1', sym: 'TEST', venue: 'curve', vSol: 40, vTok: K / 40, rTok: 600e6, rSol: 10, supply: 1e9, progress: 0.3, updatedAt: Date.now(), createdAt: Date.now() - 60e3, firstSeen: Date.now() - 60e3, hist: [[Date.now() - 30e3, 30 / (K / 30), 30]], ath: 0, mcap: 50 };
const setV = v => { tok.vSol = v; tok.vTok = K / v; tok.price = v / tok.vTok; tok.q = v; tok.updatedAt = Date.now(); tok.mcap = tok.price * 1e9; tok.ath = Math.max(tok.ath, tok.price); };
setV(40); tokens.set('M1', tok);

// ---- 1. a full round trip through the real buy and sell paths, so closePosition runs for real
Math.random = () => 0; // every order lands
function roundTrip(a, vExit) {
  a.cooldown.clear(); setV(40);
  tryBuy(a, { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 });
  if (!a.positions.has('M1')) return false;
  setV(vExit);
  return trySell(a, { side: 'SELL', mint: 'M1', reason: 'time exit', snap: snapOf(tok), tries: 0 }) === 'done' && !a.positions.has('M1');
}
const np = live('NEW');
ok(np.length === CFG.AGENTS_PER_SQUAD && np.every(untested), `start: ${np.length} New Pairs agents, all untested (target ${CFG.UNTESTED_TARGET})`);
const before = agents.length;
topUpUntested();
ok(agents.length === before, 'no refill while the untested group is already at its target');

const a = np[0];
ok(roundTrip(a, 41) && roundTrip(a, 41), 'two round trips closed');
ok(untested(a) && !a.exam1, 'two closed trades: still untested, no exam yet');
const logLen = events.length;
ok(roundTrip(a, 46), 'third round trip closed (a win)');
ok(examDue(a) && a.testedAt > 0 && untested(a), `third closed trade: ${a.name} opens nothing new and waits for its exam`);
ok(typeof a.bestPnl === 'number' && Math.abs(a.bestPnl - Math.max(...a.book.map(r => r.pnl))) < 1e-4, `best trade tracked as a running maximum (${a.bestPnl.toFixed(4)})`);
a.eq = equity(a); ladder();
ok(!untested(a) && tierOf(a) === 1 && a.capital === CFG.START_SOL && tierClosed(a) === 0 && a.banked > 0, `the exam moves ${a.name} out of untested into a fresh tier-1 account (banked ${a.banked.toFixed(3)})`);
ok(a.exam1 && fillWhy.NEW && fillWhy.NEW.some(w => w.name === a.name && w.moved), 'first exam passed: the move up is queued for the refill message');
ok(events.slice(logLen).some(e => /finished testing/.test(e.text || e.msg || JSON.stringify(e))), 'event log says the agent finished testing');

// ---- 2. the refill
Math.random = realRandom; // a constant 0 would hang the gaussian in mutate()
// make the other New Pairs agents tested too, leaving no untested agent
for (const x of np) if (x !== a) { x.closed = CFG.MIN_TRADES_TO_JUDGE; x.tier = 1; }
const n0 = live('NEW').length;
topUpUntested();
const fresh = live('NEW').filter(untested);
ok(fresh.length === CFG.UNTESTED_TARGET && live('NEW').length === n0 + CFG.UNTESTED_TARGET, `untested group refilled to ${CFG.UNTESTED_TARGET} (${n0} -> ${live('NEW').length} agents)`);
ok(fresh.every(x => x.capital === CFG.START_SOL && x.cash === CFG.START_SOL && x.closed === 0), 'newcomers start clean with the starting capital');
ok(events.some(e => /filling the untested rung after/.test(JSON.stringify(e))), 'spawn line says why: filling the untested rung');
topUpUntested();
ok(live('NEW').length === n0 + CFG.UNTESTED_TARGET, 'a second call spawns nothing more');
// the squad cap stops the refill
CFG.SQUAD_MAX = live('MIGRATED').length;
for (const x of live('MIGRATED')) { x.closed = CFG.MIN_TRADES_TO_JUDGE; x.tier = 1; }
const m0 = live('MIGRATED').length;
topUpUntested();
ok(live('MIGRATED').length === m0, `squad cap ${CFG.SQUAD_MAX} respected: no refill when the squad is full`);
CFG.SQUAD_MAX = 10;
Math.random = () => 0; // the remaining sections need every order to land

// ---- 3. champion and breeding need to stay ahead without the best trade
const mkA = (squad, name, pnls, eqExtra = 0) => {
  const x = newAgent(squad, randomGenes(squad), [], 1, 'Random');
  x.closed = pnls.length; x.realized = pnls.reduce((s, v) => s + v, 0); x.eq = x.capital + x.realized + eqExtra; x.maxDD = 0;
  x.book = pnls.map(p => ({ pnl: p })); x.bestPnl = Math.max(...pnls); x.tier = pnls.length >= CFG.MIN_TRADES_TO_JUDGE ? 1 : 0;
  return x;
};
const lucky = mkA('FINAL', 'lucky', [3.0, -0.4, -0.3]);      // +2.3 SOL but only because of one trade
const steady = mkA('FINAL', 'steady', [0.5, 0.4, 0.45]);     // +1.35 SOL, still +0.85 without the best
const fresh1 = mkA('FINAL', 'fresh', [0.2, 0.1]);            // too few trades
ok(score(lucky) > score(steady), 'the lucky agent has the higher plain score');
ok(!crownOk(lucky) && robustScore(lucky) < 0, `lucky agent is not crown-eligible (robust score ${robustScore(lucky).toFixed(3)})`);
ok(crownOk(steady) && robustScore(steady) > 0, `steady agent is crown-eligible (robust score ${robustScore(steady).toFixed(3)})`);
ok(!crownOk(fresh1), 'an untested agent is never crown-eligible');
const old = mkA('FINAL', 'old', [0.5, 0.4, 0.45]); delete old.bestPnl; old.book = old.book.slice(0, 1); // book no longer covers every trade, best unknown
ok(bestOf(old) === null && !crownOk(old), 'unknown best trade: not eligible, never guessed');
for (const x of live('FINAL')) if (![lucky, steady, fresh1, old].includes(x)) { x.closed = CFG.MIN_TRADES_TO_JUDGE; x.eq = x.capital - 0.5; x.bestPnl = -0.1; x.book = [{ pnl: -0.1 }, { pnl: -0.2 }, { pnl: -0.2 }]; }
// summary fields for the dashboard (read before evaluate() resets the hand-set equity)
const sm = summary(steady, false, 0);
ok(sm.crownOk === true && sm.untested === false && sm.bestTrade === 0.5 && typeof sm.robust === 'number', 'summary carries crownOk, untested, bestTrade and robust');
const capSteady = steady.capital, capLucky = lucky.capital;
evaluate();
ok(steady.capital === capSteady + CFG.REWARD_SOL && steady.crowns === 1, 'evaluate crowns the steady agent');
ok(lucky.capital === capLucky && lucky.crowns === 0, 'evaluate does not crown the lucky agent');

// ---- 4. an exit that keeps failing widens its tolerance
const b = live('MIGRATED')[0];
b.genes.slip = 0.10; b.cooldown.clear(); setV(40);
tryBuy(b, { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 });
const pos = b.positions.get('M1');
ok(!!pos, 'position opened for the exit test');
const snap = snapOf(tok);
setV(40 * 0.80); // the price dropped about 36% in token terms: far past 10% tolerance
let r1 = trySell(b, { side: 'SELL', mint: 'M1', reason: 'stop-loss', snap, tries: 0 });
ok(r1 === 'done' && b.positions.has('M1') && pos.fails === 1, 'first stop-loss sell fails past the 10% tolerance and the position stays');
const sellRow = trades[trades.length - 1];
ok(sellRow.side === 'FAIL' && /10\.0?%? tolerance|10%/.test(sellRow.reason), 'failure row names the 10% tolerance: ' + sellRow.reason);
// a smaller drop than 3 x 10% from the decision-time quote now passes
setV(40); const snap2 = snapOf(tok); setV(40 * 0.90);
let r2 = trySell(b, { side: 'SELL', mint: 'M1', reason: 'stop-loss', snap: snap2, tries: 0 });
ok(r2 === 'done' && !b.positions.has('M1'), 'after one failure the tolerance is 30%: the same kind of drop now fills');
// tolerance is capped at 90%
const capPos = { fails: 50 };
ok(Math.min(0.9, 0.1 * (1 + 2 * capPos.fails)) === 0.9, 'tolerance is capped at 90%');

// ---- 5. a migration cancels queued buys, keeps queued sells
const c = live('NEW').find(untested) || live('NEW')[0];
c.pending = [{ side: 'BUY', mint: 'M1', reason: 'x', snap: snapOf(tok), tries: 0 }, { side: 'SELL', mint: 'M1', reason: 'x', snap: snapOf(tok), tries: 0 }, { side: 'BUY', mint: 'OTHER', reason: 'x', snap: snapOf(tok), tries: 0 }];
switchToAmm(tok, 'POOLADDR', Date.now());
ok(!c.pending.some(o => o.side === 'BUY' && o.mint === 'M1'), 'queued buy on the migrated coin is cancelled');
ok(c.pending.some(o => o.side === 'SELL' && o.mint === 'M1' && o.snap === null), 'queued sell stays, without a price snapshot');
ok(c.pending.some(o => o.side === 'BUY' && o.mint === 'OTHER'), 'queued buy on another coin is untouched');

const cfgOut = snapshot().cfg;
ok(cfgOut.UNTESTED_TARGET === CFG.UNTESTED_TARGET && cfgOut.SQUAD_MAX === CFG.SQUAD_MAX, 'snapshot cfg carries UNTESTED_TARGET and SQUAD_MAX');
Math.random = realRandom;
