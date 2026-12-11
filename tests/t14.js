// t14: the live tier (shadow). Separation from the paper arena, balance-scaled sizing, breakers, money identity, input refusal, persistence
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
Math.random = () => 0; // every order lands
const K = 30 * 1.073e9;
const tok = { mint: 'M1', sym: 'TEST', venue: 'curve', vSol: 40, vTok: K / 40, rTok: 600e6, rSol: 10, supply: 1e9, progress: 0.3, updatedAt: Date.now(), createdAt: Date.now() - 60e3, firstSeen: Date.now() - 60e3, hist: [[Date.now() - 30e3, 30 / (K / 30), 30]], ath: 0, mcap: 50 };
const setV = v => { tok.vSol = v; tok.vTok = K / v; tok.price = v / tok.vTok; tok.q = v; tok.updatedAt = Date.now(); tok.mcap = tok.price * 1e9; tok.ath = Math.max(tok.ath, tok.price); };
setV(40); tokens.set('M1', tok);
const paperTotals = () => agents.reduce((s, a) => s + a.eq - a.capital + (a.banked || 0), 0) + deadAgg.pnl;
const mkTier2 = (rets, over = {}) => { // a tier-2 paper agent with a given record at its tier
  const a = newAgent('NEW', randomGenes('NEW'), [], 1, 'Random');
  a.tier = 2; a.base = { closed: 0, wins: 0, losses: 0, realized: 0, fees: 0 }; a.closed = rets.length; a.wins = rets.filter(r => r > 0).length; a.losses = rets.length - a.wins;
  a.book = rets.map(r => ({ ret: r, pnl: r * 0.5 })); a.realized = a.book.reduce((s, r) => s + r.pnl, 0); a.capital = a.cash = CFG.START_SOL; a.eq = a.capital + a.realized; a.cash = a.eq; a.bestPnl = Math.max(...a.book.map(r => r.pnl));
  Object.assign(a, over); return a;
};
const wins = Array.from({ length: 40 }, (_, i) => (i % 4 === 3 ? -0.04 : 0.05 + (i % 5) * 0.01)); // steady, positive, not one lucky trade

// 1. off by default; configuration is validated
ok(L.mode === 'off' && !liveEntryOpen() && liveAgents.length === 0, 'the live tier starts OFF with no agents');
ok(liveConfig({ mode: 'armed' }).ok === false, 'mode armed (real orders) is refused');
const keyLike = '5Kd3NBUAdUnhyzenEwVLy9pBKxSwXvE9FMPyR4UKZvpe6E3AgLr4KUBuS6WpPDtkRqNDQ4rR2f58xJcmH5jjyiVN'; // shaped like a base58 secret key: wrong length for an address
ok(liveConfig({ wallet: keyLike }).ok === false && L.wallet === '' && !JSON.stringify(L).includes(keyLike.slice(0, 20)), 'an 88-character base58 string (secret-key shaped) is refused and not stored');
for (const bad of ['word1 word2 word3 word4', '[12,34,56]', '{"k":1}', 'abc', '<script>']) ok(liveConfig({ wallet: bad }).ok === false && L.wallet === '', `refused and not stored: ${bad.slice(0, 16)}`);
ok(!events.some(e => /5Kd3NBUAd|word1 word2/.test(JSON.stringify(e))), 'a refused address is never logged');
ok(liveConfig({ manual: -1 }).ok === false && liveConfig({ manual: 'x' }).ok === false, 'a bad manual balance is refused');
ok(liveConfig({ wallet: '11111111111111111111111111111111' }).ok === true && L.wallet === '11111111111111111111111111111111', 'a public-address-shaped string is accepted');
ok(liveConfig({ wallet: '' }).ok === true && L.wallet === '', 'the wallet address can be cleared');

// 2. the gate
const strong = mkTier2(wins), thin = mkTier2(wins.slice(0, 12)), lucky = mkTier2([2, ...Array(29).fill(-0.01)], { eq: CFG.START_SOL + 1 }), flat = mkTier2(Array(35).fill(0.0001).map((x, i) => (i % 2 ? x : -x * 3)));
ok(liveGate(strong)[0] === true, `steady tier-2 agent with 40 trades passes the gate (${liveGate(strong)[1]})`);
ok(!liveGate(thin)[0] && /of 30 trades/.test(liveGate(thin)[1]), 'too few trades at tier 2: not eligible');
ok(!liveGate(lucky)[0], `ahead only because of one trade: not eligible (${liveGate(lucky)[1]})`);
const sd = agents.length;
liveConfig({ mode: 'shadow', manual: 10 });
ok(liveEntryOpen() === false, 'shadow mode with no ledger opened yet: no entries');
L.deployAt = now(); liveTick(); // (deployment waits for the next step)
ok(L.startBank === 10 && L.pool === 10 && Math.abs(liveBank() - 10) < 1e-12 && liveEntryOpen(), 'first tick opens the ledger with the manual 10 SOL');
const pt0 = paperTotals();
L.deployAt = 0; liveTick();
ok(liveAgents.length === 1 && liveAgents[0].live && liveAgents[0].twin === strong.id && liveAgents[0].tier === 3, 'the qualified agent is copied into the live tier');
ok(!agents.includes(liveAgents[0]) && agents.length === sd && agents.includes(strong), 'the live copy is NOT in the paper arena; the paper agent stays');
const A = liveAgents[0];
ok(Math.abs(A.capital - (10 - 0.05) * 0.8 / 3) < 1e-9, `allocation = (balance - reserve) x 0.8 / 3 = ${A.capital.toFixed(4)}`);
ok(Math.abs(liveBank() - 10) < 1e-9, 'deploying moves SOL between pool and agent: the balance is unchanged');
ok(JSON.stringify(A.genes) === JSON.stringify(strong.genes) && A.genes !== strong.genes && A.frozen, 'the copy has the same genome, frozen, and is a separate object');
ok(Math.abs(paperTotals() - pt0) < 1e-12, 'paper totals are unchanged by the deployment');

