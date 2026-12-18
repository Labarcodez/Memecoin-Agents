// t20: squad focus + tougher exams (17 Dec 2026): slot config, exam thresholds, early kill, old-state loading, honest P&L display fields.
// This file runs on the DEFAULT configuration (no pins): it is the test of the new behaviour. t8, t9, t11 and t13 pin the old 3/12-trade ladder to test mechanics.
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const near = (x, y, e = 1e-9) => Math.abs(x - y) < e;
const reset = () => { agents = []; graveyard = []; deadAgg = emptyAgg(); tokens.clear(); for (const k of Object.keys(fillWhy)) delete fillWhy[k]; for (const k of Object.keys(deathLog)) delete deathLog[k]; };
const fresh = (squad = 'NEW') => { const x = newAgent(squad, randomGenes(squad), [], 1, 'Random'); x.bornAt = now() - 3600e3; x.eqHist = [[now(), x.eq]]; return x; };
const alive = sq => agents.filter(a => a.alive && a.squad === sq), unt = sq => alive(sq).filter(untested);
// A real round trip through closePosition: P&L of exactly `pnl` SOL on a 1 SOL position (return = pnl). Also feeds the running sums for the t-statistic.
let uid = 0;
const trade = (a, pnl) => {
  const mint = 'T' + (++uid), solIn = Math.max(1, -pnl * 1.5);
  a.cash -= solIn; a.positions.set(mint, { mint, sym: mint, tokens: 1, solIn, netIn: solIn, txIn: 0, rent: 0, failCost: 0, fails: 0, acct: 0, openedAt: now() - 600e3, peakRet: 0, minRet: 0, ret: 0, lastValue: solIn + pnl, entryVenue: 'curve' });
  fillSell(a, { mint, reason: 'time exit' }, true); a.eq = equity(a); a.peakEq = Math.max(a.peakEq, a.eq);
};
const run = (a, list) => { for (const p of list) { if (!a.alive) break; trade(a, p); riskCheck(); ladder(); } };
const withTier1 = (squad = 'FINAL') => { const x = fresh(squad); for (let i = 0; i < CFG.MIN_TRADES_TO_JUDGE; i++) trade(x, 0.1); (fillWhy[squad] ||= []).push({ name: x.name, moved: true }); ladder(); return x; };

// ---------------------------------------------------------------- 0. defaults
ok(JSON.stringify(CFG.SLOTS) === JSON.stringify({ FINAL: 15, NEW: 4, MIGRATED: 4 }), `default untested slots: FS 15, NP 4, MG 4 (${JSON.stringify(CFG.SLOTS)})`);
ok(CFG.MIN_TRADES_TO_JUDGE === 15 && CFG.TIER2_TRADES === 60 && CFG.EXAM2_MIN_T === 1.0 && CFG.EXAM1_WITHOUT_BEST && CFG.EXAM2_WITHOUT_BEST, 'default exams: 15 trades, then 60 trades with t >= 1.0, both without the best trade');
ok(CFG.EARLY_KILL_DD === 0.25 && CFG.EARLY_KILL_T === -1.5 && CFG.EARLY_KILL_MIN_TRADES === 30 && CFG.KILL_DRAWDOWN === 0.4, 'default early kill: -25% of capital or t <= -1.5 after 30 trades; the 40% line stays');
ok(CFG.LIVE_GATE_TRADES === 30 && CFG.LIVE_GATE_T === 1.28 && CFG.LIVE_MAX_DD === 0.2 && CFG.LIVE_AGENT_KILL === 0.25 && CFG.LIVE_REVIEW_TRADES === 10 && CFG.LIVE_DAY_LOSS === 0.08 && CFG.LIVE_FAIL_RATE === 0.5, 'live-tier gate and breakers are untouched');
ok(liveConfig({ mode: 'armed' }).ok === false, 'the live tier still refuses armed mode (shadow only)');
{ ENV.SLOTS_NEW = '7'; ENV.EXAM2_MIN_T = '1.5'; const v = [num('SLOTS_NEW', 4), num('EXAM2_MIN_T', 1)]; delete ENV.SLOTS_NEW; delete ENV.EXAM2_MIN_T; ok(v[0] === 7 && v[1] === 1.5, 'slots and exam thresholds are read from the environment / address-bar parameters'); }

