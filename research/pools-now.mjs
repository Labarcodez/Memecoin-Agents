import fs from 'node:fs';
import { rpc, fromB64, u64 } from './rpc.mjs';
import { decodePool } from './decode.mjs';
const migs = JSON.parse(fs.readFileSync('/tmp/mayhem/raw/migrations.json', 'utf8')).filter(m => m.quote === 'So11111111111111111111111111111111111111112');
const pick = [...migs.filter(m => m.mayhem).slice(0, 7), ...migs.filter(m => !m.mayhem).slice(0, 3)];
const pa = (await rpc('getMultipleAccounts', [pick.map(m => m.pool), { encoding: 'base64' }])).value;
const pools = pa.map(a => decodePool(fromB64(a.data[0])));
const vk = pools.flatMap(p => [p.baseVault, p.quoteVault]);
const va = (await rpc('getMultipleAccounts', [vk.slice(0, 10), { encoding: 'base64' }])).value.concat((await rpc('getMultipleAccounts', [vk.slice(10), { encoding: 'base64' }])).value);
pick.forEach((m, i) => {
  const p = pools[i], base = Number(u64(fromB64(va[2 * i].data[0]), 64)) / 1e6, quote = Number(u64(fromB64(va[2 * i + 1].data[0]), 64)) / 1e9;
  const vq = Number(p.vQuote) / 1e9, eff = quote + vq;
  console.log(m.mayhem ? 'M' : 'N', m.mint.slice(0, 6), 'pool', m.pool.slice(0, 6), 'len', p.len, 'mayhem', p.mayhem, 'cb', p.cashback, 'vault base', base.toFixed(0), 'vault quote', quote, 'vQuote', vq, 'eff', eff.toFixed(4), 'protoFees', Number(p.protocolFees || 0n) / 1e9, 'creatorFees', Number(p.creatorFees || 0n) / 1e9, 'price', (eff / base * 1e9).toExponential(3), 'migr quote', m.poolQuote, 'age min', ((Date.now() / 1000 - m.t) / 60).toFixed(0));
});
