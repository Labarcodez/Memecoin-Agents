// Fetch given signatures (from a sigs file, a slice of the successful ones) and print decoded events.
import fs from 'node:fs';
import { rpc } from './rpc.mjs';
import { eventsFromLogs } from './decode.mjs';
const [sigFile, from = '0', to = '20', out, watch] = process.argv.slice(2);
const sigs = JSON.parse(fs.readFileSync(sigFile, 'utf8')).filter(s => !s.err).slice(Number(from), Number(to));
const txs = fs.existsSync(out || '/nonexistent') ? JSON.parse(fs.readFileSync(out, 'utf8')) : [];
const have = new Set(txs.map(t => t.sig));
const J = o => JSON.parse(JSON.stringify(o, (k, v) => typeof v === 'bigint' ? v.toString() : v));
for (const s of sigs) {
  let rec = txs.find(t => t.sig === s.sig);
  if (!rec) {
    const tx = await rpc('getTransaction', [s.sig, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
    if (!tx) continue;
    const keys = [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable || []), ...(tx.meta.loadedAddresses?.readonly || [])];
    rec = { sig: s.sig, slot: tx.slot, blockTime: tx.blockTime, keys, pre: tx.meta.preBalances, post: tx.meta.postBalances, preTok: tx.meta.preTokenBalances, postTok: tx.meta.postTokenBalances, logs: tx.meta.logMessages, ixs: tx.transaction.message.instructions, inner: tx.meta.innerInstructions };
    txs.push(rec);
  }
  const evs = eventsFromLogs(rec.logs);
  const ixn = (rec.logs || []).filter(l => /Instruction:/.test(l)).map(l => l.replace('Program log: Instruction: ', '')).join(',');
  const wi = watch ? rec.keys.indexOf(watch) : -1;
  const lam = wi >= 0 ? ` acctΔ ${(rec.post[wi] - rec.pre[wi]) / 1e9}` : '';
  if (!evs.length) console.log(s.sig.slice(0, 8), rec.slot, 'no events:', ixn.slice(0, 250), lam);
  for (const e of evs) {
    if (e.kind === 'trade') console.log(s.sig.slice(0, 8), rec.slot, e.ixName, e.isBuy ? 'BUY ' : 'SELL', 'sol', Number(e.sol) / 1e9, 'tok', Number(e.tok) / 1e6, 'vSol', Number(e.vSol) / 1e9, 'vTok', Number(e.vTok) / 1e6, 'rSol', Number(e.rSol) / 1e9, 'rTok', Number(e.rTok) / 1e6, 'fee', Number(e.fee) / 1e9, String(e.feeBps), 'cfee', Number(e.creatorFee) / 1e9, String(e.creatorFeeBps), 'bb', Number(e.buyback || 0n) / 1e9, String(e.buybackBps), 'user', e.user.slice(0, 6), lam, '|', ixn.slice(0, 80));
    else console.log(s.sig.slice(0, 8), rec.slot, e.kind, JSON.stringify(J(e)).slice(0, 300));
  }
}
if (out) fs.writeFileSync(out, JSON.stringify(txs));