// ---------------------------------------------------------------- 1. slot config
reset();
for (const sq of Object.keys(SQUADS)) for (let i = 0; i < CFG.AGENTS_PER_SQUAD; i++) fresh(sq); // the starting population: 4 per squad
topUpUntested();
ok(unt('FINAL').length === 15 && alive('FINAL').length === 15, `Final Stretch is topped up to its 15 untested slots (${unt('FINAL').length})`);
ok(unt('NEW').length === 4 && alive('NEW').length === 4 && unt('MIGRATED').length === 4 && alive('MIGRATED').length === 4, 'New Pairs and Migrated stay at 4 untested slots (no refill beyond)');
{ const np = unt('NEW')[0]; (fillWhy.NEW ||= []).push({ name: np.name, moved: true }); promote(np, 'test'); topUpUntested();
  ok(tierOf(np) === 1 && unt('NEW').length === 4 && alive('NEW').length === 5, 'a promotion is replaced: the untested rung is back to 4, the squad holds 5'); }
{ const x = unt('NEW')[0]; kill(x, 'test kill'); topUpUntested(); ok(unt('NEW').length === 4 && alive('NEW').length === 5, 'an untested death is replaced (the missing agent comes back)'); }
{ const x = unt('FINAL')[0]; kill(x, 'test kill'); topUpUntested(); ok(unt('FINAL').length === 15, 'Final Stretch death is replaced (15 again)'); }
// the squad cap: NP/MG keep their tier-1/2 seats but never grow past the cap
{ let guard = 0; while (alive('NEW').length < CFG.SQUAD_CAP.NEW && guard++ < 30) { const x = unt('NEW')[0]; (fillWhy.NEW ||= []).push({ name: x.name, moved: true }); promote(x, 'test'); topUpUntested(); }
  ok(alive('NEW').length === CFG.SQUAD_CAP.NEW && CFG.SQUAD_CAP.NEW === 12, `New Pairs grows to its cap of ${CFG.SQUAD_CAP.NEW} and stops (${alive('NEW').length})`);
  const x = unt('NEW')[0]; (fillWhy.NEW ||= []).push({ name: x.name, moved: true }); promote(x, 'test'); topUpUntested();
  ok(alive('NEW').length === 12 && unt('NEW').length === 3, `at the cap a promotion is not replaced: ${alive('NEW').length} agents, ${unt('NEW').length} untested`);
  const tier12 = alive('NEW').filter(a => tierOf(a) >= 1).length; ok(tier12 === 9, `the tier-1 agents keep their seats (${tier12})`); }
ok(capOf('FINAL') === 60 && capOf('MIGRATED') === 12 && slotsOf('MIGRATED') === 4, 'capOf / slotsOf report the per-squad values');
// an older save with more NP agents than the slots: nobody is replaced until the squad is back under its slot count
reset();
for (let i = 0; i < 10; i++) fresh('NEW');
topUpUntested(); ok(alive('NEW').length === 10, 'a squad above its slot count is not topped up (10 untested, slots 4)');
for (let i = 0; i < 6; i++) kill(unt('NEW')[0], 'test'); topUpUntested();
ok(unt('NEW').length === 4 && alive('NEW').length === 4, 'six deaths: still not replaced while 4 untested remain (the slot count)');
kill(unt('NEW')[0], 'test'); topUpUntested();
ok(unt('NEW').length === 4 && alive('NEW').length === 4, 'one more death takes it under the slot count: exactly one newcomer, back to 4');
// slots are configurable, and the legacy single number still works
{ const s0 = CFG.SLOTS.NEW; CFG.SLOTS.NEW = 6; topUpUntested(); ok(unt('NEW').length === 6, 'raising SLOTS.NEW to 6 fills six seats'); CFG.SLOTS.NEW = s0;
  CFG.UNTESTED_TARGET = 2; ok(slotsOf('FINAL') === 2 && slotsOf('NEW') === 2 && capOf('NEW') === CFG.SQUAD_MAX, 'legacy UNTESTED_TARGET gives every squad the same slots and lifts the per-squad caps'); CFG.UNTESTED_TARGET = null; }

