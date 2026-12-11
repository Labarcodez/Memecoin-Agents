// t6: mayhem-mode pricing against real on-chain trades (tests/fixtures-mayhem.json, built by research/build-fixtures.mjs)
// plus refreshMarket on synthetic account data. Run through make-harness.mjs like t1-t5.
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const FX = JSON.parse(fs.readFileSync(process.env.FIXTURES || path.join(path.dirname(process.env.ENGINE || '.'), 'tests', 'fixtures-mayhem.json'), 'utf8'));
const I = x => Number(BigInt(x));
const feeBefore = { curve: CFG.CURVE_FEE, amm: CFG.AMM_FEE };
// ---- curve: fee-paying (human) trades with the engine's float math, agent trades (no fee) with CURVE_FEE = 0
let n = { buy: 0, sell: 0, agentBuy: 0, agentSell: 0 }, worst = { buy: 0, sell: 0, agentBuy: 0, agentSell: 0 }, consBuy = true, mayhemSeen = 0, normalSeen = 0;
for (const c of FX.curve) {
  const t = { venue: 'curve', vSol: I(c.pre.vSol) / 1e9, vTok: I(c.pre.vTok) / 1e6, rSol: I(c.pre.rSol) / 1e9, rTok: I(c.pre.rTok) / 1e6, mcap: 0 };
  c.mayhem ? mayhemSeen++ : normalSeen++;
  const sol = I(c.sol), tok = I(c.tok) / 1e6;
  if (c.mayhemAgentTrade) {
    CFG.CURVE_FEE = 0;
    if (c.side === 'buy') { const q = quoteBuy(t, sol / 1e9), e = Math.abs(q / tok - 1); n.agentBuy++; worst.agentBuy = Math.max(worst.agentBuy, e); }
    else { const q = quoteSell(t, tok, 0), e = Math.abs(q - sol / 1e9); n.agentSell++; worst.agentSell = Math.max(worst.agentSell, e); }
    CFG.CURVE_FEE = feeBefore.curve;
  } else if (c.side === 'buy' && c.ix === 'buy_exact_quote_in') {
    const spend = (sol + I(c.fee) + I(c.creatorFee)) / 1e9, q = quoteBuy(t, spend), e = Math.abs(q / tok - 1);
    n.buy++; worst.buy = Math.max(worst.buy, e); if (q > tok * (1 + 1e-9)) consBuy = false;
  } else if (c.side === 'sell') {
    const q = quoteSell(t, tok, 0), user = (sol - I(c.fee) - I(c.creatorFee)) / 1e9; n.sell++; worst.sell = Math.max(worst.sell, Math.abs(q - user));
  }
}
ok(mayhemSeen > 50 && normalSeen > 0, `fixtures: ${mayhemSeen} mayhem-curve and ${normalSeen} normal-curve trades`);
ok(n.agentBuy > 5 && worst.agentBuy < 2e-6, `curve buys without fees (mayhem agent), ${n.agentBuy} trades: worst token error ${worst.agentBuy.toExponential(1)}`);
ok(n.agentSell > 5 && worst.agentSell < 3e-9, `curve sells without fees (mayhem agent), ${n.agentSell} trades: worst SOL error ${(worst.agentSell * 1e9).toFixed(1)} lamports`);
ok(n.sell > 5 && worst.sell < 5e-9, `curve sells with 1.25% fee, ${n.sell} trades: worst SOL error ${(worst.sell * 1e9).toFixed(1)} lamports`);
ok(n.buy > 5 && worst.buy < 3e-4 && consBuy, `curve buys with fee, ${n.buy} trades: worst token error ${worst.buy.toExponential(1)} (engine takes 1.25% off the gross, the chain adds it on top: 0.015% conservative)`);
// the sell limit: a sell never pays more than the REAL SOL in the curve (plus our own paper SOL)
const mc = FX.curve.find(c => c.mayhem && c.side === 'buy'), cap = { venue: 'curve', vSol: I(mc.pre.vSol) / 1e9, vTok: I(mc.pre.vTok) / 1e6, rSol: I(mc.pre.rSol) / 1e9, rTok: I(mc.pre.rTok) / 1e6, mcap: 0 };
const big = quoteSell(cap, cap.vTok * 0.3, 0), bigNet = quoteSell(cap, cap.vTok * 0.3, 1);
ok(big <= cap.rSol * (1 - CFG.CURVE_FEE) + 1e-12 && big > 0, `mayhem curve: selling 30% of virtual supply pays ${big.toFixed(4)} SOL, capped at the real SOL (${cap.rSol.toFixed(4)}) not the virtual ${cap.vSol.toFixed(1)}`);
ok(bigNet <= (cap.rSol + 1) * (1 - CFG.CURVE_FEE) + 1e-12, 'a paper buy of 1 SOL raises that cap by its own SOL only');
const drained = FX.curve.find(c => c.side === 'sell' && I(c.post.rSol) <= 2 && I(c.sol) > 1e8);
ok(!!drained && Math.abs(I(drained.sol) - I(drained.pre.rSol)) <= 1, drained ? `real trade drained the curve: sold for ${I(drained.sol)} lamports out of ${I(drained.pre.rSol)} real, ${drained.post.rSol} left` : 'no draining sell in fixtures');
// ---- PumpSwap pools: effective quote = vault + signed virtual_quote_reserves
let pn = { buy: 0, sell: 0 }, pw = { buy: 0, sell: 0 }, oldW = 0, pMay = 0, pNorm = 0, neg = 0, pos = 0, conservative = true;
for (const p of FX.pool) {
  const vq = I(p.pre.vQuote), vault = I(p.pre.quote);
  p.mayhem ? pMay++ : pNorm++; vq < 0 ? neg++ : vq > 0 ? pos++ : 0;
  const bps = I(p.lpBps) + I(p.protoBps) + I(p.creatorBps); CFG.AMM_FEE = bps / 1e4;
  const t = { venue: 'amm', baseR: I(p.pre.base) / 1e6, quoteR: (vault + vq) / 1e9, quoteV: vault / 1e9, mcap: 0 };
  const old = { ...t, quoteR: vault / 1e9 };
  if (p.side === 'sell') {
    const q = quoteSell(t, I(p.base) / 1e6, 0), user = I(p.userAmount) / 1e9; pn.sell++; pw.sell = Math.max(pw.sell, Math.abs(q - user));
    oldW = Math.max(oldW, Math.abs(quoteSell(old, I(p.base) / 1e6, 0) / user - 1));
  } else if (/exact_quote_in/.test(p.ix)) {
    const q = quoteBuy(t, I(p.quoteAmount) / 1e9), tok = I(p.base) / 1e6, e = Math.abs(q / tok - 1); pn.buy++; pw.buy = Math.max(pw.buy, e); if (q > tok * (1 + 1e-6)) conservative = false;
  }
}
CFG.AMM_FEE = feeBefore.amm;
ok(pMay > 10 && pNorm > 5 && neg > 3 && pos > 3, `pool fixtures: ${pMay} mayhem + ${pNorm} normal trades; ${neg} with negative and ${pos} with positive virtual quote`);
ok(pn.sell > 10 && pw.sell < 5e-9, `pool sells on vault + virtual quote, ${pn.sell} trades: worst SOL error ${(pw.sell * 1e9).toFixed(1)} lamports`);
ok(pn.buy > 5 && pw.buy < 3e-4 && conservative, `pool buys (exact quote in), ${pn.buy} trades: worst token error ${pw.buy.toExponential(1)}`);
ok(oldW > 0.005, `the old vault-only price was off by up to ${(oldW * 100).toFixed(1)}% on these sells`);
// pool sell cap: payout limited by the real vault, not the effective reserves
const bp = { venue: 'amm', baseR: 1e8, quoteR: 90, quoteV: 72, mcap: 0 }; CFG.AMM_FEE = 0.012;
ok(quoteSell(bp, 9e9, 0) <= 72 * (1 - 0.012) + 1e-9, `pool sell capped at the real vault (72 SOL) although effective reserves are 90 SOL: ${quoteSell(bp, 9e9, 0).toFixed(2)}`);
CFG.AMM_FEE = feeBefore.amm;

