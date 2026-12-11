// What do failed txs on a mayhem curve say? (sell limits). Prints the error and instruction for a few failed sigs.
import fs from 'node:fs';
import { rpc } from './rpc.mjs';
const sigs = JSON.parse(fs.readFileSync('/tmp/mayhem/raw/grm-sigs.json', 'utf8')).filter(s => s.err).slice(0, 40);
const seen = {};
for (const s of sigs) {
  const tx = await rpc('getTransaction', [s.sig, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
  if (!tx) continue;
  const errLog = (tx.meta.logMessages || []).filter(l => /Error|failed|insufficient|custom program error/i.test(l)).slice(-2).join(' || ');
  const ix = (tx.meta.logMessages || []).filter(l => /Instruction:/.test(l)).map(l => l.replace('Program log: Instruction: ', '')).slice(0, 3).join(',');
  const key = JSON.stringify(tx.meta.err) + ix;
  if (seen[key]) { seen[key]++; continue; } seen[key] = 1;
  console.log(s.sig.slice(0, 8), JSON.stringify(tx.meta.err), '|', ix, '|', errLog.slice(0, 300));
}
console.log(seen);
