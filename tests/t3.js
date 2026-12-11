const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const realRandom = Math.random;
const a = agents.find(x => x.name === 'NP-02');
ok(a.genes.speed === 0.6 && a.genes.slip === 0.15, 'archetype genes speed/slip set');
const f = txFees(a, 'curve');
console.log('     fees at speed 0.6 (defaults):', JSON.stringify(Object.fromEntries(Object.entries(f).map(([k,v])=>[k,+v.toFixed(7)]))));
const mk = (vSol) => ({ mint: 'M1', sym: 'TEST', venue: 'curve', vSol, vTok: 32190005730 * 30 / vSol * 1e-0, rTok: 500e6, rSol: vSol - 30, supply: 1e9, progress: 0.3, updatedAt: Date.now(), createdAt: Date.now() - 60e3, firstSeen: Date.now() - 60e3, hist: [[Date.now() - 30e3, 1e-8, 30]], ath: 0, mcap: 50 });
// constant k curve: vTok = k / vSol
const K = 30 * 1.073e9;
const tok = { mint: 'M1', sym: 'TEST', venue: 'curve', vSol: 40, vTok: K / 40, rTok: 600e6, rSol: 10, supply: 1e9, progress: 0.3, updatedAt: Date.now(), createdAt: Date.now() - 60e3, firstSeen: Date.now() - 60e3, hist: [[Date.now() - 30e3, 30 / (K / 30), 30]], ath: 0, mcap: 50 };
const setV = v => { tok.vSol = v; tok.vTok = K / v; tok.price = v / tok.vTok; tok.q = v; tok.updatedAt = Date.now(); tok.mcap = tok.price * 1e9; tok.ath = Math.max(tok.ath, tok.price); };
setV(40); tokens.set('M1', tok);
// 1. never lands -> expires after ORDER_TTL ticks, no cost
Math.random = () => 0.999;
const cash0 = a.cash;
let o = { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 };
let r; for (let i = 0; i < 10 && (r = tryBuy(a, o)) === 'wait'; i++);
ok(r === 'done' && a.cost.expired === 1 && a.cash === cash0 && !a.positions.has('M1'), `unlanded buy expires after ${o.tries} tries, costs nothing`);
// 2. lands after price ran 30% -> slippage fail, pays base+priority, no tip
Math.random = () => 0;
o = { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 };
setV(52);
r = tryBuy(a, o);
const paid = cash0 - a.cash;
ok(r === 'done' && a.cost.failedN === 1 && Math.abs(paid - (f.base + f.pri)) < 1e-12 && !a.positions.has('M1'), `slippage fail charges base+priority only: ${paid.toFixed(7)} SOL`);
ok(trades[trades.length - 1].side === 'FAIL', 'FAIL row on the tape: ' + trades[trades.length - 1].reason);
// 3. lands within tolerance -> fills, pays everything, rent locked
a.cooldown.clear();
o = { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 };
const cash1 = a.cash, eq1 = equity(a);
setV(53);
r = tryBuy(a, o);
const p = a.positions.get('M1');
ok(p && p.rent === CFG.ATA_RENT && [0, CFG.ACCT_RENT].some(x => Math.abs(cash1 - a.cash - (p.solIn + p.txIn + p.rent + x)) < 1e-12), `buy fills: size ${p.solIn.toFixed(3)}, tx ${p.txIn.toFixed(6)}, rent ${p.rent}`);
console.log('     buy slippage vs decision price:', p.slipIn, ' cost impact', a.cost.impact.toFixed(5), 'drift', a.cost.drift.toFixed(5));
const eq2 = equity(a);
ok(eq2 < eq1 && eq1 - eq2 < p.solIn * 0.06, `equity drop right after buying = round-trip costs: ${(eq1 - eq2).toFixed(5)} SOL (${((eq1 - eq2) / p.solIn * 100).toFixed(2)}% of size)`);
// 4. unchanged market round trip: pnl = -(fees both ways + dex fees), rent refunded
const cashB = a.cash;
o = { side: 'SELL', mint: 'M1', reason: 'time exit', snap: snapOf(tok), tries: 0 };
r = trySell(a, o);
const last = trades[trades.length - 1];
const expectedLoss = p.solIn * (1 - (1 - CFG.CURVE_FEE) ** 2) + p.txIn + txFees(a, 'curve').total + CFG.ACCT_RENT; // + the volume-tracker account paid on the first buy, now part of the trade's P&L
ok(r === 'done' && !a.positions.has('M1') && Math.abs(-last.pnl - expectedLoss) < 1e-4, `round trip P&L ${last.pnl} ≈ -(dex fees + tx fees) ${(-expectedLoss).toFixed(4)}`);
ok(Math.abs(equity(a) - eq2) < 1e-9, 'equity after the sell equals the pre-sell mark (posValue is exact)');
// 5. sell that dumps past tolerance fails, position kept, failCost attached
a.cooldown.clear(); setV(40);
tryBuy(a, { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 });
const snapS = snapOf(tok); setV(30);
r = trySell(a, { side: 'SELL', mint: 'M1', reason: 'stop-loss', snap: snapS, tries: 0 });
const p2 = a.positions.get('M1');
ok(r === 'done' && p2 && p2.fails === 1 && p2.failCost > 0, 'sell failed on slippage, position kept, failCost ' + p2.failCost.toFixed(7));
r = trySell(a, { side: 'SELL', mint: 'M1', reason: 'stop-loss', snap: snapOf(tok), tries: 0 });
const j = a.journal[a.journal.length - 1];
ok(r === 'done' && !a.positions.has('M1') && /failed on slippage first/.test(j.exec), 'retry with fresh quote sells; journal: ' + j.exec);
// 6. forced sell (kill) ignores landing and slippage
a.cooldown.clear(); setV(40); tryBuy(a, { side: 'BUY', mint: 'M1', reason: 't', snap: snapOf(tok), tries: 0 });
Math.random = () => 0.999; setV(20);
ok(fillSell(a, { mint: 'M1', reason: 'terminated' }, true) && !a.positions.has('M1'), 'forced exit fills regardless');
Math.random = realRandom;
// 7. learning picks up slippage failures
const b = agents.find(x => x.name === 'MG-01');
for (let i = 0; i < 8; i++) { b.closed++; b.losses++; b.book.push({ id: ++seq.j, t: Date.now() + i, sym: 'X', mint: 'X', reason: 'time exit', ret: -0.01, pnl: -0.01, heldS: 30, mfe: 0.01, mae: -0.02, quad: '', ef: null, watched: true, aMax: 0, aMin: 0, aEntryMax: -0.1 }); }
Object.assign(b.learn.w, { sent: 10, failed: 5, landed: 5, txFees: 0.001, vol: 1 });
const s0 = b.genes.slip; learnTick();
ok(b.learn.test && b.learn.test.gene === 'slip' && b.genes.slip > s0, 'slippage failures -> tolerance raised: ' + (b.learn.test && b.learn.test.label));
console.log('     review:', b.journal[b.journal.length - 1].text.slice(-200));
// 8. fee-heavy
const c = agents.find(x => x.name === 'MG-02');
for (let i = 0; i < 8; i++) { c.closed++; c.losses++; c.book.push({ id: ++seq.j, t: Date.now() + i, sym: 'X', mint: 'X', reason: 'time exit', ret: -0.01, pnl: -0.01, heldS: 30, mfe: 0.01, mae: -0.02, quad: '', ef: null, watched: true, aMax: 0, aMin: 0, aEntryMax: -0.1 }); }
Object.assign(c.learn.w, { sent: 8, failed: 0, landed: 8, txFees: 0.05, vol: 2 });
const sp0 = c.genes.speed; learnTick();
ok(c.learn.test && c.learn.test.gene === 'speed' && c.genes.speed < sp0, 'fee drag -> fee level lowered: ' + (c.learn.test && c.learn.test.label));
const snap = snapshot();
ok(snap.fees && snap.fees.cost.failedN >= 2 && snap.agents[0].cost && snap.agents[0].txNow, 'snapshot carries fee market, cost totals, per-agent costs');
console.log('     cost totals:', JSON.stringify(snap.fees.cost));
running = false;
