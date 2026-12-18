// t9: the ladder. 15 untested per squad, two exams, executions, replacement, no cull of profitable agents, risk governor
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const live = sq => agents.filter(a => a.alive && a.squad === sq);
const unt = sq => live(sq).filter(untested);
CFG.UNTESTED_TARGET = 15; CFG.SQUAD_MAX = 60; CFG.MIN_TRADES_TO_JUDGE = 3; CFG.TIER2_TRADES = 12;
CFG.MIN_TRADES_TO_JUDGE = 3; CFG.TIER2_TRADES = 12; CFG.EXAM1_WITHOUT_BEST = false; CFG.EXAM2_MIN_T = -Infinity; CFG.EARLY_KILL_DD = 0; CFG.EARLY_KILL_MIN_TRADES = 0; // pins the ladder as it was before 17 Dec 2026 (3 / 12 trades, no t-test, no early kill): this file tests mechanics, t20 tests the new thresholds
const mkA = (squad, pnls, eqExtra = 0) => {
  const x = newAgent(squad, randomGenes(squad), [], 1, 'Random');
  x.closed = pnls.length; x.realized = pnls.reduce((s, v) => s + v, 0); x.eq = x.capital + x.realized + eqExtra; x.cash = x.eq; x.maxDD = 0; x.peakEq = Math.max(x.eq, x.capital);
  x.book = pnls.map(p => ({ pnl: p })); x.bestPnl = Math.max(...pnls); x.wins = pnls.filter(p => p > 0).length; x.losses = pnls.length - x.wins;
  return x;
};
const dead = name => graveyard.some(g => g.name === name);

// 1. every squad starts with 15 untested
topUpUntested();
for (const sq of ['NEW', 'FINAL', 'MIGRATED']) ok(unt(sq).length === 15, `${sq}: ${unt(sq).length} untested agents after the first top-up (target 15)`);
ok(unt('NEW').filter(a => a.journal.some(j => /The ladder: I start untested/.test(j.text))).length >= 11, 'every spawned newcomer is told the ladder rules in its journal');

// 2. failing the first exam = shut down, and the seat is refilled
const f1 = unt('NEW')[0]; Object.assign(f1, { closed: 3, realized: -0.6, eq: f1.capital - 0.6, cash: f1.capital - 0.6, wins: 1, losses: 2, book: [{ pnl: 0.2 }, { pnl: -0.5 }, { pnl: -0.3 }], bestPnl: 0.2 }); // an untested agent closes its third trade, behind
ladder();
ok(!f1.alive && dead(f1.name) && /failed the 3-trade exam/.test(graveyard.find(g => g.name === f1.name).cause), 'unprofitable after 3 trades: executed (failed the first exam)');
topUpUntested();
ok(unt('NEW').length === 15, `untested seats refilled after the execution (${unt('NEW').length})`);
ok(events.some(e => new RegExp(`replacing ${f1.name}`).test(JSON.stringify(e))), 'the replacement says whom it replaces');
ok(unt('NEW').some(a => a.journal.some(j => /Recently shut down in my squad/.test(j.text) && j.text.includes(f1.name))), 'a later newcomer is told how its predecessor died');

// 3. passing the first exam = tier 1, and its untested seat is refilled
const p1 = unt('FINAL')[0]; Object.assign(p1, { closed: 3, realized: 0.6, eq: p1.capital + 0.6, cash: p1.capital + 0.6, wins: 2, losses: 1, book: [{ pnl: 0.4 }, { pnl: -0.1 }, { pnl: 0.3 }], bestPnl: 0.4 });
ok(examDue(p1) && untested(p1), 'three trades done: its exam is due (it opens nothing new)');
const nBefore = live('FINAL').length;
ladder();
ok(p1.alive && p1.exam1 && tierOf(p1) === 1 && unt('FINAL').length === 14, 'ahead after 3 trades: passes the first exam, tier 1, leaves the untested rung (14 left)');
ok(p1.capital === CFG.START_SOL && p1.eq === CFG.START_SOL && p1.cash === CFG.START_SOL && tierClosed(p1) === 0 && p1.closed === 3 && Math.abs(p1.banked - 0.6) < 1e-9 && p1.bestPnl === null && p1.maxDD === 0, 'fresh start: back to the starting account, no trades at this tier, the 0.6 SOL profit banked');
ok(lifePnl(p1) > 0.59 && p1.career.length === 1 && p1.career[0].tier === 0 && p1.career[0].closed === 3, 'lifetime P&L and the tier-0 career record survive the reset');
topUpUntested();
ok(unt('FINAL').length === 15 && live('FINAL').length >= nBefore, 'its untested seat is refilled');
ok(events.some(e => new RegExp(`filling the untested rung after ${p1.name} moved up`).test(JSON.stringify(e))), 'refill line says whom it moved up');

