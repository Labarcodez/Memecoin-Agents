// Build tests/fixtures-mayhem.json from raw tx dumps: pre-trade state + the actual amounts of each trade.
// Curve: pre-state of trade N = state reported by trade N-1 (human trades keep k exactly; the mayhem agent's
// UpdateMayhemVirtualParams resets virtual reserves AFTER its trade, and the event already shows the reset state).
// Pool: BuyEvent/SellEvent carry pre-trade reserves directly (verified: poolB(N+1) = poolB(N) -/+ base).
import fs from 'node:fs';
import { eventsFromLogs } from './decode.mjs';
const S = v => String(v);
const out = { curve: [], pool: [], meta: { built: new Date().toISOString(), note: 'raw integers as strings: lamports for SOL, 1e-6 units for tokens. pre = state before the trade.' } };
function curveSet(file, label, mayhem) {
  if (!fs.existsSync(file)) return;
  const txs = JSON.parse(fs.readFileSync(file, 'utf8')).sort((a, b) => a.slot - b.slot);
  let prev = null, n = 0;
  for (const tx of txs) for (const e of eventsFromLogs(tx.logs)) {
    if (e.kind !== 'trade') continue;
    if (prev && n < 400) {
      const agent = e.fee === 0n && e.creatorFee === 0n && /^(buy|sell)$/.test(e.ixName) && mayhem;
      // continuity: a trade with no virtual reset must move vSol by exactly +-sol. If not, same-slot ordering put the wrong
      // trade before it and the pre-state is unknown, so the trade is left out (counted in meta.droppedOrdering).
      if (!agent && e.vSol !== prev.vSol + (e.isBuy ? e.sol : -e.sol)) { out.meta.droppedOrdering = (out.meta.droppedOrdering || 0) + 1; prev = e; n++; continue; }
      out.curve.push({ label, sig: tx.sig, slot: tx.slot, mayhem, ix: e.ixName, side: e.isBuy ? 'buy' : 'sell', mayhemAgentTrade: agent,
        pre: { vSol: S(prev.vSol), vTok: S(prev.vTok), rSol: S(prev.rSol), rTok: S(prev.rTok) },
        sol: S(e.sol), tok: S(e.tok), fee: S(e.fee), creatorFee: S(e.creatorFee), feeBps: S(e.feeBps), creatorFeeBps: S(e.creatorFeeBps),
        post: { vSol: S(e.vSol), vTok: S(e.vTok), rSol: S(e.rSol), rTok: S(e.rTok) } });
    }
    prev = e; n++;
  }
}
function poolSet(file, label, mayhem, poolMint) {
  if (!fs.existsSync(file)) return;
  for (const tx of JSON.parse(fs.readFileSync(file, 'utf8'))) for (const e of eventsFromLogs(tx.logs)) {
    if (e.kind !== 'ammBuy' && e.kind !== 'ammSell') continue;
    out.pool.push({ label, sig: tx.sig, slot: tx.slot, mayhem, ix: e.ixName || '', side: e.isBuy ? 'buy' : 'sell', pre: { base: S(e.poolBase), quote: S(e.poolQuote), vQuote: S(e.vQuote ?? 0n) },
      base: S(e.base), quoteAmount: S(e.isBuy ? e.quoteIn : e.quoteOut), lpBps: S(e.lpBps), protoBps: S(e.protoBps), creatorBps: S(e.creatorBps),
      lpFee: S(e.lpFee), protoFee: S(e.protoFee), creatorFee: S(e.creatorFee), userAmount: S(e.isBuy ? e.userQuoteIn : e.userQuoteOut), canBoost: !!e.canBoost });
  }
}
curveSet('/tmp/mayhem/raw/grm-tx.json', 'GRM mayhem curve', true);
curveSet('/tmp/mayhem/raw/gta-tx.json', 'GTA normal curve (control)', false);
poolSet('/tmp/mayhem/raw/pool-m1.json', 'EKrRnj mayhem pool', true);
poolSet('/tmp/mayhem/raw/pool-m2.json', '5SrvxS mayhem pool', true);
poolSet('/tmp/mayhem/raw/pool-normal1.json', '3b39ra normal pool (control)', false);
fs.writeFileSync('/home/claude/work/mayhem/tests/fixtures-mayhem.json', JSON.stringify(out, null, 0));
console.log('curve', out.curve.length, 'pool', out.pool.length);
