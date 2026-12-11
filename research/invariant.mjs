// For each TradeEvent in a tx dump: implied human-held tokens H = rSol*vTok/(vSol-rSol) and T = vTok + H.
// Human trades should keep k = vSol*vTok (constant product) and T; agent trades change T by the agent's tokens.
import fs from 'node:fs';
import { eventsFromLogs } from './decode.mjs';
const txs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).sort((a, b) => a.slot - b.slot);
const AGENT = process.argv[3] || 'BwWK17';
let prev = null, held = 0n; const humans = new Map();
for (const tx of txs) for (const e of eventsFromLogs(tx.logs)) {
  if (e.kind !== 'trade') continue;
  const vS = Number(e.vSol), vT = Number(e.vTok), rS = Number(e.rSol);
  const H = rS * vT / (vS - rS), T = vT + H;
  const agent = e.user.startsWith(AGENT);
  if (!agent) humans.set(e.user, (humans.get(e.user) || 0n) + (e.isBuy ? e.tok : -e.tok));
  const Hreal = [...humans.values()].reduce((s, x) => s + x, 0n);
  let kChk = '';
  if (prev) { const k0 = Number(prev.vSol) * Number(prev.vTok), k1 = vS * vT; kChk = 'kΔ ' + ((k1 / k0 - 1) * 1e6).toFixed(2) + 'ppm'; }
  console.log(tx.sig.slice(0, 6), (agent ? 'AGENT' : 'human'), e.isBuy ? 'B' : 'S', 'tok', (Number(e.tok) / 1e6).toFixed(0).padStart(9), 'H(implied)', (H / 1e6).toFixed(3).padStart(12), 'H(humans)', (Number(Hreal) / 1e6).toFixed(3).padStart(12), 'T', (T / 1e6).toFixed(3), kChk);
  prev = e;
}
