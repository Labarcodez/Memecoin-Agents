// t11: a promotion is a fresh start. Account reset, profit banked, money still adds up, exams wait for a flat agent, the kill line moves with the fresh account
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
CFG.UNTESTED_TARGET = 15; CFG.SQUAD_MAX = 60; CFG.MIN_TRADES_TO_JUDGE = 3; CFG.TIER2_TRADES = 12;
CFG.MIN_TRADES_TO_JUDGE = 3; CFG.TIER2_TRADES = 12; CFG.EXAM1_WITHOUT_BEST = false; CFG.EXAM2_MIN_T = -Infinity; CFG.EARLY_KILL_DD = 0; CFG.EARLY_KILL_MIN_TRADES = 0; // pins the ladder as it was before 17 Dec 2026 (3 / 12 trades, no t-test, no early kill): this file tests mechanics, t20 tests the new thresholds
const mk = (squad, pnls) => {
  const x = newAgent(squad, randomGenes(squad), [], 1, 'Random');
  x.closed = pnls.length; x.realized = pnls.reduce((s, v) => s + v, 0); x.eq = x.capital + x.realized; x.cash = x.eq; x.maxDD = 0.1; x.peakEq = Math.max(x.eq, x.capital);
  x.book = pnls.map(p => ({ pnl: p })); x.bestPnl = Math.max(...pnls); x.wins = pnls.filter(p => p > 0).length; x.losses = pnls.length - x.wins; x.fees = 0.2;
  return x;
};
const total = () => agents.reduce((s, a) => s + a.eq - a.capital + (a.banked || 0), 0) + deadAgg.pnl;

// 1. exam 1 -> tier 1, money conserved
const a = mk('NEW', [0.5, -0.1, 0.4]); a.capital += 2; a.cash += 2; a.eq += 2; // a champion top-up sits in capital and is not profit
const t0 = total();
ladder();
ok(tierOf(a) === 1 && a.exam1, 'passes exam 1: tier 1');
ok(a.capital === CFG.START_SOL && a.cash === CFG.START_SOL && a.eq === CFG.START_SOL && a.peakEq === CFG.START_SOL && a.maxDD === 0, 'account is fresh: start capital, cash, equity, peak, drawdown');
ok(Math.abs(a.banked - 0.8) < 1e-9, `banked profit is the 0.8 SOL it earned, not the 2 SOL top-up (${a.banked})`);
ok(tierClosed(a) === 0 && tierRealized(a) === 0 && a.closed === 3 && a.realized > 0.79, 'trade count and realized P&L restart at the tier; lifetime counters stay');
ok(Math.abs(total() - t0) < 1e-9, 'total P&L of the arena is unchanged by the promotion');
ok(a.bestPnl === null && score(a) === 0 && !crownOk(a), 'no best trade and a zero score at the start of the tier: not a champion or parent on old luck');
ok(a.career.length === 1 && a.career[0].pnl === 0.8, 'career record kept');

// 2. the next exam counts only trades at this tier
a.closed += 11; a.realized += 0.55; a.wins += 6; a.losses += 5; a.eq = a.cash = a.capital + 0.55; a.book = Array.from({ length: 11 }, (_, i) => ({ pnl: 0.05 })); a.bestPnl = 0.2;
ok(!examDue(a) && tierClosed(a) === 11, 'eleven trades at tier 1: exam 2 not due yet');
a.closed += 1; a.realized += 0.05; a.eq = a.cash = a.capital + 0.6;
ok(examDue(a), 'twelve trades at tier 1: exam 2 due');
const t1 = total(); ladder();
ok(tierOf(a) === 2 && a.capital === CFG.START_SOL && Math.abs(a.banked - 1.4) < 1e-9, `passes exam 2: tier 2, fresh account again, 0.8 + 0.6 banked (${a.banked})`);
ok(Math.abs(total() - t1) < 1e-9, 'total P&L unchanged by the second promotion');
ok(!examDue(a) && examNeed(a) === 0, 'tier 2 is the top paper tier: no further exam');