// 3. trading: sizing is capped and scaled to the balance, the live tape is separate
A.genes.sizePct = 0.9; A.genes.maxOpen = 4; A.cooldown.clear(); setV(40); const capBefore = liveTradeCap();
const paperTrades = trades.length;
tryBuy(A, { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 });
const pos = A.positions.get('M1');
ok(pos && pos.solIn <= capBefore + 1e-9 && pos.solIn > 0.9 * capBefore, `order capped at min(${CFG.LIVE_MAX_TRADE_SOL} SOL, ${CFG.LIVE_MAX_TRADE_PCT * 100}% of the balance): ${pos?.solIn.toFixed(4)} <= ${capBefore.toFixed(4)}`);
ok(trades.length === paperTrades && L.trades.length >= 1 && L.trades.at(-1).side === 'BUY', 'the BUY is on the live tape, not the paper tape');
ok(Math.abs(paperTotals() - pt0) < 1e-12, 'a live trade does not move the paper totals');
ok(snapshot().totals.pnl === r4(paperTotals()) && snapshot().agents.every(a => !a.name.startsWith('LV-')) && snapshot().live.agents.every(a => a.name.startsWith('LV-')), 'the paper snapshot lists no live agent; the live snapshot lists only live agents');
ok(liveExposure() <= CFG.LIVE_MAX_EXPOSURE * liveBank() + 1e-9, 'open exposure is inside its cap');
// exposure cap
A.cooldown.clear(); const tok2 = { ...tok, mint: 'M2', sym: 'T2' }; tokens.set('M2', tok2); A.genes.maxOpen = 6;
const room0 = liveRoom(); L.fails = [];
ok(room0 >= 0, 'room under the exposure cap is never negative');
// sell it back
setV(44); trySell(A, { side: 'SELL', mint: 'M1', reason: 'test', snap: snapOf(tok), tries: 0 }); A.eq = equity(A);
ok(!A.positions.has('M1') && A.closed === 1, 'live position closed through the normal sell path');
const id1 = liveBank() - L.startBank - L.flows;
ok(Math.abs(id1 - livePnl()) < 1e-12, 'identity: balance - start - flows = live P&L');
ok(Math.abs(paperTotals() - pt0) < 1e-12, 'closing a live trade does not move the paper totals');

// 4. scaling with deposits and withdrawals
const share0 = liveSlotShare(), bank0 = liveBank(), pnl0 = livePnl();
L.manual = 30; liveTick();
ok(Math.abs(L.flows - 20) < 1e-9 && Math.abs(liveBank() - (bank0 + 20)) < 1e-9 && Math.abs(livePnl() - pnl0) < 1e-9, 'a 20 SOL deposit raises the balance, not the profit');
ok(Math.abs(A.capital - liveSlotShare()) < 1e-6 && liveSlotShare() > share0 * 2.5, `the live agent's account scaled up with the balance (${share0.toFixed(2)} -> ${A.capital.toFixed(2)} SOL)`);
ok(liveTradeCap() === Math.min(CFG.LIVE_MAX_TRADE_SOL, CFG.LIVE_MAX_TRADE_PCT * liveBank()), 'the per-order cap follows the balance');
L.manual = 5; liveTick(); liveTick();
ok(L.flows < 20 && Math.abs(livePnl() - pnl0) < 1e-9, 'a withdrawal lowers the balance and the flows, not the profit');
ok(A.capital <= liveSlotShare() * 1.1 + 1e-9 || A.cash < 0.01, `the account scaled back down (${A.capital.toFixed(2)} SOL)`);
ok(L.pool >= -1e-12 && A.cash >= -1e-12 && A.capital > 0, 'no negative pool, cash or capital after scaling');