// ---------------------------------------------------------------- 2. exam thresholds
reset();
{ const a = fresh('FINAL'); run(a, Array(14).fill(0.1));
  ok(a.alive && tierOf(a) === 0 && !examDue(a) && tierClosed(a) === 14, '14 closed trades: no exam yet (was 3), still trading');
  run(a, [0.1]); ok(a.closed === 15, 'the 15th trade closes');
  ok(a.alive && tierOf(a) === 1 && a.exam1 && near(a.banked, 1.5, 1e-9) && a.capital === CFG.START_SOL && tierClosed(a) === 0, '15 trades, ahead and ahead without the best trade: tier 1 with a fresh account and 1.5 SOL banked');
  ok(a.rs.n === 0 && a.rs.s === 0, 'the running sums restart at promotion'); }
{ const a = fresh('FINAL'); run(a, [...Array(14).fill(-0.02), 0.5]);
  ok(!a.alive && /failed the 15-trade exam: ahead only because of its best trade/.test(a.cause), `15 trades ahead only because of one trade (+0.22 realized, -0.28 without it) is shut down: "${a.cause}"`); }
{ const a = fresh('FINAL'); run(a, [...Array(14).fill(0.02), -0.5]);
  ok(!a.alive && /failed the 15-trade exam: not ahead of its capital/.test(a.cause), `15 trades behind its capital is shut down: "${a.cause}"`); }
{ const a = fresh('FINAL'); run(a, [0.5, ...Array(13).fill(-0.01), 0.3]); ok(a.alive && tierOf(a) === 1, 'two winners and small losses (realized +0.67, +0.17 without the best) pass the first exam'); }
// the second exam
{ const a = withTier1(); ok(tierOf(a) === 1 && tierClosed(a) === 0, 'setup: a tier-1 agent');
  const pass = []; for (let i = 0; i < 59; i++) pass.push([0.08, -0.02, 0.06, -0.03][i % 4]);
  run(a, pass); ok(a.alive && tierOf(a) === 1 && !examDue(a) && tierClosed(a) === 59, '59 closed trades at tier 1: no second exam yet (was 12)');
  const t = tierTStat(a); run(a, [0.06]);
  ok(a.alive && tierOf(a) === 2 && a.capital === CFG.START_SOL && tierClosed(a) === 0 && t > 1, `60 trades, ahead, ahead without the best and t=${t.toFixed(2)} >= 1: tier 2`); }
{ const a = withTier1(); const pat = []; for (let i = 0; i < 60; i++) pat.push(i % 2 ? -0.25 : 0.30); run(a, pat);
  ok(!a.alive && /failed the 60-trade exam: t-statistic 0\.\d\d below 1/.test(a.cause), `60 trades ahead and ahead without the best, but t < 1, is shut down: "${a.cause}"`); }
{ const a = withTier1(); const pat = [1.0]; for (let i = 0; i < 59; i++) pat.push(i % 2 ? -0.01 : -0.02); run(a, pat);
  ok(!a.alive && /failed the 60-trade exam: ahead only because of its best trade/.test(a.cause), `60 trades whose profit is one trade is shut down: "${a.cause}"`); }
{ const a = withTier1(); const pat = []; for (let i = 0; i < 60; i++) pat.push(i % 2 ? -0.06 : 0.05); run(a, pat); ok(!a.alive && /failed the 60-trade exam: not ahead of its capital/.test(a.cause), `a tier-1 agent behind its capital at 60 trades is shut down: "${a.cause}"`); }
// the exam waits for a flat book: an agent with an open position opens nothing and is not judged yet
{ const a = withTier1(); for (let i = 0; i < 60; i++) { if (i === 59) { a.positions.set('OPEN', { mint: 'OPEN', sym: 'O', tokens: 1, solIn: 0.5, lastValue: 0.5, openedAt: now() }); a.cash -= 0.5; } trade(a, [0.08, -0.02, 0.06, -0.03][i % 4]); }
  ladder(); ok(examDue(a) && a.alive && tierOf(a) === 1, 'exam due but a position is still open: not judged until it is settled'); a.positions.clear(); a.cash += 0.5; ladder(); ok(a.alive && tierOf(a) === 2, 'once it is flat the exam is taken and passed'); }
