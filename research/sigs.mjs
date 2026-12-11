// All signatures for an address (paged), oldest first, written as JSON.
import fs from 'node:fs';
import { rpc } from './rpc.mjs';
const [addr, out, max = '5000'] = process.argv.slice(2);
let before, all = [];
while (all.length < Number(max)) {
  const r = await rpc('getSignaturesForAddress', [addr, { limit: 1000, ...(before ? { before } : {}) }]);
  all.push(...r); if (r.length < 1000) break; before = r[r.length - 1].signature;
}
all.reverse();
fs.writeFileSync(out, JSON.stringify(all.map(s => ({ sig: s.signature, slot: s.slot, err: !!s.err, t: s.blockTime }))));
console.log(addr, all.length, 'sigs', all.filter(s => s.err).length, 'failed', 'first', new Date(all[0].blockTime * 1000).toISOString(), 'last', new Date(all.at(-1).blockTime * 1000).toISOString());
