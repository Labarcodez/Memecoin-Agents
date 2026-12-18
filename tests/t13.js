// t12: adversarial audit of the fresh-start promotion: money conservation across promotion, top-up, kill, save/restore, legacy state
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const note = m => console.log('NOTE', m);
CFG.UNTESTED_TARGET = 15; CFG.SQUAD_MAX = 60; CFG.MIN_TRADES_TO_JUDGE = 3; CFG.TIER2_TRADES = 12; CFG.IDLE_EVALS = 2; CFG.REWARD_SOL = 2;
CFG.MIN_TRADES_TO_JUDGE = 3; CFG.TIER2_TRADES = 12; CFG.EXAM1_WITHOUT_BEST = false; CFG.EXAM2_MIN_T = -Infinity; CFG.EARLY_KILL_DD = 0; CFG.EARLY_KILL_MIN_TRADES = 0; // pins the ladder as it was before 17 Dec 2026 (3 / 12 trades, no t-test, no early kill): this file tests mechanics, t20 tests the new thresholds
const reset = () => { agents = []; graveyard = []; deadAgg = emptyAgg(); tokens.clear(); for (const k of Object.keys(fillWhy)) delete fillWhy[k]; };
const total = () => agents.reduce((s, a) => s + a.eq - a.capital + (a.banked || 0), 0) + deadAgg.pnl;
const near = (x, y, e = 1e-9) => Math.abs(x - y) < e;
let uid = 0;
const fresh = (squad = 'NEW') => { const x = newAgent(squad, randomGenes(squad), [], 1, 'Random'); x.bornAt = now() - 3600e3; x.eqHist = [[now(), x.eq]]; return x; };
// A real round trip through closePosition (a position whose token has vanished is closed at its last mark): P&L of exactly `pnl` SOL.
let sumPnl = 0;
const trade = (a, pnl) => {
  const mint = 'T' + (++uid), solIn = Math.max(1, -pnl * 1.5); // a position cannot lose more than it holds
  a.cash -= solIn; a.positions.set(mint, { mint, sym: mint, tokens: 1, solIn, netIn: solIn, txIn: 0, rent: 0, failCost: 0, fails: 0, acct: 0, openedAt: now() - 600e3, peakRet: 0, minRet: 0, ret: 0, lastValue: solIn + pnl, entryVenue: 'curve' });
  fillSell(a, { mint, reason: 'time exit' }, true); a.eq = equity(a); a.peakEq = Math.max(a.peakEq, a.eq); sumPnl += pnl;
};

// ---- 1. multi-promotion chain: total P&L equals the sum of every trade, at every step, through two promotions, top-ups and a kill
reset(); sumPnl = 0;
{
  const a = fresh(); const b = fresh('FINAL');
  const chk = (m) => ok(near(total(), sumPnl, 1e-9), `${m}: total ${total().toFixed(6)} == sum of trades ${sumPnl.toFixed(6)}`);
  trade(a, 0.4); trade(a, -0.1); trade(a, 0.3); trade(b, 0.2); chk('tier-0 trades');
  ladder(); ok(tierOf(a) === 1 && a.capital === 10 && near(a.banked, 0.6), 'first promotion banks 0.6'); chk('after promotion 1');
  for (let i = 0; i < 12; i++) { trade(a, i % 3 === 0 ? 0.15 : -0.02); if (i === 4) { a.tradesWindow = 1; b.tradesWindow = 1; evaluate(); chk('after a champion top-up mid-tier'); } }
  ok(a.capital >= 10, 'agent may have been topped up (capital ' + a.capital + ')');
  ok(examDue(a), 'tier-1 exam due after 12 tier trades'); ladder();
  ok(tierOf(a) === 2 && a.capital === 10 && a.cash === 10, 'second promotion: tier 2, fresh account (top-up did not leak into banked)'); chk('after promotion 2');
  for (let i = 0; i < 5; i++) trade(a, -0.3); chk('tier-2 losses'); riskCheck();
  ok(a.alive, 'tier 2 loss of 1.5 SOL on a fresh 10 is not the kill line');
  trade(a, -2.6); riskCheck(); chk('after kill');
  ok(!a.alive && graveyard.length === 1 && near(graveyard[0].pnl, sumPnl - 0.2, 1e-3), `graveyard row holds the whole career pnl (${graveyard[0]?.pnl})`);
  ok(near(deadAgg.pnl, graveyard[0].pnl, 1e-3), 'deadAgg matches the graveyard row');
}

