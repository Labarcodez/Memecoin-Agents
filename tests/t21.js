// t21: fill model (CFG.FILL_MODEL). 'current' fills at the landing reserves; 'conservative' is never better than the quote of the decision snapshot,
// pays adverse moves in full, takes FILL_SLIP off, draws no extra random numbers, and keeps the drift telemetry consistent.
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const realRandom = Math.random;
ok(CFG.FILL_MODEL === 'conservative' || CFG.FILL_MODEL === 'current', 'FILL_MODEL is a known value: ' + CFG.FILL_MODEL);
const K = 30 * 1.073e9;
const mkTok = () => ({ mint: 'F1', sym: 'FILL', venue: 'curve', vSol: 40, vTok: K / 40, rTok: 600e6, rSol: 10, supply: 1e9, progress: 0.3, updatedAt: Date.now(), createdAt: Date.now() - 60e3, firstSeen: Date.now() - 60e3, hist: [], ath: 0, lastChange: Date.now(), q: 40, price: 0, mcap: 0 });
const tok = mkTok();
const setV = v => { tok.vSol = v; tok.vTok = K / v; tok.price = v / tok.vTok; tok.q = v; tok.updatedAt = Date.now(); tok.mcap = tok.price * 1e9; tok.ath = Math.max(tok.ath, tok.price); };
tokens.set('F1', tok);
const fresh = () => { const a = agents.find(x => x.name === 'NP-02'); a.cooldown.clear(); a.positions.clear(); a.pending = []; a.cash = 10; a.capital = 10; a.accts = {}; a.cost = emptyCost(); return a; };
let draws = 0; Math.random = () => { draws++; return 0; }; // always lands
// buy at a price that FELL between decision and landing (favourable), a flat price, and one that ROSE (adverse, inside tolerance)
const buy = (model, slip, vDecide, vLand) => {
  CFG.FILL_MODEL = model; CFG.FILL_SLIP = slip; const a = fresh(); setV(vDecide); const snap = snapOf(tok); setV(vLand);
  draws = 0; const r = tryBuy(a, { side: 'BUY', mint: 'F1', reason: 't', snap, tries: 0 }); const p = a.positions.get('F1');
  return { a, p, r, snap, draws, into: p ? p.solIn : 0, drift: a.cost.drift };
};
const down = buy('current', 0, 40, 38), downC = buy('conservative', 0, 40, 38);
const expectDown = quoteBuy(downC.snap, downC.p.solIn * (1 - CFG.PLATFORM_FEE));
ok(down.p.tokens > downC.p.tokens, `current credits the favourable move (${down.p.tokens.toExponential(4)} tokens), conservative does not (${downC.p.tokens.toExponential(4)})`);
ok(Math.abs(downC.p.tokens / expectDown - 1) < 1e-9, 'conservative buy after a price fall = exactly the decision-snapshot quote');
const up = buy('current', 0, 40, 42), upC = buy('conservative', 0, 40, 42);
ok(Math.abs(up.p.tokens / upC.p.tokens - 1) < 1e-12, 'an adverse move is paid in full in both models (identical tokens)');
const flatC = buy('conservative', 0, 40, 40), flat = buy('current', 0, 40, 40);
ok(Math.abs(flatC.p.tokens / flat.p.tokens - 1) < 1e-12, 'unchanged market: conservative = current');
const sl = buy('conservative', 0.01, 40, 40);
ok(Math.abs(sl.p.tokens / flat.p.tokens - 0.99) < 1e-9, 'FILL_SLIP 1% takes 1% of the tokens');
ok(down.draws === downC.draws && up.draws === upC.draws, `no extra random draws (current ${down.draws}, conservative ${downC.draws})`);
const dd = downC.drift, du = upC.drift;
// 'effective' price = tokens-weighted average vs the snapshot's spot price, so a second-order residue (impact differs at the other price) remains; the favourable credit itself must be gone
ok(dd > -0.003 * downC.into && du > 0, `drift telemetry in conservative mode shows no favourable credit (fall ${dd.toExponential(2)}, rise ${du.toExponential(2)} SOL on ${downC.into.toFixed(2)} SOL); current shows ${down.drift.toFixed(6)}`);
ok(down.drift < -1e-6, 'current mode still reports the favourable drift as before');
// slippage-failure rule is unchanged by the model: tolerance is judged on the landing quote
CFG.FILL_MODEL = 'conservative'; CFG.FILL_SLIP = 0; { const a = fresh(); setV(40); const snap = snapOf(tok); setV(60); const r = tryBuy(a, { side: 'BUY', mint: 'F1', reason: 't', snap, tries: 0 }); ok(r === 'done' && a.cost.failedN === 1 && !a.positions.has('F1'), 'a buy past the slippage tolerance still fails on chain in conservative mode'); }
// sells: price ROSE between decision and landing (favourable) / fell (adverse)
const sell = (model, slip, vOpen, vDecide, vLand) => {
  CFG.FILL_MODEL = 'current'; CFG.FILL_SLIP = 0; const a = fresh(); setV(vOpen); tryBuy(a, { side: 'BUY', mint: 'F1', reason: 't', snap: snapOf(tok), tries: 0 });
  const p = a.positions.get('F1'); setV(vDecide); const snap = snapOf(tok); setV(vLand); CFG.FILL_MODEL = model; CFG.FILL_SLIP = slip;
  a.cost = emptyCost(); const cash0 = a.cash; const r = trySell(a, { side: 'SELL', mint: 'F1', reason: 'take-profit', snap, tries: 0 }); const last = trades[trades.length - 1];
  return { a, r, last, got: a.cash - cash0, snap, p, drift: a.cost.drift };
};
const sUp = sell('current', 0, 40, 44, 46), sUpC = sell('conservative', 0, 40, 44, 46);
const wantSell = quoteSell(sUpC.snap, sUpC.p.tokens, sUpC.p.netIn);
ok(sUp.got > sUpC.got + 1e-9, `sell after a price rise: current credits it (${sUp.got.toFixed(5)} SOL), conservative does not (${sUpC.got.toFixed(5)})`);
ok(Math.abs(sUpC.got - (wantSell - txFees(sUpC.a, 'curve').total + (sUpC.p.rent || 0))) < 1e-9, 'conservative sell proceeds = decision-snapshot quote - fees + rent refund');
const sDn = sell('current', 0, 40, 44, 43), sDnC = sell('conservative', 0, 40, 44, 43);
ok(Math.abs(sDn.got - sDnC.got) < 1e-12, 'sell after a price fall (inside tolerance): identical in both models');
ok(sUpC.drift > -0.003 * sUpC.got && sDnC.drift > 0 && sUp.drift < -1e-6, `sell drift telemetry in conservative mode is never favourable (rise ${sUpC.drift.toExponential(2)}, fall ${sDnC.drift.toExponential(2)}); current shows ${sUp.drift.toFixed(6)} after the rise`);
// no snapshot (e.g. after a migration the snapshot is dropped): nothing to cap against, falls back to the landing quote
{ CFG.FILL_MODEL = 'current'; const a = fresh(); setV(40); tryBuy(a, { side: 'BUY', mint: 'F1', reason: 't', snap: snapOf(tok), tries: 0 }); setV(44); const c0 = a.cash; trySell(a, { side: 'SELL', mint: 'F1', reason: 'x', snap: null, tries: 0 }); const g1 = a.cash - c0;
  CFG.FILL_MODEL = 'conservative'; const b = fresh(); setV(40); tryBuy(b, { side: 'BUY', mint: 'F1', reason: 't', snap: snapOf(tok), tries: 0 }); setV(44); const c1 = b.cash; trySell(b, { side: 'SELL', mint: 'F1', reason: 'x', snap: null, tries: 0 }); ok(Math.abs(b.cash - c1 - g1) < 1e-12, 'order without a snapshot fills at the landing quote in both models'); }
Math.random = realRandom; CFG.FILL_MODEL = 'conservative'; CFG.FILL_SLIP = 0;
