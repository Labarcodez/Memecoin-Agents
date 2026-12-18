// Builds a saved arena (written to STATE_FILE) with promoted agents, banked profit, a slipping agent and retired agents in every squad,
// for the browser test tests/pw-page.mjs. Run through make-harness.mjs like the other tests.
for (const a of [...agents]) agents = agents.filter(x => x !== a);
graveyard = []; deadAgg = emptyAgg();
let uid = 0;
const fresh = (squad) => { const x = newAgent(squad, randomGenes(squad), [], 1, 'Random'); x.bornAt = now() - 3600e3; x.eqHist = [[now() - 3000e3, x.eq], [now(), x.eq]]; return x; };
const trade = (a, pnl) => {
  const mint = 'T' + (++uid), solIn = Math.max(1, -pnl * 1.5);
  a.cash -= solIn; a.positions.set(mint, { mint, sym: mint, tokens: 1, solIn, netIn: solIn, txIn: 0, rent: 0, failCost: 0, fails: 0, acct: 0, openedAt: now() - 600e3, peakRet: 0, minRet: 0, ret: 0, lastValue: solIn + pnl, entryVenue: 'curve' });
  fillSell(a, { mint, reason: 'time exit' }, true); a.eq = equity(a); a.peakEq = Math.max(a.peakEq, a.eq);
};
const up = (squad, n, pat) => { const x = fresh(squad); for (let i = 0; i < CFG.MIN_TRADES_TO_JUDGE; i++) trade(x, 0.1); (fillWhy[squad] ||= []).push({ name: x.name, moved: true }); ladder(); for (let i = 0; i < n; i++) trade(x, pat[i % pat.length]); return x; };
const fs1 = up('FINAL', 22, [0.05, -0.02, 0.03]);           // tier 1, banked 1.5, earned > 0
const fs2 = up('FINAL', 9, [-0.04, 0.01]);                  // tier 1, slipping (behind its fresh account)
const t2 = up('MIGRATED', 60, [0.08, -0.02, 0.06, -0.03]);  // tier 2 after 60 trades
const np1 = up('NEW', 3, [0.02]);
for (let i = 0; i < 8; i++) trade(t2, i % 4 ? 0.03 : -0.01); // the tier-2 agent has traded since its promotion
for (const sq of Object.keys(SQUADS)) { for (let i = 0; i < CFG.AGENTS_PER_SQUAD; i++) fresh(sq); }
topUpUntested();
for (const x of agents.filter(a => untested(a) && a.squad === 'FINAL').slice(0, 5)) trade(x, 0.05);
for (const sq of Object.keys(SQUADS)) { const d = fresh(sq); for (let i = 0; i < 12; i++) trade(d, i % 3 ? -0.05 : 0.04); kill(d, 'test: retired for the page test'); }
for (const x of agents) x.eq = equity(x);
sampleHistories(); save();
console.log('ok   page-test state written: ' + agents.length + ' agents, tiers ' + JSON.stringify([0, 1, 2].map(t => agents.filter(a => tierOf(a) === t).length)) + ', dead ' + deadAgg.count + ', ' + [fs1, fs2, t2, np1].map(x => x.name + ':tier' + tierOf(x)).join(' '));