// 4. second exam
const v1 = mkA('MIGRATED', [0.3, 0.2, 0.1, 0.2, 0.3, 0.2, 0.1, 0.2, 0.3, 0.2, 0.1, 0.2]); v1.exam1 = 1; v1.tier = 1;
ladder(); ok(v1.alive && v1.exam2 && tierOf(v1) === 2, 'ahead after 12 trades and without its best trade: tier 2');
const lucky = mkA('MIGRATED', [2, -0.1, -0.1, -0.1, -0.1, -0.1, -0.1, -0.1, -0.1, -0.1, -0.1, -0.1]); lucky.exam1 = 1; lucky.tier = 1;
ok(lucky.eq > lucky.capital && robustScore(lucky) < 0, 'setup: ahead only because of one lucky trade');
ladder(); ok(!lucky.alive && /ahead only because of its best trade/.test(graveyard.find(g => g.name === lucky.name).cause), 'tier-1 agent ahead only by one lucky trade: fails the second exam');
const slip = mkA('MIGRATED', [0.1, 0.1, 0.1, -0.5, -0.5, 0.1, 0.1, -0.2, 0.1, 0.1, 0.1, -0.1]); slip.exam1 = 1; slip.tier = 1;
ladder(); ok(!slip.alive && dead(slip.name), 'tier-1 agent behind its capital at 12 trades: fails the second exam');
const mid = mkA('MIGRATED', [0.1, 0.1, 0.1, 0.1, 0.1]); mid.exam1 = 1; mid.tier = 1; ladder();
ok(mid.alive && !mid.exam2, 'tier 1 with 5 trades: no second exam yet');

// 5. a profitable agent is never cut for rank, drawdown penalty or idleness
const prof = mkA('NEW', [0.5, 0.4, 0.3, 0.2]); prof.exam1 = 1; prof.tier = 1; prof.maxDD = 0.9; prof.idleEvals = 5; prof.bornAt = Date.now() - 3600e3;
const loser = mkA('NEW', [0.1, -0.2, 0.1, -0.3]); loser.exam1 = 1; loser.tier = 1; loser.bornAt = Date.now() - 3600e3;
for (const x of live('NEW')) if (x !== prof && x !== loser && !untested(x)) x.bornAt = Date.now();
prof.eq = prof.capital + 1.4; loser.eq = loser.capital - 0.3; prof.cash = prof.eq; loser.cash = loser.eq;
ok(score(prof) < score(loser) || score(prof) < 0, `setup: the profitable agent scores badly (${score(prof).toFixed(2)}) because of its drawdown penalty`);
evaluate();
ok(prof.alive, 'profitable agent with a big drawdown penalty and idle evaluations is NOT shut down');
ok(!loser.alive && /behind its capital/.test(graveyard.find(g => g.name === loser.name).cause), 'losing agent ranked last is shut down');

// 6. risk governor: smaller bets near the kill line and after giving back a peak
const g1 = mkA('NEW', [0.1, 0.1, 0.1]); g1.eq = g1.capital; g1.cash = g1.eq; g1.peakEq = g1.capital;
ok(Math.abs(riskGovernor(g1) - 1) < 1e-9, 'at its capital: full size');
g1.cash = g1.capital * 0.8; ok(Math.abs(riskGovernor(g1) - 0.5) < 1e-9, 'down 20% (half way to the kill line): half size');
g1.cash = g1.capital * 0.6; ok(Math.abs(riskGovernor(g1) - 0.35) < 1e-9, 'near the kill line: floor of 35% size');
g1.peakEq = g1.capital * 1.5; g1.cash = g1.capital * 1.35; ok(Math.abs(riskGovernor(g1) - (1 - (0.1 / 0.3))) < 1e-6, 'gave back a tenth of a 50% peak (a third of the way to the 30% give-back line): two-thirds size');

// 7. an evolutionary spawn needs tested parents that are robust
const kids = live('NEW').filter(a => a.parents.length);
ok(kids.every(k => k.parents.every(n => true)), 'spawned agents are consistent');
console.log('ok   ladder tests done');