// ---- refreshMarket on synthetic accounts: flags, effective price, non-SOL quote still skipped
const b64 = u8 => Buffer.from(u8).toString('base64');
const mkCurve = (o = {}) => { const b = new Uint8Array(206), dv = new DataView(b.buffer); dv.setBigUint64(8, BigInt(o.vTok ?? 1_000_000_000_000_000), true); dv.setBigUint64(16, BigInt(o.vSol ?? 60_000_000_000), true); dv.setBigUint64(24, BigInt(o.rTok ?? 700_000_000_000_000), true); dv.setBigUint64(32, BigInt(o.rSol ?? 50_000_000), true); dv.setBigUint64(40, 1_000_000_000_000_000n, true); b[81] = o.mayhem ? 1 : 0; if (o.quote) b.set(o.quote, 83); return { owner: PUMP_PROGRAM, data: [b64(b)] }; };
const mkPool = vq => { const b = new Uint8Array(301), dv = new DataView(b.buffer); b[243] = 1; dv.setBigUint64(245, BigInt.asUintN(64, BigInt(vq)), true); dv.setBigInt64(253, vq < 0 ? -1n : 0n, true); return { owner: PUMPSWAP_PROGRAM, data: [b64(b)] }; };
const mkTokAcct = amt => { const b = new Uint8Array(165); new DataView(b.buffer).setBigUint64(64, BigInt(amt), true); return { owner: 'x', data: [b64(b)] }; };
const live = { venue: 'curve', addr: 'CURVE_M', vaults: null, createdAt: Date.now() - 60e3, firstSeen: Date.now() - 60e3, supply: 1e9, price: 0, mcap: 0, progress: 0, q: 0, hist: [], ath: 0, lastChange: Date.now(), updatedAt: 0, complete: false, migrating: false, dead: false };
tokens.clear();
tokens.set('MM', { ...live, mint: 'MM', sym: 'MAYHEM', addr: 'CURVE_M' });
tokens.set('NN', { ...live, mint: 'NN', sym: 'NORMAL', addr: 'CURVE_N' });
tokens.set('QQ', { ...live, mint: 'QQ', sym: 'USDCQ', addr: 'CURVE_Q' });
tokens.set('PP', { ...live, mint: 'PP', sym: 'POOL', venue: 'amm', addr: 'POOL_M', vaults: { base: 'VB', quote: 'VQ' }, complete: true, progress: 1 });
const accts = new Map([['CURVE_M', mkCurve({ mayhem: true })], ['CURVE_N', mkCurve()], ['CURVE_Q', mkCurve({ quote: Uint8Array.from({ length: 32 }, (_, i) => i + 1) })],
  ['POOL_M', mkPool(-30_000_000)], ['VB', mkTokAcct(200_000_000_000_000)], ['VQ', mkTokAcct(500_000_000)]]);
