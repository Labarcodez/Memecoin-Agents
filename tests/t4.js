// Null simulation: returns don't depend on any gene. A sound keep/undo rule should keep few changes and genes shouldn't drift.
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
let clock = Date.now(); const realNow = Date.now; Date.now = () => clock;
let seed = 7; const rndN = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const gaussN = () => Math.sqrt(-2 * Math.log(rndN() + 1e-12)) * Math.cos(2 * Math.PI * rndN());
const reasons = ['take-profit', 'stop-loss', 'trailing stop', 'time exit', 'stalled'];
let kept = 0, undone = 0; const drift = {};
for (const ag of agents) { const g0 = { ...ag.genes };
  for (let i = 0; i < 100; i++) {
    clock += 5000; const ret = 0.3 * gaussN(), mfe = Math.max(ret, 0) + 0.1 * rndN(), mae = Math.min(ret, 0) - 0.1 * rndN();
    ag.closed++; ret > 0 ? ag.wins++ : ag.losses++;
    ag.book.push({ id: ++seq.j, t: clock, opened: clock - 2000, sym: 'X', mint: 'X' + i, reason: reasons[Math.floor(rndN() * 5)], ret, pnl: ret, heldS: 60 * rndN(), mfe, mae, quad: '', ef: { chg: 0.6 * rndN(), inflow: 4 * rndN(), win: 30, px: 1 }, watched: true, aMax: 0.3 * rndN(), aMin: -0.3 * rndN(), aEntryMax: 0.2 * gaussN() });
    if (ag.book.length > 60) ag.book.shift();
    learnTick();
  }
  kept += ag.learn.kept; undone += ag.learn.reverted;
  for (const k of Object.keys(g0)) if (typeof g0[k] === 'number' && g0[k]) { drift[k] = drift[k] || []; drift[k].push(ag.genes[k] / g0[k] - 1); }
}
const share = kept / Math.max(1, kept + undone);
console.log(`     changes kept ${kept}, undone ${undone} (${(share * 100).toFixed(0)}% kept)`);
for (const [k, v] of Object.entries(drift)) console.log(`     ${k}: median drift ${(v.sort((a, b) => a - b)[v.length >> 1] * 100).toFixed(0)}%`);
ok(share < 0.3, 'with no real effect, most changes are undone');
running = false; Date.now = realNow;
