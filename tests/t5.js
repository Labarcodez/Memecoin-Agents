const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
ok(feeOf({ venue: 'curve' }) === 0.0125, 'curve fee 1.25%');
ok(feeOf({ venue: 'amm', mcap: 410 }) === 0.0125 && feeOf({ venue: 'amm', mcap: 500 }) === 0.012 && feeOf({ venue: 'amm', mcap: 5000 }) === 0.01 && feeOf({ venue: 'amm', mcap: 2e5 }) === 0.003, 'PumpSwap tiers by market cap');
const a = agents[0]; a.genes.speed = 0; let f = txFees(a, 'curve');
ok(f.tip >= 0.000001 - 1e-12, 'Jito tip never below 1,000 lamports: ' + f.tip);
a.genes.speed = 1; f = txFees(a, 'amm'); console.log('     top fee level, PumpSwap:', JSON.stringify(f));
// first buy pays the account setup once per program
const tok = { mint: 'Z1', sym: 'Z', venue: 'curve', vSol: 40, vTok: 800e6, rTok: 500e6, rSol: 10, supply: 1e9, progress: 0.3, price: 40 / 800e6, q: 40, updatedAt: Date.now(), createdAt: Date.now() - 60e3, firstSeen: Date.now() - 60e3, hist: [], ath: 40 / 800e6, mcap: 50 };
tokens.set('Z1', tok); const rnd = Math.random; Math.random = () => 0;
const b = agents[1]; delete b.accts; const c0 = ensureCost(b).accounts || 0;
tryBuy(b, { mint: 'Z1', reason: 't', snap: snapOf(tok), tries: 0 });
ok(Math.abs((b.cost.accounts - c0) - CFG.ACCT_RENT) < 1e-12, 'volume-tracker account paid on the first curve buy');
trySell(b, { mint: 'Z1', reason: 't', snap: snapOf(tok), tries: 0 }, true); b.cooldown.clear();
tryBuy(b, { mint: 'Z1', reason: 't', snap: snapOf(tok), tries: 0 });
ok(Math.abs((b.cost.accounts - c0) - CFG.ACCT_RENT) < 1e-12, '...and not again');
// curve sells out: pay only for what is left
const c = agents[2]; c.cash = 10; c.genes.sizePct = 0.25;
const t2 = { ...tok, mint: 'Z2', rTok: 3.97e6, vTok: 283e6, vSol: 113.7, rSol: 83.6, progress: 0.995, price: 113.7 / 283e6 };
tokens.set('Z2', t2); const cash0 = c.cash;
tryBuy(c, { mint: 'Z2', reason: 't', snap: snapOf(t2), tries: 0 }); Math.random = rnd;
const p = c.positions.get('Z2');
ok(p && p.solIn < 2.5 && Math.abs(p.tokens - 3.97e6) < 1, `capped curve buy charged ${p && p.solIn.toFixed(3)} SOL for the last ${p && (p.tokens / 1e6).toFixed(2)}M tokens`);
// RPC budget routes overflow to the free endpoint
CFG.RPC_BUDGET_HOUR = 5; RPCS.length = 0; RPCS.push({ url: 'x', host: 'own', chunk: 100, until: 0, fails: 0 }, { url: 'y', host: 'free', chunk: 10, until: 0, fails: 0 });
const m = Math.floor(Date.now() / 60e3); RPCS[0].mins = new Map([[m, 5]]);
ok(pickRpc().host === 'free' && overBudget(RPCS[0]), 'over the hourly cap -> free endpoint');
RPCS[0].mins = new Map([[m - 61, 50], [m, 2]]);
ok(pickRpc().host === 'own', 'calls older than an hour roll off -> back to your RPC');
running = false;
