// PumpSwap pool trade history: decode Buy/SellEvent, print pool reserves (pre-trade per IDL naming) and virtual quote.
import fs from 'node:fs';
import { rpc } from './rpc.mjs';
import { eventsFromLogs } from './decode.mjs';
const [pool, n = '25', out] = process.argv.slice(2);
const sigs = (await rpc('getSignaturesForAddress', [pool, { limit: Number(n) }])).filter(s => !s.err).reverse();
const txs = out && fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : [];
for (const s of sigs) {
  let rec = txs.find(t => t.sig === s.signature);
  if (!rec) {
    const tx = await rpc('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
    if (!tx) continue;
    const keys = [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable || []), ...(tx.meta.loadedAddresses?.readonly || [])];
    rec = { sig: s.signature, slot: tx.slot, blockTime: tx.blockTime, keys, pre: tx.meta.preBalances, post: tx.meta.postBalances, preTok: tx.meta.preTokenBalances, postTok: tx.meta.postTokenBalances, logs: tx.meta.logMessages };
    txs.push(rec);
  }
  const evs = eventsFromLogs(rec.logs).filter(e => e.kind === 'ammBuy' || e.kind === 'ammSell');
  const ixn = (rec.logs || []).filter(l => /Instruction:/.test(l)).map(l => l.replace('Program log: Instruction: ', '')).join(',').slice(0, 70);
  if (!evs.length) console.log(s.signature.slice(0, 8), rec.slot, 'no swap event:', ixn);
  for (const e of evs) {
    const q = e.isBuy ? e.quoteIn : e.quoteOut;
    console.log(s.signature.slice(0, 8), rec.slot, e.isBuy ? 'BUY ' : 'SELL', e.ixName || '', 'base', Number(e.base) / 1e6, 'quote', Number(q) / 1e9, 'poolB', Number(e.poolBase) / 1e6, 'poolQ', Number(e.poolQuote) / 1e9, 'vQ', Number(e.vQuote ?? 0n) / 1e9, 'lp', String(e.lpBps), 'proto', String(e.protoBps), 'cr', String(e.creatorBps), 'cb', String(e.cashbackBps ?? ''), 'bb', String(e.buybackBps ?? ''), 'boost', e.canBoost, 'supply', Number(e.baseSupply ?? 0n) / 1e6, 'user', e.user.slice(0, 6), '|', ixn);
  }
}
if (out) fs.writeFileSync(out, JSON.stringify(txs));
