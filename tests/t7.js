// Robustness: time gaps, quota-safe saves, bad accounts, accounting fixes, and the soak tool itself.
import { spawnSync } from 'node:child_process';
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
let clock = Date.now(); const realNow = Date.now; Date.now = () => clock;
const realRefresh = refreshMarket, realGet = getAccounts, rnd = Math.random;
const mk = (mint, over = {}) => ({ mint, sym: mint, venue: 'curve', vSol: 40, vTok: 800e6, rTok: 500e6, rSol: 10, supply: 1e9, progress: 0.3, price: 40 / 800e6, q: 40, updatedAt: clock, createdAt: clock - 60e3, firstSeen: clock - 60e3, lastChange: clock, hist: [[clock - 30e3, 30 / 800e6, 30], [clock, 40 / 800e6, 40]], ath: 40 / 800e6, mcap: 50, addr: 'A' + mint, ...over });
const curveAcc = (vSol = 40, garble) => { const b = Buffer.alloc(115, 0); { const vTok = 3.219e10 / vSol; b.writeBigUInt64LE(BigInt(Math.round(vTok * 1e6)), 8); b.writeBigUInt64LE(BigInt(Math.round(vSol * 1e9)), 16); b.writeBigUInt64LE(BigInt(Math.round((vTok - 279.9e6) * 1e6)), 24); b.writeBigUInt64LE(BigInt(Math.round((vSol - 30) * 1e9)), 32); b.writeBigUInt64LE(1000000000000000n, 40); if (garble) b.writeBigUInt64LE(1n << 62n, 8); } return { owner: PUMP_PROGRAM, data: [b.toString('base64'), 'base64'] }; };

