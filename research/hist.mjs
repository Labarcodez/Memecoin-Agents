// Fetch recent transactions touching an account and print decoded pump / PumpSwap events.
import fs from 'node:fs';
import { rpc } from './rpc.mjs';
import { eventsFromLogs } from './decode.mjs';
const [addr, limit = '15', out] = process.argv.slice(2);
const sigs = await rpc('getSignaturesForAddress', [addr, { limit: Number(limit) }]);
const txs = [];
for (const s of sigs.reverse()) {
  if (s.err) continue;
  const tx = await rpc('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
  if (!tx) continue;
  const keys = [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable || []), ...(tx.meta.loadedAddresses?.readonly || [])];
  const evs = eventsFromLogs(tx.meta.logMessages);
  txs.push({ sig: s.signature, slot: tx.slot, blockTime: tx.blockTime, keys, pre: tx.meta.preBalances, post: tx.meta.postBalances, preTok: tx.meta.preTokenBalances, postTok: tx.meta.postTokenBalances, logs: tx.meta.logMessages, evs: evs.map(e => JSON.parse(JSON.stringify(e, (k, v) => typeof v === 'bigint' ? v.toString() : v))) });
  for (const e of evs) {
    if (e.kind === 'trade') console.log(s.signature.slice(0, 8), tx.slot, e.ixName, e.isBuy ? 'BUY ' : 'SELL', 'sol', Number(e.sol) / 1e9, 'tok', Number(e.tok) / 1e6, 'vSol', Number(e.vSol) / 1e9, 'vTok', Number(e.vTok) / 1e6, 'rSol', Number(e.rSol) / 1e9, 'rTok', Number(e.rTok) / 1e6, 'fee', Number(e.fee) / 1e9, e.feeBps, 'cfee', Number(e.creatorFee) / 1e9, e.creatorFeeBps, 'mayhem', e.mayhem, 'vQ', Number(e.vQuote || 0n) / 1e9, 'rQ', Number(e.rQuote || 0n) / 1e9, 'qAmt', Number(e.quoteAmount || 0n) / 1e9, 'bb', Number(e.buyback || 0n) / 1e9, e.buybackBps, 'user', e.user.slice(0, 6), e.partial || '');
    else if (e.kind !== 'trade') console.log(s.signature.slice(0, 8), tx.slot, e.kind, JSON.stringify(e, (k, v) => typeof v === 'bigint' ? v.toString() : v).slice(0, 400));
  }
  if (!evs.length) console.log(s.signature.slice(0, 8), tx.slot, 'no events', (tx.meta.logMessages || []).filter(l => /Instruction:/.test(l)).join(' | ').slice(0, 300));
}
if (out) fs.writeFileSync(out, JSON.stringify(txs, null, 0));