ok(tierTStat(fresh()) === null, 'no t-statistic before 5 trades');

// ---------------------------------------------------------------- 3. early kill
reset();
{ const a = withTier1(); for (let i = 0; i < 29; i++) { trade(a, i % 2 ? 0.01 : -0.05); riskCheck(); ladder(); }
  ok(a.alive && tierClosed(a) === 29, '29 trades with a negative mean: not yet (the t-test starts at 30)');
  trade(a, 0.01); const t = tierTStat(a); riskCheck(); ladder();
  ok(!a.alive && /^early kill: t-statistic -\d\.\d\d over 30 trades at tier 1, at or below -1\.5/.test(a.cause) && t <= -1.5, `30 trades with t=${t.toFixed(2)} <= -1.5: shut down early ("${a.cause}")`);
  ok(graveyard.some(g => g.name === a.name), 'the early kill reaches the graveyard'); }
{ const a = fresh('FINAL'); trade(a, -2.6); riskCheck(); ok(!a.alive && /^early kill: lost 25% of capital/.test(a.cause), `a tier-0 agent 26% below its capital is shut down at once ("${a.cause}")`); }
{ const a = withTier1(); trade(a, -2.4); riskCheck(); ok(a.alive, '24% below capital at tier 1 is not enough'); trade(a, -0.2); riskCheck(); ok(!a.alive && /early kill/.test(a.cause), 'a tier-1 agent past -25% is shut down'); }
{ const a = fresh('FINAL'); a.tier = 2; a.exam1 = a.exam2 = now(); trade(a, -2.6); riskCheck(); ok(a.alive, 'tier 2 is not subject to the early kill (only the 40% line)'); trade(a, -1.6); riskCheck(); ok(!a.alive && /lost 40% of capital/.test(a.cause), 'tier 2 still dies at the existing 40% line'); }
{ const a = fresh('FINAL'); for (let i = 0; i < 40; i++) trade(a, i % 2 ? 0.01 : -0.05); a.tier = 2; a.exam1 = a.exam2 = now(); ladder(); ok(a.alive, 'the t-test early kill does not apply at tier 2'); }
{ CFG.EARLY_KILL_DD = 0; const a = fresh('FINAL'); trade(a, -2.6); riskCheck(); ok(a.alive, 'EARLY_KILL_DD=0 switches the equity rule off'); CFG.EARLY_KILL_DD = 0.25; }

