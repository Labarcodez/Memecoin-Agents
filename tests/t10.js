// t10: mayhem-mode coins are never bought or tracked (SKIP_MAYHEM), but can be switched back on
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const mk = (mint, mayhem) => ({ mint, sym: mint, venue: 'curve', addr: 'A' + mint, vaults: null, createdAt: now() - 60e3, firstSeen: now() - 60e3, migratedAt: 0, supply: 1e9,
  src: 'ws', price: 3e-8, mcap: 30, progress: 0.1, q: 30, hist: [], ath: 0, lastChange: now(), updatedAt: now(), complete: false, migrating: false, dead: false,
  mayhem, cashback: false, vTok: 1e9, vSol: 30, rTok: 8e8, rSol: 2 });
CFG.SKIP_MAYHEM = true;
tokens.clear(); tokens.set('MAYH', mk('MAYH', true));
const a = agents.find(x => x.alive); a.pending = []; a.positions.clear(); a.cash = a.eq = a.capital; a.genes.maxOpen = 3;
wantsEntry = () => true;
decide();
ok(!a.pending.some(o => o.side === 'BUY' && o.mint === 'MAYH'), 'with SKIP_MAYHEM on, a mayhem coin is never bought even when every filter says yes');
tokens.set('PLAIN', mk('PLAIN', false)); decide();
ok(a.pending.some(o => o.side === 'BUY' && o.mint === 'PLAIN'), 'a normal coin is still bought');
a.pending = []; CFG.SKIP_MAYHEM = false; decide();
ok(a.pending.some(o => o.side === 'BUY'), 'with SKIP_MAYHEM off the gate is open again');
tokens.clear(); CFG.SKIP_MAYHEM = true;
const ev = (mint, mayhem) => ({ mint, sym: 'X', curve: 'C' + mint, quoteMint: WSOL, mayhem, cashback: false, createdAt: now(), supply: 1e9 });
feedOnNewToken(ev('M1', true)); feedOnNewToken(ev('N1', false));
ok(!tokens.has('M1') && tokens.has('N1'), 'the launch feed does not track a mayhem launch but tracks a normal one');
CFG.SKIP_MAYHEM = false; feedOnNewToken(ev('M2', true));
ok(tokens.has('M2'), 'with SKIP_MAYHEM off the feed tracks mayhem launches again');
CFG.SKIP_MAYHEM = true; tokens.clear();
console.log('ok   mayhem tests done');