// 5. breakers
const b1 = liveBank();
L.peakAdj = (liveBank() - L.flows) / (1 - CFG.LIVE_MAX_DD) * 1.01; // pretend the peak was well above
tryBuy(A, { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 }); A.cooldown.clear();
liveBreakers();
ok(L.halt && L.halt.hard && /from its peak/.test(L.halt.why), `drawdown past ${CFG.LIVE_MAX_DD * 100}% halts the tier: ${L.halt?.why}`);
ok(liveAgents.every(a => a.positions.size === 0), 'a hard halt sold every live position');
ok(!liveEntryOpen(), 'a halted tier opens nothing');
const queued = { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 }; A.cooldown.clear();
ok(tryBuy(A, queued) === 'done' && !A.positions.has('M1'), 'an order queued before the halt is dropped, not filled');
liveTick(); const wasHalted = !!L.halt;
ok(wasHalted, 'the halt stays until it is cleared by hand');
liveConfig({ op: 'resume' });
ok(!L.halt && Math.abs(L.peakAdj - (liveBank() - L.flows)) < 1e-9, 'resume clears the halt and restarts the peak');
// day loss
L.dayAdj0 = (liveBank() - L.flows) / (1 - CFG.LIVE_DAY_LOSS) * 1.01; liveBreakers();
ok(L.halt && !L.halt.hard && L.halt.until > now(), `a day loss halts entries for the rest of the day: ${L.halt?.why?.slice(0, 40)}`);
L.halt.until = now() - 1; L.dayAdj0 = liveBank() - L.flows; liveBreakers();
ok(!L.halt, 'a timed halt ends by itself');
// fail rate
L.fails = Array(12).fill(1); liveBreakers();
ok(L.halt && /orders failed/.test(L.halt.why), 'a run of failed orders halts entries');
liveConfig({ op: 'resume' });
ok(Math.abs(livePnl() - (liveBank() - L.startBank - L.flows)) < 1e-12, 'the money identity still holds after the breakers');

// 6. retirement returns the money
const pool0 = L.pool, eqA = equity(A);
liveRetire(A, 'test');
ok(liveAgents.length === 0 && Math.abs(L.pool - (pool0 + eqA)) < 1e-9 && L.graveyard.length === 1 && Math.abs(liveBank() - (pool0 + eqA)) < 1e-9, 'a retired live agent returns its equity to the pool and goes to the live graveyard');
ok(graveyard.every(g => !String(g.name).startsWith('LV-')) && deadAgg.count === 0, 'the paper graveyard and dead totals did not receive it');
L.deployAt = 0; liveTick();
ok(liveAgents.length === 0, 'the same paper agent is not redeployed for 24 hours after a retirement');

// 7. persistence
Object.keys(L.retired).forEach(k => delete L.retired[k]); L.deployAt = 0; liveTick();
ok(liveAgents.length === 1, 'redeployed after the cool-off');
const A2 = liveAgents[0]; A2.cooldown.clear(); setV(40); tryBuy(A2, { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 });
const before = JSON.stringify({ bank: r4(liveBank()), pool: r4(L.pool), flows: L.flows, start: L.startBank, pnl: r4(livePnl()), n: liveAgents.length, pos: liveAgents.map(a => [...a.positions.keys()]), cash: liveAgents.map(a => r4(a.cash)), tape: L.trades.length });
const saved = JSON.parse(JSON.stringify(liveSave(0)));
liveLoad(saved);
const after = JSON.stringify({ bank: r4(liveBank()), pool: r4(L.pool), flows: L.flows, start: L.startBank, pnl: r4(livePnl()), n: liveAgents.length, pos: liveAgents.map(a => [...a.positions.keys()]), cash: liveAgents.map(a => r4(a.cash)), tape: L.trades.length });
ok(before === after, 'save then load restores the live ledger, agents, positions and tape exactly');
ok(liveAgents.every(a => a.live && a.tier === 3 && a.positions instanceof Map), 'loaded live agents are still live tier-3 agents');
liveLoad(undefined); ok(L.mode === 'off' && liveAgents.length === 0 && L.startBank === null, 'an old save without a live section loads as an empty OFF live tier');
liveLoad({ mode: 'shadow', startBank: 'x', pool: null, agents: [{ name: 'LV-X', genes: randomGenes('NEW'), squad: 'NEW', capital: null, cash: NaN, positions: [{ mint: 'q', solIn: 0, tokens: 0 }] }], wallet: 'not a key' });
ok(L.wallet === '' && Number.isFinite(liveBank()) && liveAgents.every(a => Number.isFinite(a.capital) && Number.isFinite(a.cash) && a.positions.size === 0), 'a damaged live section loads without NaN and drops a bad wallet string');
liveLoad(saved);

// 8. switching off and reset
liveConfig({ mode: 'off' }); liveTick();
ok(liveAgents.length === 0 && L.mode === 'off', 'switching the tier off retires every live agent');
ok(Math.abs(liveBank() - L.pool) < 1e-12 && Math.abs(livePnl() - (L.pool - L.startBank - L.flows)) < 1e-12, 'all live money is back in the ledger');
liveConfig({ op: 'reset' });
ok(L.startBank === null && L.pool === 0 && L.trades.length === 0 && L.mode === 'off', 'reset empties the live ledger');
console.log('ok   live tier tests done');
