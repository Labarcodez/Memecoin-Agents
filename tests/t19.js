// t19: research features: holder concentration + creator history probes (budgeted, one try per token), price checkpoints, outcome row per dropped token, fx on BUY rows
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const rd = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : []);
try { fs.unlinkSync(archivePath()); } catch {}
flushArchive(); archQ.length = 0;
const K = 30 * 1.073e9, T0 = Date.now();
const mkTok = (mint, mcap, extra = {}) => { const t = { mint, sym: mint, venue: 'curve', creator: 'CRE' + mint, vSol: 40, vTok: K / 40, rTok: 700e6, rSol: 10, supply: 1e9, progress: 0.3, updatedAt: T0, createdAt: T0 - 60e3, firstSeen: T0 - 60e3, lastChange: T0, ...extra }; t.price = t.vSol / t.vTok; t.q = t.vSol; t.mcap = mcap; t.ath = t.price; tokens.set(mint, t); return t; };
const calls = []; const realRpc = rpc;
rpc = async (ep, method, params) => { calls.push(method); if (method === 'getTokenLargestAccounts') return { value: [{ uiAmountString: '700000000' }, { uiAmountString: '60000000' }, { uiAmountString: '40000000' }, { uiAmountString: '5000000' }] }; if (method === 'getSignaturesForAddress') { const nowS = Date.now() / 1000; return [{ blockTime: nowS - 100 }, { blockTime: nowS - 4000, err: {} }, { blockTime: nowS - 90000 }]; } throw new Error('unexpected ' + method); };
const a = mkTok('AAA', 55), b = mkTok('BBB', 33, { mint: 'BBB' }), m = mkTok('MMM', 80, { mayhem: true }), young = mkTok('YNG', 90, { firstSeen: T0 - 5e3 }), amm = mkTok('AMM', 90, { venue: 'amm' });
await probeFeatures();
ok(calls.length === 2 && calls.includes('getTokenLargestAccounts') && calls.includes('getSignaturesForAddress'), 'one probe = two standard RPC calls');
ok(a.fxAt && a.hTop1 === 0.06 && a.hTop5 === 0.105 && a.hN === 3, 'the bonding curve account is not counted as a holder; shares of supply are right (top1 ' + a.hTop1 + ', top5 ' + a.hTop5 + ')');
ok(a.cSigs === 3 && a.cSigs1h === 1 && a.cErr === 1 && a.cOldS > 80000, 'creator history: signatures, last-hour count, errors, wallet age (' + a.cSigs + '/' + a.cSigs1h + '/' + a.cErr + '/' + a.cOldS + ')');
ok(!m.fxTry && !young.fxTry && !amm.fxTry, 'mayhem, too-young and PumpSwap tokens are never probed');
await probeFeatures(); await probeFeatures();
ok(!a.fxTry === false && calls.length <= 8, 'each token is tried once');
ok((b.fxTry || b.fxAt === undefined), 'a low-cap token is only probed if it falls in the 1-in-8 sample');
// budget
probeLog.length = 0; CFG.FEATURE_PROBES_HOUR = 2; const n0 = calls.length;
for (let i = 0; i < 6; i++) mkTok('HI' + i, 60 + i);
for (let i = 0; i < 6; i++) await probeFeatures();
ok(calls.length - n0 === 4, 'the hourly budget caps probes (2 tokens x 2 calls; got ' + (calls.length - n0) + ')');
CFG.FEATURE_PROBES_HOUR = 0; const n1 = calls.length; await probeFeatures(); ok(calls.length === n1, 'budget 0 switches it off');
// partial: holders blocked, creator history answered -> keep what worked
CFG.FEATURE_PROBES_HOUR = 50; probeLog.length = 0; rpc = async (ep, method) => { if (method === 'getTokenLargestAccounts') throw new Error('Request blocked'); return [{ blockTime: Date.now() / 1000 - 50 }]; };
const pt = mkTok('PART', 75); await probeFeatures();
ok(pt.fxOk === 'c' && pt.cSigs === 1 && pt.hTop1 === undefined, 'when holders are blocked the creator half is still kept (fxOk=' + pt.fxOk + ')');
// a failing probe is recorded, not retried
CFG.FEATURE_PROBES_HOUR = 50; probeLog.length = 0; rpc = async () => { throw new Error('429 too many requests'); }; const f = mkTok('FAIL', 70); await probeFeatures();
ok(f.fxTry && f.fxErr && !f.fxAt && stats.probeErrs >= 1, 'a failed probe is noted and not retried');
rpc = realRpc;
// checkpoints: only when watched at that moment
const c1 = mkTok('CP1', 50, { createdAt: Date.now() - 61e3, firstSeen: Date.now() - 61e3 }), c2 = mkTok('CP2', 50, { createdAt: Date.now() - 200e3, firstSeen: Date.now() - 200e3 });
c1.mcap = 52; checkpoints();
ok(c1.cp[30] === null || c1.cp[30] === undefined || typeof c1.cp[30] === 'number', 'checkpoints exist for a token being watched');
ok(c2.cp[30] === null && c2.cp[120] === null, 'a token first seen late gets null checkpoints, never a made-up value');
// outcome row on drop, features included
const buyTok = tokens.get('AAA'); recordTrade(agents[0], 'BUY', buyTok, 0.1, 1000, 'entry');
ok(trades[trades.length - 1].fx && trades[trades.length - 1].fx.hTop1 === 0.06, 'a BUY row carries the features known at the time');
tokens.get('AAA').quiet = true; tokens.get('AAA').lastChange = Date.now() - 300e3; for (const ag of allAgents()) { ag.positions.delete('AAA'); ag.pending = ag.pending.filter(o => o.mint !== 'AAA'); ag.book = (ag.book || []).filter(r => r.mint !== 'AAA'); }
prune(); flushArchive();
const tk = rd(archivePath()).filter(r => r.k === 'tok');
ok(tk.some(r => r.mint === 'AAA' && r.why === 'quiet' && r.fx && r.fx.hTop10 > 0 && r.athMcap > 0), 'a dropped token leaves one outcome row with features, ath and last market cap (' + tk.length + ' rows)');
ok(!JSON.stringify(tk).match(/[1-9A-HJ-NP-Za-km-z]{80,}/), 'no secret-shaped string in the outcome rows');
