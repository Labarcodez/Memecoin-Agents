// Decoders for pump BondingCurve, PumpSwap Pool, pump TradeEvent and PumpSwap Buy/SellEvent (layouts: idl/pump.json, idl/pump_amm.json).
import { reader, b58, fromB64 } from './rpc.mjs';
export function decodeCurve(b) {
  const r = reader(b, 8);
  const c = { vTok: r.u64(), vQuote: r.u64(), rTok: r.u64(), rQuote: r.u64(), supply: r.u64(), complete: r.bool(), creator: r.pk() };
  try { c.mayhem = r.bool(); c.cashback = r.bool(); c.quoteMint = r.pk(); c.creatorFeeBps = r.u64(); c.canEdit = r.bool(); c.holderReward = r.bool();
    c.creatorFee = r.u64(); c.protocolFees = r.u64(); c.depth = r.u8(); c.initVQuote = r.u64(); c.postCompleteBaseOut = r.u64(); c.postCompleteQuoteIn = r.u64(); c.createdAtSlot = r.u64(); c.taxExempt = r.pk(); } catch {}
  c.len = b.length; return c;
}
export function decodePool(b) {
  const r = reader(b, 8);
  const p = { bump: r.u8(), index: r.u16(), creator: r.pk(), baseMint: r.pk(), quoteMint: r.pk(), lpMint: r.pk(), baseVault: r.pk(), quoteVault: r.pk(), lpSupply: r.u64(), coinCreator: r.pk() };
  try { p.mayhem = r.bool(); p.cashback = r.bool(); p.vQuote = r.i128(); p.creatorFeeBps = r.u64(); p.canEdit = r.bool(); p.holderReward = r.bool(); p.protocolFees = r.u64(); p.creatorFees = r.u64(); } catch {}
  p.len = b.length; return p;
}
const disc = n => Buffer.from(n).toString('base64').slice(0, 8);
export const DISC = { TRADE: 'vdt/007m', AMM_BUY: disc([103, 244, 82, 31, 44, 245, 119, 119]), AMM_SELL: disc([62, 47, 55, 10, 165, 3, 220, 42]) };
export function decodeTrade(b) {
  const r = reader(b, 8);
  const e = { mint: r.pk(), sol: r.u64(), tok: r.u64(), isBuy: r.bool(), user: r.pk(), ts: r.i64(), vSol: r.u64(), vTok: r.u64(), rSol: r.u64(), rTok: r.u64(),
    feeRecipient: r.pk(), feeBps: r.u64(), fee: r.u64(), creator: r.pk(), creatorFeeBps: r.u64(), creatorFee: r.u64(), trackVolume: r.bool(),
    totalUnclaimed: r.u64(), totalClaimed: r.u64(), curSolVol: r.u64(), lastUpd: r.i64(), ixName: r.str() };
  try { e.mayhem = r.bool(); e.cashbackBps = r.u64(); e.cashback = r.u64(); e.buybackBps = r.u64(); e.buyback = r.u64();
    e.shareholders = r.vec(rr => ({ addr: rr.pk(), bps: rr.u16() }));
    e.quoteMint = r.pk(); e.quoteAmount = r.u64(); e.vQuote = r.u64(); e.rQuote = r.u64(); e.holderBps = r.u64(); e.holder = r.u64(); e.creatorFeeUnclaimed = r.u64(); e.quoteTransferFee = r.u64(); e.block0Fee = r.u64(); } catch (x) { e.partial = String(x.message); }
  return e;
}
export function decodeAmm(b, isBuy) {
  const r = reader(b, 8);
  const e = { isBuy, ts: r.i64() };
  if (isBuy) Object.assign(e, { base: r.u64(), maxQuoteIn: r.u64() }); else Object.assign(e, { base: r.u64(), minQuoteOut: r.u64() });
  Object.assign(e, { userBase: r.u64(), userQuote: r.u64(), poolBase: r.u64(), poolQuote: r.u64() });
  if (isBuy) Object.assign(e, { quoteIn: r.u64(), lpBps: r.u64(), lpFee: r.u64(), protoBps: r.u64(), protoFee: r.u64(), quoteInWithLp: r.u64(), userQuoteIn: r.u64() });
  else Object.assign(e, { quoteOut: r.u64(), lpBps: r.u64(), lpFee: r.u64(), protoBps: r.u64(), protoFee: r.u64(), quoteOutNoLp: r.u64(), userQuoteOut: r.u64() });
  Object.assign(e, { pool: r.pk(), user: r.pk() }); r.pk(); r.pk(); r.pk(); r.pk();
  Object.assign(e, { coinCreator: r.pk(), creatorBps: r.u64(), creatorFee: r.u64() });
  if (isBuy) { e.trackVolume = r.bool(); r.u64(); r.u64(); r.u64(); r.i64(); e.minBaseOut = r.u64(); e.ixName = r.str(); }
  try { e.cashbackBps = r.u64(); e.cashback = r.u64(); e.buybackBps = r.u64(); e.buyback = r.u64(); e.vQuote = r.i128(); e.canBoost = r.bool(); e.baseSupply = r.u64(); e.holderBps = r.u64(); e.holder = r.u64(); e.creatorFeeUnclaimed = r.u64(); } catch (x) { e.partial = String(x.message); }
  return e;
}
export function eventsFromLogs(logs) {
  const out = [];
  for (const l of logs || []) {
    if (!l.startsWith('Program data: ')) continue;
    const d = l.slice(14), p = d.slice(0, 8);
    try {
      if (p === DISC.TRADE) out.push({ kind: 'trade', ...decodeTrade(fromB64(d)) });
      else if (p === DISC.AMM_BUY) out.push({ kind: 'ammBuy', ...decodeAmm(fromB64(d), true) });
      else if (p === DISC.AMM_SELL) out.push({ kind: 'ammSell', ...decodeAmm(fromB64(d), false) });
    } catch (e) { out.push({ kind: 'bad', p, err: e.message }); }
  }
  return out;
}