getAccounts = async keys => new Map(keys.filter(k => accts.has(k)).map(k => [k, accts.get(k)]));
await refreshMarket();
const M = tokens.get('MM'), N = tokens.get('NN'), Q = tokens.get('QQ'), P = tokens.get('PP');
ok(M && !M.dead && M.mayhem === true && priced(M) && Math.abs(M.price - 60 / 1e9) < 1e-15, `mayhem curve tracked and priced: mayhem=${M.mayhem}, mcap ${M.mcap.toFixed(1)} SOL`);
ok(N && !N.dead && !N.mayhem && priced(N), 'normal curve unchanged');
ok(Q.dead && skipMints.get('QQ') === 'quote', 'non-SOL quote curve still skipped');
ok(P && !P.dead && P.mayhem === true && Math.abs(P.quoteV - 0.5) < 1e-12 && Math.abs(P.quoteR - 0.47) < 1e-12 && Math.abs(P.price - 0.47 / 2e8) < 1e-18, `mayhem pool priced on vault 0.5 + virtual -0.03 = ${P.quoteR} SOL`);
// a position on a mayhem curve is worth at most the real SOL it could be sold into, even if the virtual price runs away
const ag = agents[0]; ag.positions.clear();
const heldPos = { mint: 'MM', sym: 'MAYHEM', tokens: 5e6, solIn: 0.3, netIn: 0.29, txIn: 0, rent: 0, openedAt: Date.now(), peakRet: 0, minRet: 0, ret: 0 };
Object.assign(M, { vSol: M.vSol * 4, rSol: 0.05 }); M.price = M.vSol / M.vTok;
const v = posValue(heldPos, null);
ok(v <= (0.05 + 0.29) * (1 - CFG.CURVE_FEE) + 1e-9, `4x virtual price jump: position marked at ${v.toFixed(4)} SOL, capped by real SOL (0.05 + our 0.29), not the ${(heldPos.tokens * M.price).toFixed(2)} SOL the price implies`);
ok(snapshot().market.mayhemTracked >= 2, 'snapshot reports mayhem counts: ' + snapshot().market.mayhemTracked);
running = false;