// ---- 2. promotion in the same breath as a champion top-up (both orders) conserves total and never banks the top-up
reset(); sumPnl = 0;
{
  const a = fresh(); a.tier = 1; a.exam1 = now(); a.base = { closed: 0, wins: 0, losses: 0, realized: 0, fees: 0 };
  for (let i = 0; i < 12; i++) trade(a, 0.1);
  const t0 = total(); a.tradesWindow = 1;
  evaluate(); // champion: +2 capital +2 cash
  ok(a.capital === 12 && near(total(), t0), 'top-up raises capital and cash together, total unchanged');
  ladder();
  ok(tierOf(a) === 2 && near(a.banked, 1.2) && a.capital === 10 && a.cash === 10, `top-up is not profit: banked ${a.banked}`);
  ok(near(total(), t0), 'total unchanged by top-up + promotion');
  evaluate(); ok(a.capital === 10 && a.crowns === 1, 'a freshly promoted agent (score 0) is not crowned again');
  // exam due while a position is open, the champion top-up lands, then the position closes and the agent is examined
  const b = fresh('FINAL'); b.tier = 1; b.exam1 = now(); b.base = { closed: 0, wins: 0, losses: 0, realized: 0, fees: 0 };
  for (let i = 0; i < 12; i++) trade(b, 0.1);
  b.cash -= 1; b.positions.set('OPEN', { mint: 'OPEN', sym: 'OPEN', tokens: 1, solIn: 1, netIn: 1, txIn: 0, rent: 0, failCost: 0, fails: 0, acct: 0, openedAt: now() - 600e3, peakRet: 0, minRet: 0, ret: 0, lastValue: 1.2, entryVenue: 'curve' });
  b.eq = equity(b); const t1 = total(); b.tradesWindow = 1; a.tradesWindow = 1; evaluate(); ladder();
  ok(tierOf(b) === 1 && b.positions.size === 1, 'not flat: waits');
  ok(near(total(), t1), 'top-up while waiting for flat conserves total');
  fillSell(b, { mint: 'OPEN', reason: 'time exit' }, true); b.eq = equity(b); sumPnl += 0.2; const t2 = total(); ladder();
  ok(tierOf(b) === 2 && near(total(), t2) && near(b.banked, 1.4), `promoted after it went flat, banked ${b.banked}`);
}

// ---- 3. waiting for flat through the real tick path: decide queues the exit, executePending closes it, ladder examines it
reset();
{
  const a = fresh(); trade(a, 0.3); trade(a, 0.2); trade(a, 0.1);
  a.cash -= 1; a.positions.set('W', { mint: 'W', sym: 'W', tokens: 1, solIn: 1, netIn: 1, txIn: 0, rent: 0, failCost: 0, fails: 0, acct: 0, openedAt: now() - 600e3, peakRet: 0, minRet: 0, ret: 0, lastValue: 1.1, entryVenue: 'curve' });
  a.eq = equity(a); const t0 = total();
  let ticks = 0; while (a.positions.size && ticks++ < 5) { executePending(); riskCheck(); decide(); ladder(); }
  ok(ticks <= 3 && a.positions.size === 0, `position with a vanished token is closed within ${ticks} ticks`);
  ladder();
  ok(tierOf(a) === 1 && near(total(), t0) && near(a.banked, 0.7), 'then the exam runs and promotes; total conserved (banked ' + a.banked + ')');
  ok(a.pending.length === 0, 'no leftover orders');
  // a pending BUY from before the exam became due: expires on its own, does not block the exam forever
  const c = fresh('FINAL'); trade(c, 0.3); trade(c, 0.2); trade(c, 0.1);
  c.pending.push({ side: 'BUY', mint: 'NOPE', reason: 'x', snap: null, tries: 0 }); ladder();
  ok(tierOf(c) === 0, 'pending order blocks the exam this tick'); executePending(); ladder();
  ok(tierOf(c) === 1, 'a pending order for a token that is gone clears at once and the exam runs');
  // a tier-1 agent with a pending BUY that never lands (LAND 0): TTL expires it
  const d = fresh('MIGRATED'); d.tier = 1; d.exam1 = now(); for (let i = 0; i < 12; i++) trade(d, 0.05);
  const tok = { mint: 'Z', sym: 'Z', venue: 'curve', vSol: 40, vTok: 1e9 * 30 / 40, rTok: 600e6, rSol: 10, supply: 1e9, progress: 0.3, updatedAt: now(), createdAt: now() - 60e3, firstSeen: now() - 60e3, hist: [], ath: 0, mcap: 50, price: 40 / (1e9 * 30 / 40), q: 40, complete: false, migrating: false, dead: false };
  tokens.set('Z', tok); d.pending.push({ side: 'BUY', mint: 'Z', reason: 'x', snap: snapOf(tok), tries: 0 });
  const rnd = Math.random; Math.random = () => 0.9999;
  let n = 0; while (d.pending.length && n++ < 20) executePending();
  Math.random = rnd;
  ok(d.pending.length === 0 && n <= CFG.ORDER_TTL + 1, `an order that never lands expires after ${n} ticks`); ladder();
  ok(tierOf(d) === 2, 'exam then runs: not stuck');
  tokens.clear();
}