// ---------------------------------------------------------------- 4. loading older saves
{
  reset();
  const sf = CFG.STATE_FILE;
  // (a) the real old save from before tiers existed
  fs.copyFileSync('old-state.json', sf);
  let loaded = false, err = null; try { loaded = load(); } catch (e) { err = e; }
  ok(!err && loaded && agents.length === 12, `the old save (no tiers, no running sums) loads (${agents.length} agents)`);
  ok(agents.every(a => a.rs === null || (a.rs && Number.isFinite(a.rs.n))), 'every loaded agent has valid running sums or none');
  ok(agents.every(a => Number.isFinite(a.eq) && Number.isFinite(examNeed(a))), 'no NaN after loading');
  let threw = null; try { for (let i = 0; i < 5; i++) { riskCheck(); ladder(); topUpUntested(); } snapshot(true); } catch (e) { threw = e; }
  ok(!threw, 'ladder, risk check, refill and snapshot run on the old save without crashing' + (threw ? ': ' + threw.message : ''));
  ok(unt('FINAL').length === 15 && alive('NEW').length === 4 && alive('MIGRATED').length === 4, `after loading, Final Stretch is filled to its 15 slots (${unt('FINAL').length}); NP ${alive('NEW').length} and MG ${alive('MIGRATED').length} are not forced up`);
}
{
  // (b) agents that were mid-exam under the old thresholds (3 and 12 trades), saved by the previous engine (no rs) -> judged under the new ones
  reset(); const sf = CFG.STATE_FILE;
  const mk = (squad, tier, n, rets) => { const x = fresh(squad); x.tier = tier; if (tier >= 1) x.exam1 = now() - 1e6; if (tier >= 2) x.exam2 = now() - 1e5;
    x.closed = n; x.realized = rets.reduce((s, v) => s + v, 0); x.eq = x.cash = x.capital + x.realized; x.wins = rets.filter(v => v > 0).length; x.losses = n - x.wins;
    x.book = rets.slice(-60).map(r => ({ pnl: r, ret: r })); x.bestPnl = Math.max(...rets); delete x.rs; return x; };
  const m0 = mk('FINAL', 0, 3, [0.2, 0.1, 0.3]);           // old exam 1 was due at 3 trades
  const m1 = mk('FINAL', 1, 12, Array(12).fill(0.05));      // old exam 2 was due at 12 trades
  const m2 = mk('FINAL', 1, 70, Array.from({ length: 70 }, (_, i) => (i % 2 ? -0.1 : 0.2))); // already past 60 trades at tier 1, book holds only the last 60
  const m3 = mk('FINAL', 0, 20, Array.from({ length: 20 }, (_, i) => (i % 5 === 0 ? -0.1 : 0.05))); // past 15 trades at tier 0
  const m4 = mk('NEW', 0, 20, Array(20).fill(-0.05));       // past 15 trades at tier 0, behind
  const names = [m0, m1, m2, m3, m4].map(x => x.name);
  save();
  agents = []; graveyard = []; deadAgg = emptyAgg(); let err = null, ld = false; try { ld = load(); } catch (e) { err = e; }
  ok(!err && ld, 'a save with agents mid-exam under the old thresholds loads' + (err ? ': ' + err.message : ''));
  const by = n => agents.find(a => a.name === n);
  ok(by(names[0]) && !examDue(by(names[0])) && by(names[1]) && !examDue(by(names[1])), 'agents with 3 and 12 trades are no longer due: they keep trading toward 15 and 60');
  ok(by(names[2]).rs === null, 'a tier-1 agent whose book does not cover its 70 trades has no running sums (falls back to the book)');
  ok(by(names[3]).rs && by(names[3]).rs.n === 20 && near(by(names[3]).rs.s, 20 * 0.05 - 4 * 0.15, 1e-9), 'running sums are rebuilt from the book when it covers every trade at the tier');
  const t2 = tierTStat(by(names[2])); ok(t2 !== null && Number.isFinite(t2), `the t-statistic of the 70-trade agent comes from its book (t=${t2 && t2.toFixed(2)})`);
  let thr = null; try { riskCheck(); ladder(); } catch (e) { thr = e; }
  ok(!thr, 'judging old-state agents under the new thresholds does not crash' + (thr ? ': ' + thr.message : ''));
  ok(by(names[0]) && by(names[0]).alive && tierOf(by(names[0])) === 0, 'the 3-trade agent is not judged yet');
  ok(by(names[1]) && by(names[1]).alive && tierOf(by(names[1])) === 1, 'the 12-trade tier-1 agent is not judged yet');
  ok(by(names[2]) && by(names[2]).alive && tierOf(by(names[2])) === 2 && near(by(names[2]).banked, 3.5, 1e-9), 'the 70-trade tier-1 agent (t=2.6, best trade read from its book) is judged now and promoted to tier 2');
  ok(by(names[3]) && tierOf(by(names[3])) === 1, 'a tier-0 agent already past 15 trades and ahead (even without its best) is promoted');
  ok(!by(names[4]) && graveyard.some(g => g.name === names[4] && /failed the 15-trade exam/.test(g.cause)), 'a tier-0 agent past 15 trades and behind is shut down with the 15-trade cause text');
}
{
  // (c) a save with more NP/MG agents than the new slots and cap: loads whole, extra agents are not replaced until the squad is under its slot count
  reset(); for (let i = 0; i < 15; i++) { fresh('NEW'); fresh('MIGRATED'); } for (let i = 0; i < 15; i++) fresh('FINAL');
  save(); agents = []; graveyard = []; deadAgg = emptyAgg(); ok(load() && alive('NEW').length === 15 && alive('MIGRATED').length === 15, 'a save with 15 NP and 15 MG agents loads whole');
  topUpUntested(); ok(alive('NEW').length === 15 && alive('MIGRATED').length === 15 && alive('FINAL').length === 15, 'nothing is spawned or removed on load');
  for (let i = 0; i < 11; i++) { kill(unt('NEW')[0], 'test'); topUpUntested(); }
  ok(alive('NEW').length === 4, `eleven deaths in the 15-agent squad are not replaced until it is down to its 4 slots (${alive('NEW').length})`);
  kill(unt('NEW')[0], 'test'); topUpUntested(); ok(alive('NEW').length === 4, 'then the next death is replaced');
}