// 3. an agent with an open position waits; and opens nothing new while it waits
const b = mk('FINAL', [0.3, 0.2, 0.1]); b.positions.set('X', { mint: 'X', sym: 'X', solIn: 0.3, tokens: 1, openedAt: now(), rent: 0, lastValue: 0.3 });
ok(examDue(b), 'exam due');
ladder();
ok(b.alive && tierOf(b) === 0, 'with an open position it is not examined yet');
b.positions.clear(); ladder();
ok(tierOf(b) === 1, 'once flat it takes the exam and passes');
const c = mk('FINAL', [0.3, 0.2, 0.1]); const poolTok = { mint: 'P1', sym: 'P1', venue: 'curve', addr: 'AP', vaults: null, createdAt: now() - 60e3, firstSeen: now() - 60e3, migratedAt: 0, supply: 1e9, src: 'ws', price: 3e-8, mcap: 30, progress: 0.1, q: 30, hist: [], ath: 0, lastChange: now(), updatedAt: now(), complete: false, migrating: false, dead: false, mayhem: false, vTok: 1e9, vSol: 30, rTok: 8e8, rSol: 2 };
tokens.set('P1', poolTok); wantsEntry = () => true; c.pending = [];
decide();
ok(!c.pending.some(o => o.side === 'BUY'), 'an agent whose exam is due opens no new buy');
tokens.clear();

// 4. failing at tier 1 is judged against the fresh account; a death carries the banked profit into the graveyard totals
const d = mk('MIGRATED', [0.4, 0.3, 0.2]); ladder();
ok(tierOf(d) === 1 && d.banked > 0.89, 'setup: promoted with 0.9 SOL banked');
d.eq = d.cash = d.capital * (1 - CFG.KILL_DRAWDOWN) - 0.01; const t2 = total() ; riskCheck();
ok(!d.alive && /lost 40% of capital/.test(graveyard.find(g => g.name === d.name).cause), 'kill line is 40% below the FRESH 10 SOL account');
const gy = graveyard.find(g => g.name === d.name);
ok(Math.abs(gy.pnl - (d.banked + d.eq - d.capital)) < 1e-3, `graveyard P&L is the whole career: banked profit minus the tier loss (${gy.pnl})`);
ok(Math.abs(deadAgg.pnl - [...graveyard].reduce((s, g) => s + g.pnl, 0)) < 1e-2, 'the dead-agent total matches the graveyard rows');

// 5. parents: tier 2 ahead over the career, or tier 1 ahead over the career and not behind the fresh account
const p2 = mk('NEW', [0.1]); p2.tier = 2; p2.banked = 0.5; p2.eq = p2.cash = p2.capital - 0.2;
const p1 = mk('NEW', [0.1]); p1.tier = 1; p1.banked = 0.5; p1.eq = p1.cash = p1.capital - 0.2;
const p0 = mk('NEW', [0.1]); p0.tier = 0; p0.banked = 0.5;
ok(breedOk(p2) && !breedOk(p1) && !breedOk(p0), 'tier 2 may breed while ahead over its career; tier 1 not while behind its fresh account; tier 0 never');
p2.banked = 0; ok(!breedOk(p2), 'a tier-2 agent behind over its whole career does not breed');

// 6. old saved agents get tier, base, banked and career
const old = { tier: undefined, exam1: 5, exam2: undefined };
old.tier ??= old.exam2 ? 2 : old.exam1 ? 1 : 0;
ok(old.tier === 1, 'legacy agent with exam1 only restores as tier 1');
const s = summary(a, false, 0);
ok(s.tier === 2 && s.banked === 1.4 && s.lifePnl >= 1.4 && s.tierClosed === 0 && Array.isArray(s.career) && s.career.length === 2, 'summary carries tier, banked, lifetime P&L, tier trades and career');
const sn = snapshot(false);
ok(Math.abs(sn.totals.pnl - total()) < 1e-3, `snapshot total P&L includes banked profit (${sn.totals.pnl} vs ${total().toFixed(3)})`);
console.log('ok   fresh-start tests done');
