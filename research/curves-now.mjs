import fs from 'node:fs';
import { rpc, fromB64 } from './rpc.mjs';
import { decodeCurve } from './decode.mjs';
const toks = fs.readFileSync('/home/claude/work/discovery/scratch/run1/node-feed.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(j => j.type === 'new').map(j => j.tok).filter(t => t.quoteMint === 'So11111111111111111111111111111111111111112');
const pick = [...toks.filter(t => t.mayhem).slice(0, 18), ...toks.filter(t => !t.mayhem).slice(0, 6)];
const res = await rpc('getMultipleAccounts', [pick.slice(0, 10).map(t => t.curve), { encoding: 'base64' }]);
const res2 = await rpc('getMultipleAccounts', [pick.slice(10, 20).map(t => t.curve), { encoding: 'base64' }]);
const res3 = await rpc('getMultipleAccounts', [pick.slice(20).map(t => t.curve), { encoding: 'base64' }]);
const vals = [...res.value, ...res2.value, ...res3.value];
pick.forEach((t, i) => {
  const a = vals[i]; if (!a) return console.log(t.sym, 'missing');
  const c = decodeCurve(fromB64(a.data[0]));
  console.log(t.mayhem ? 'M' : 'N', t.sym.padEnd(10), t.mint.slice(0,8), 'lamports', a.lamports/1e9, 'vTok', Number(c.vTok)/1e6, 'vQ', Number(c.vQuote)/1e9, 'rTok', Number(c.rTok)/1e6, 'rQ', Number(c.rQuote)/1e9, 'sup', Number(c.supply)/1e6, 'cmpl', c.complete, 'mayhem', c.mayhem, 'cb', c.cashback, 'initVQ', Number(c.initVQuote||0n)/1e9, 'pf', Number(c.protocolFees||0n)/1e9, 'cf', Number(c.creatorFee||0n)/1e9, 'len', c.len);
});