// ---------------------------------------------------------------- 5. honest P&L display fields
{
  reset(); const a = withTier1(); for (let i = 0; i < 7; i++) trade(a, i % 2 ? -0.02 : 0.05);
  const b = fresh('NEW'); trade(b, 0.2);
  for (const x of agents) x.eq = equity(x);
  const s = snapshot(true), A = s.agents.find(x => x.name === a.name), B = s.agents.find(x => x.name === b.name);
  ok(A.banked === 1.5 && A.bankedEarlier === 1.5, 'banked profit from earlier exams is reported (1.5 SOL)');
  ok(near(A.earnedTier, A.equity - A.capital, 1e-3) && A.earnedTier === A.pnl, `earned at this tier = equity - capital since promotion (${A.earnedTier})`);
  ok(A.tierClosed === 7 && B.tierClosed === 1 && B.banked === 0 && B.earnedTier === B.pnl, 'trades since promotion are reported per agent (7 and 1)');
  ok(A.tier === 1 && A.tierTStat !== null && Number.isFinite(A.tierTStat), `the t-statistic at this tier is reported (${A.tierTStat})`);
  ok(A.lifePnl === r4(A.earnedTier + A.banked) || near(A.lifePnl, A.earnedTier + A.banked, 2e-4), 'earned + banked = career P&L');
  ok(s.cfg.SLOTS && s.cfg.SLOTS.FINAL === 15 && s.cfg.SLOTS.NEW === 4 && s.cfg.SQUAD_CAP.NEW === 12 && s.cfg.MIN_TRADES_TO_JUDGE === 15 && s.cfg.TIER2_TRADES === 60 && s.cfg.EXAM2_MIN_T === 1 && s.cfg.EARLY_KILL_DD === 0.25 && s.cfg.EARLY_KILL_T === -1.5 && s.cfg.EARLY_KILL_MIN_TRADES === 30 && typeof s.cfg.VERSION === 'string', 'the page state carries the slots, caps, exam thresholds and the version');
  ok(s.dead && s.dead.bySquad && Object.keys(SQUADS).every(k => s.dead.bySquad[k] && 'count' in s.dead.bySquad[k] && 'closed' in s.dead.bySquad[k] && 'wins' in s.dead.bySquad[k] && 'pnl' in s.dead.bySquad[k]), 'the page state carries dead.bySquad for the retired-agent table');
  const c = fresh('MIGRATED'); trade(c, -0.1); trade(c, 0.05); kill(c, 'test');
  const s2 = snapshot(false); const d = s2.dead.bySquad.MIGRATED;
  ok(d.count === 1 && d.closed === 2 && d.wins === 1 && near(d.pnl, -0.05, 1e-9), 'dead.bySquad holds trades, wins and P&L per squad (1 agent, 2 trades, 1 win, -0.05)');
}

console.log('ok   t20 squad focus and exam thresholds done');
