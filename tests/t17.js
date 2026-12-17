// t17: the order outbox for the optional real-order executor: written only for live-tier fills in shadow mode, ordered, persisted, never a key
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
Math.random = () => 0;
const K = 30 * 1.073e9;
const tok = { mint: 'M1', sym: 'TEST', venue: 'curve', vSol: 40, vTok: K / 40, rTok: 600e6, rSol: 10, supply: 1e9, progress: 0.3, updatedAt: Date.now(), createdAt: Date.now() - 60e3, firstSeen: Date.now() - 60e3, dead: false };
tok.price = tok.vSol / tok.vTok; tok.q = tok.vSol; tok.mcap = tok.price * 1e9; tok.ath = tok.mcap; tokens.set('M1', tok);
ok(Array.isArray(L.outbox) && L.outbox.length === 0 && L.oseq === 0, 'outbox starts empty');
// a paper agent trading writes nothing
const pa = agents[0]; const pn = L.oseq; recordTrade(pa, 'BUY', tok, 0.1, 1000, 'test');
ok(L.oseq === pn && L.outbox.length === 0, 'paper trades never reach the outbox');
// off mode: nothing even for a live agent
const mk = () => { const a = newAgent('NEW', randomGenes('NEW'), [], 1, 'Random'); Object.assign(a, { live: true, tier: 3, twin: 99, name: 'LV-T', alive: true }); return a; };
const la = mk(); recordTrade(la, 'BUY', tok, 0.1, 1000, 'x');
ok(L.outbox.length === 0, 'mode off: no order intents');
liveConfig({ mode: 'shadow', manual: 10 });
recordTrade(la, 'BUY', tok, 0.1, 1000, 'entry'); recordTrade(la, 'SELL', tok, 0.12, 1000, 'take profit'); recordTrade(la, 'FAIL', tok, 0, 0, 'failed');
ok(L.outbox.length === 2 && L.outbox[0].seq === 1 && L.outbox[1].seq === 2, 'BUY and SELL are numbered in order; FAIL rows are not orders');
const b = L.outbox[0];
ok(b.side === 'BUY' && b.mint === 'M1' && b.venue === 'curve' && b.solIn === 0.1 && b.slipTol > 0 && b.slipTol <= 1 && b.agent === 'LV-T', 'a BUY carries mint, venue, SOL size, slippage tolerance and agent');
ok(L.outbox[1].side === 'SELL' && L.outbox[1].solIn === undefined, 'a SELL carries no spend size');
ok(!JSON.stringify(L.outbox).match(/[1-9A-HJ-NP-Za-km-z]{80,}/), 'no secret-shaped string in the outbox');
// persistence round trip
const saved = JSON.parse(JSON.stringify(liveSave(3))); liveLoad(saved);
ok(L.oseq === 2 && L.outbox.length === 2, 'the outbox and its counter survive save and load');
// damaged outbox is sanitized
liveLoad({ ...saved, outbox: [null, { seq: 'x' }, { seq: 5, mint: 'M2', side: 'BUY' }], oseq: 'bad' });
ok(L.outbox.length === 1 && L.oseq === 0, 'a damaged outbox is cleaned, not trusted');
// reset keeps the counter so an executor never sees numbers go backwards
liveLoad(saved); liveConfig({ mode: 'shadow', manual: 10 }); liveConfig({ op: 'reset' });
ok(L.oseq === 2 && L.outbox.length === 0, 'reset empties the list but keeps the sequence number');