// ---- 4. save / restore round trip with banked, career, base, tier
reset(); sumPnl = 0;
{
  const a = fresh(); trade(a, 0.4); trade(a, 0.2); trade(a, 0.1); ladder();               // tier 1, banked 0.7
  for (let i = 0; i < 4; i++) trade(a, 0.05);
  const b = fresh('FINAL'); b.tier = 1; b.exam1 = now(); for (let i = 0; i < 12; i++) trade(b, 0.1); b.tradesWindow = 1; a.tradesWindow = 1; evaluate(); ladder(); // b: tier 2 with banked, a possibly topped up
  const c = fresh('MIGRATED'); trade(c, -0.5); trade(c, -0.5); trade(c, 0.1); ladder();   // tier-0 fail -> killed
  const d = fresh('NEW'); trade(d, 0.1);
  for (const x of agents) x.eq = equity(x);
  const before = snapshot(false), snapB = JSON.stringify(agents.map(x => [x.name, x.tier, x.banked, x.base, x.career, x.capital, x.cash, x.eq, x.bestPnl, x.closed, tierClosed(x), tierRealized(x), lifePnl(x), examDue(x), x.peakEq, x.maxDD]));
  ok(!c.alive && deadAgg.count === 1, 'setup: one dead agent, banked agents alive');
  save(); sampleHistories();
  const hist0 = totalHist[totalHist.length - 1][1];
  agents = []; graveyard = []; deadAgg = emptyAgg(); totalHist = []; squadHist = [];
  ok(load(), 'load succeeds');
  const after = snapshot(false), snapA = JSON.stringify(agents.map(x => [x.name, x.tier, x.banked, x.base, x.career, x.capital, x.cash, x.eq, x.bestPnl, x.closed, tierClosed(x), tierRealized(x), lifePnl(x), examDue(x), x.peakEq, x.maxDD]));
  ok(snapA === snapB, 'every tier/banked/base/career/bestPnl/capital/exam field identical after restore');
  for (const k of ['equity', 'capital', 'livePnl', 'banked', 'deadPnl', 'pnl', 'dead']) ok(before.totals[k] === after.totals[k], `totals.${k} identical (${before.totals[k]} vs ${after.totals[k]})`);
  sampleHistories(); ok(near(totalHist[totalHist.length - 1][1], hist0, 1e-4), 'sampled total history point equals the pre-save one');
  ok(near(total(), sumPnl, 1e-9), `total after restore still equals the sum of trades (${total().toFixed(6)} vs ${sumPnl.toFixed(6)})`);
  save(); const again = JSON.stringify(agents.map(x => [x.name, x.tier, x.banked, x.base, x.career]));
  agents = []; deadAgg = emptyAgg(); graveyard = []; load();
  ok(JSON.stringify(agents.map(x => [x.name, x.tier, x.banked, x.base, x.career])) === again, 'second round trip stable');
  // promote after restore keeps conserving
  const t0 = total(); const r = agents.find(x => x.name === b.name); ok(tierOf(r) === 2, 'tier 2 survived'); trade(r, 0.3); ok(near(total(), sumPnl, 1e-9), 'trades after restore still conserve');
}

