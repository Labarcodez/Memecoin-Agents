// Recent pump -> PumpSwap migrations: decode PumpSwap CreatePoolEvent from migrate txs of the withdraw authority.
import fs from 'node:fs';
import { rpc, fromB64, b58, u64 } from './rpc.mjs';
const MIGRATOR = '39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg';
const [n = '60', out = '/tmp/mayhem/raw/migrations.json'] = process.argv.slice(2);
const sigs = (await rpc('getSignaturesForAddress', [MIGRATOR, { limit: Number(n) }])).filter(s => !s.err);
const res = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : [];
for (const s of sigs) {
  if (res.some(r => r.sig === s.signature)) continue;
  const tx = await rpc('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
  const logs = tx?.meta?.logMessages || [];
  for (const l of logs) {
    if (!l.startsWith('Program data: sTEM0qB2')) continue;
    const b = fromB64(l.slice(14));
    const e = { sig: s.signature, slot: tx.slot, t: tx.blockTime, mint: b58(b.subarray(50, 82)), quote: b58(b.subarray(82, 114)), baseIn: Number(u64(b, 116)) / 1e6, quoteIn: Number(u64(b, 124)) / 1e9,
      poolBase: Number(u64(b, 132)) / 1e6, poolQuote: Number(u64(b, 140)) / 1e9, pool: b58(b.subarray(173, 205)), mayhem: b.length > 333 && b[333] === 1, len: b.length };
    res.push(e); console.log(JSON.stringify(e));
  }
}
fs.writeFileSync(out, JSON.stringify(res));