// 1. a time gap is a pause: nothing expires, no evaluation catch-up, stale orders dropped, price history cleared
{
  const a = agents.find(x => x.name === 'NP-01'), t = mk('P1'); tokens.set('P1', t);
  Math.random = () => 0; tryBuy(a, { mint: 'P1', reason: 't', snap: snapOf(t), tries: 0 }); Math.random = rnd;
  const p = a.positions.get('P1'); a.cooldown.set('OLD', clock - 20 * 60e3); a.pending.push({ side: 'SELL', mint: 'P1', reason: 'x', snap: snapOf(t), tries: 0 });
  const o0 = p.openedAt, le0 = lastEvalAt, ev0 = evalCount, cd0 = a.cooldown.get('P1'), born0 = a.bornAt;
  refreshMarket = async () => {}; lastTickAt = clock; clock += 2 * 3600e3;
  await tick();
  ok(stats.pauses === 1 && Math.abs(stats.pausedMs - 2 * 3600e3) < 5000, 'a 2 h gap is detected as one pause: ' + Math.round(stats.pausedMs / 60e3) + ' min');
  ok(Math.abs(p.openedAt - o0 - 2 * 3600e3) < 5000 && a.positions.has('P1'), 'open position keeps its age: no max-hold exit after waking');
  ok(evalCount === ev0 && Math.abs(lastEvalAt - le0 - 2 * 3600e3) < 5000, 'no evaluation catch-up: next evaluation timer moved with the gap');
  ok(Math.abs(a.cooldown.get('P1') - cd0 - 2 * 3600e3) < 5000 && Math.abs(a.bornAt - born0 - 2 * 3600e3) < 5000, 'cooldowns and agent age move with the gap');
  ok(a.pending.length === 0 && t.hist.length === 0 && agents.every(x => x.alive), 'stale orders dropped, price history cleared, nobody killed as idle');
  const s0 = stats.pauses; clock += 5000; await tick(); ok(stats.pauses === s0, 'a normal tick after the pause is not a pause');
}
// 2. one garbled account does not stall the whole market read; implausible reserves are not prices
{
  refreshMarket = realRefresh; tokens.clear();
  const good = mk('G1', { updatedAt: 0, hist: [], price: 0 }), huge = mk('G2', { updatedAt: 0, hist: [], price: 0 }), bad = mk('B1', { venue: 'amm', vaults: { base: 'VB', quote: 'VQ' }, updatedAt: 0, hist: [], price: 0, baseR: 0, quoteR: 0, complete: true });
  for (const t of [good, huge, bad]) tokens.set(t.mint, t);
  getAccounts = async keys => new Map(keys.map(k => [k, k === 'AG1' ? curveAcc(41) : k === 'AG2' ? curveAcc(41, true) : { owner: 'x', data: [Buffer.alloc(10).toString('base64'), 'base64'] }]));
  await refreshMarket();
  ok(good.price > 0 && good.updatedAt === clock, 'good token priced although another token returned a truncated account');
  ok(bad.badN === 1 && !bad.dead && huge.price === 0 && huge.badN === 1, 'bad reads counted per token; absurd reserves (2^62 tokens) rejected as implausible, not priced');
  for (let i = 0; i < 6; i++) await refreshMarket();
  ok(bad.dead && huge.dead && !good.dead, 'a token that keeps returning garbage is dropped');
  getAccounts = realGet; tokens.clear();
}
// 3. first buy leaves room for the account rent: cash never goes negative
{
  const b = agents.find(x => x.name === 'NP-02'), t = mk('R1'); tokens.set('R1', t); delete b.accts; b.positions.clear(); b.cash = 0.1; b.capital = 0.1; b.peakEq = 0.1; b.genes.sizePct = 0.99; b.genes.maxOpen = 3; b.cooldown.clear();
  Math.random = () => 0; tryBuy(b, { mint: 'R1', reason: 't', snap: snapOf(t), tries: 0 }); Math.random = rnd;
  ok(b.positions.has('R1') && b.cash >= -1e-12, 'all-in first buy keeps cash >= 0: ' + b.cash.toExponential(2));
  b.positions.clear(); tokens.clear();
}
// 4. cooldown map is pruned; dead-agent totals use exact P&L
{
  const a = agents.find(x => x.name === 'FS-01'); a.cooldown.set('OLD', clock - 20 * 60e3); a.cooldown.set('NEW', clock - 60e3); prune();
  ok(!a.cooldown.has('OLD') && a.cooldown.has('NEW'), 'expired cooldown entries are removed, live ones kept');
  const c = agents.find(x => x.name === 'FS-02'); c.positions.clear(); c.pending = []; c.cash = 10.123456789; const d0 = deadAgg.pnl, n0 = agents.length; kill(c, 'test');
  ok(Math.abs(deadAgg.pnl - d0 - 0.123456789) < 1e-12 && agents.length === n0 - 1, 'dead-agent P&L total is exact (not rounded to 4 decimals)');
  const c2 = agents.find(x => x.name === 'FS-03'); const f0 = c2.cost.failed; c2.cost.sent = 0; c2.cost.landed = 0; c2.cost.failedN = 0;
  const ta = mk('Q1', { vSol: 40 }); tokens.set('Q1', ta); c2.cooldown.clear(); Math.random = () => 0; c2.cash = 5; c2.positions.clear();
  const u0 = c2.cost.sent; const tz = mk('Q2', { vSol: 40, rTok: 0 }); tokens.set('Q2', tz);
  tryBuy(c2, { mint: 'Q2', reason: 't', snap: snapOf(tz), tries: 0 }); Math.random = rnd;
  ok(c2.cost.sent === c2.cost.landed + c2.cost.failedN, 'an order that quotes no tokens is not counted as sent');
  tokens.clear();
}
// 5. the save fits its budget by dropping display history, never agents or money; a failed write goes one level lighter
{
  const saved = SAVE_MAX; SAVE_MAX = 700e3;
  for (const a of agents) for (let i = 0; i < 150; i++) jot(a, 'note', 'x'.repeat(1000));
  for (let i = 0; i < 3000; i++) trades.push({ t: clock, agent: 'X', squad: 'NEW', side: 'BUY', sym: 'S', mint: 'm' + i, sol: 1, mcap: 1, venue: 'curve', reason: 'r'.repeat(60) });
  const full = JSON.stringify(buildSave(0)).length; save();
  const raw = fs.readFileSync(CFG.STATE_FILE, 'utf8'), d = JSON.parse(raw);
  ok(full > 1.5e6 && raw.length <= SAVE_MAX && stats.saveLevel >= 1, `save shrinks from ${(full / 1e6).toFixed(2)}M to ${(raw.length / 1e3).toFixed(0)}k chars (level ${stats.saveLevel})`);
  ok(d.agents.length === agents.length && d.agents.every((x, i) => x.cash === agents[i].cash && x.capital === agents[i].capital) && d.deadAgg.count === deadAgg.count, 'trimmed save still holds every agent, cash, capital and the dead-agent totals');
  saveLevel = 0; stats.saveLevel = 0; for (let i = 0; i < 8; i++) saveFailed();
  ok(saveLevel === SAVE_LEVELS.length - 1 && stats.saveFails === 8, 'repeated write failures settle at the lightest level without looping');
  saveLevel = 0; SAVE_MAX = saved; trades.length = 0; for (const a of agents) a.journal.length = 1;
}
// 6. save/load across a gap: positions, learning tests, watches and migrating tokens survive; the gap is a pause
{
  const a = agents.find(x => x.name === 'NP-01'), t = mk('P1', { migrating: true, gradAt: clock }); tokens.set('P1', t);
  const pos = { mint: 'P1', sym: 'P1', tokens: 1e6, solIn: 0.5, netIn: 0.49, txIn: 0.0001, rent: CFG.ATA_RENT, failCost: 0, fails: 0, openedAt: clock - 30e3, peakRet: 0, minRet: 0, ret: 0 };
  a.positions.set('P1', pos); a.cash -= 0.5 + 0.0001 + CFG.ATA_RENT; a.learn.test = { t: clock, key: 'k', gene: 'mom', before: { mom: 0.1 }, base: 0, baseXs: [], label: 'test label', lesson: 'l' };
  a.book.push({ id: ++seq.j, t: clock, sym: 'W', mint: 'W1', reason: 'take-profit', ret: 0.2, pnl: 0.1, opened: clock - 9e4, watchUntil: clock + 60e3, exitPx: 1, aMax: 0, aMin: 0, aEntryMax: null, watched: false, tokens: 1, netIn: 1, basis: 1, venue: 'curve' });
  tokens.set('W1', mk('W1')); a.pending.push({ side: 'BUY', mint: 'W1', reason: 'x', snap: null, tries: 0 });
  const cash0 = a.cash, eq0 = agents.reduce((s, x) => s + x.cash, 0), n0 = agents.length, opened0 = pos.openedAt, ev0 = evalCount, p0 = stats.pauses;
  save(); const savedAt = JSON.parse(fs.readFileSync(CFG.STATE_FILE, 'utf8')).savedAt;
  ok(savedAt === clock, 'save is timestamped');
  clock += 3 * 3600e3;
  agents = []; tokens.clear(); migrationQueue.clear(); const loaded = load();
  const b = agents.find(x => x.name === 'NP-01');
  ok(loaded && agents.length === n0 && Math.abs(agents.reduce((s, x) => s + x.cash, 0) - eq0) < 1e-9 && b.cash === cash0, 'every agent and every SOL comes back');
  ok(b.positions.has('P1') && Math.abs(b.positions.get('P1').openedAt - opened0 - 3 * 3600e3) < 5000 && tokens.get('P1')?.migrating && migrationQueue.has('P1'), 'open position keeps its age; the migrating token and its queue entry come back');
  ok(b.learn.test && b.learn.test.label === 'test label', 'learning test in progress survives');
  ok(tokens.has('W1') && stats.pauses === p0 + 1, 'token under post-exit watch is saved; the 3 h closed-page gap counted as a pause');
  ok(!b.book.some(r => r.watchUntil) && Math.abs(lastEvalAt - clock) < CFG.EVAL_MIN * 60e3 && evalCount === ev0, 'watch closed without a false verdict; evaluation timer sane, none run on load');
  // a damaged save: nulls where numbers were
  const d = JSON.parse(fs.readFileSync(CFG.STATE_FILE, 'utf8')); d.agents[1].cash = null; d.agents[1].eq = null; d.agents[2].genes.sl = null; fs.writeFileSync(CFG.STATE_FILE, JSON.stringify(d));
  agents = []; tokens.clear(); load();
  ok(agents.every(x => Number.isFinite(x.cash) && Number.isFinite(x.eq) && Object.values(x.genes).every(Number.isFinite)), 'a save with nulls loads without NaN in cash, equity or genes');
}
Date.now = realNow;
// 7. the soak tool itself: 2 simulated hours with a sleep and frequent save/load round trips, every invariant asserted every few ticks
{
  const dir = process.env.ENGINE ? path.dirname(process.env.ENGINE) : '';
  if (dir && fs.existsSync(path.join(dir, 'soak.mjs'))) {
    const r = spawnSync(process.execPath, [path.join(dir, 'soak.mjs'), '2'], { env: { ...process.env, SOAK_SLEEPS: '0.5:1', SOAK_THROTTLE: '1.2:0.3', SOAK_RT_MIN: '4', ENGINE: process.env.ENGINE, STATE_FILE: undefined, FRESH: undefined }, encoding: 'utf8', timeout: 100000 });
    const out = r.stdout || '';
    ok(r.status === 0 && /ok   soak: all invariants held/.test(out), 'soak tool: 2 h synthetic market, sleep, throttle, faults and round trips; invariants hold' + (r.status ? '\n' + out.split('\n').filter(l => /VIOLATION/.test(l)).join('\n') + (r.stderr || '').slice(0, 400) : ''));
    ok(/"n": [1-9]/.test(out) && /"pauses": 1/.test(out), 'soak exercised round trips and the wake-up pause');
  } else console.log('ok   (soak tool not found next to ENGINE, skipped)');
}
running = false;