// ---- 5. legacy state without tier/base/banked/career
reset(); sumPnl = 0;
{
  const L = [];
  for (const [sq, closed, ex1, ex2, cap, eq] of [['NEW', 2, 0, 0, 10, 10.1], ['NEW', 5, 0, 0, 10, 10.9], ['FINAL', 20, 1, 0, 12, 14], ['FINAL', 20, 1, 0, 10, 8.5], ['MIGRATED', 30, 1, 1, 14, 16.5]]) {
    const x = fresh(sq); x.closed = closed; x.realized = eq - cap; x.eq = x.cash = eq; x.capital = cap; x.peakEq = Math.max(cap, eq); x.wins = closed - 3; x.losses = 3;
    x.book = Array.from({ length: Math.min(closed, 60) }, () => ({ pnl: (eq - cap) / closed })); if (ex1) x.exam1 = now() - 1e6; if (ex2) x.exam2 = now() - 1e5; L.push(x);
  }
  const t0 = total(); save();
  const d = JSON.parse(fs.readFileSync(CFG.STATE_FILE, 'utf8'));
  for (const a of d.agents) { delete a.tier; delete a.base; delete a.banked; delete a.career; delete a.bestPnl; }
  delete d.deadAgg; fs.writeFileSync(CFG.STATE_FILE, JSON.stringify(d));
  agents = []; graveyard = []; deadAgg = emptyAgg(); ok(load(), 'legacy save loads');
  ok(agents.length === 5 && agents.every(a => a.banked === 0 && a.base.closed === 0 && Array.isArray(a.career)), 'banked 0, base zeros, career []');
  ok(agents.map(a => tierOf(a)).join() === '0,0,1,1,2', 'tiers inferred from exam1/exam2: ' + agents.map(a => tierOf(a)).join());
  ok(near(total(), t0, 1e-9), 'legacy total P&L unchanged by load');
  ok(agents.every(a => Number.isFinite(a.eq) && Number.isFinite(a.capital) && Number.isFinite(lifePnl(a)) && Number.isFinite(roi(a)) && Number.isFinite(score(a))), 'no NaN');
  const s0 = snapshot(true); ok(s0.agents.every(x => Number.isFinite(x.score) && x.tierClosed === x.closed), 'summary/snapshot fine; tierClosed == closed for legacy');
  const t1 = total();
  for (let i = 0; i < 4; i++) { riskCheck(); ladder(); }
  ok(near(total(), t1, 1e-9), 'ladder/riskCheck on legacy agents conserve total P&L (' + total().toFixed(4) + ')');
  const names = agents.map(a => `${a.name}:t${tierOf(a)}`).join(' '); note('after exams: ' + names + ' dead ' + graveyard.map(g => g.name + ':' + g.pnl).join(','));
  // legacy tier-1 agent that was already behind its (topped-up) capital fails the 12-trade exam and its whole P&L reaches the graveyard
  ok(graveyard.some(g => near(g.pnl, -1.5, 1e-3)), 'legacy tier-1 agent behind its capital died with pnl -1.5');
  evaluate(); ok(Number.isFinite(total()), 'evaluate on legacy agents ok');
}

// ---- 6. evaluate() right after a promotion: eq == capital == 10, tierClosed 0
reset();
{
  const a = fresh(); trade(a, 0.4); trade(a, 0.2); trade(a, 0.1); ladder();
  const o = [fresh(), fresh(), fresh()]; for (const x of o) x.tradesWindow = 1; a.tradesWindow = 1;
  evaluate();
  ok(a.alive && tierOf(a) === 1, 'freshly promoted agent (eq == capital, 0 tier trades) survives the rank cull');
  const worst = fresh(); worst.tier = 1; worst.exam1 = now(); worst.closed = 5; worst.base = { closed: 0, wins: 0, losses: 0, realized: 0, fees: 0 }; worst.eq = worst.cash = 9.5; worst.realized = -0.5;
  evaluate(); ok(!worst.alive && a.alive, 'only the agent behind its fresh bankroll with >=3 tier trades is the rank-cull victim');
  // tier-relative drawdown for the kill line, and no division by zero
  a.eq = a.cash = 6; riskCheck(); ok(!a.alive, 'kill line uses the fresh 10 SOL: 6.0 SOL = 40% down');
}

// ---- 7. idle cull and crown with a fresh account
reset();
{
  const v = fresh(); trade(v, 2); trade(v, 1); trade(v, 1); ladder(); ok(tierOf(v) === 1 && v.banked === 4, 'veteran with 4 SOL banked');
  const peers = [fresh('NEW'), fresh('NEW')]; for (const p of peers) p.tradesWindow = 1; v.idleEvals = CFG.IDLE_EVALS; v.tradesWindow = 0;
  evaluate(); evaluate();
  if (!v.alive) note('POLICY: a promoted agent with +4.0 SOL banked is idle-culled on the strength of eq <= capital (fresh account); the comment says a profitable agent is never cut for a quiet spell. evaluate() idle rule ignores lifePnl.');
  else note('idle cull spares an agent with banked profit');
}
reset();
{
  // champion on thin evidence: promoted, then two winning trades at the new tier
  const a = fresh(); trade(a, 0.4); trade(a, 0.2); trade(a, 0.1); ladder();
  trade(a, 0.3); trade(a, 0.2);
  ok(tierClosed(a) === 2, 'two trades at tier 1');
  ok(!crownOk(a), 'not crowned (+2 SOL) on only 2 trades at its tier: tested means at least MIN_TRADES_TO_JUDGE at the tier');
}
console.log('ok   t12 done');
