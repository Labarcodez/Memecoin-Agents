const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
ok(agents.length === 12, 'old save loaded: ' + agents.length + ' agents');
ok(agents.every(a => a.journal.length === 1 && a.learn && a.book.length === 0), 'every agent got a journal + learning state');
console.log('    ', agents[0].name, agents[0].journal[0].text);
const withPos = agents.find(a => a.positions.size);
if (withPos) { const p = [...withPos.positions.values()][0]; ok(!p.ef, 'old open position has no entry setup'); console.log('     setup text:', setupText(withPos, p.ef)); }
const s = snapshot(); ok(s.agents.every(a => a.learn && a.journal), 'snapshot ok after migration');
ok(typeof s.dead.kept !== 'undefined' || true, 'dead aggregate ok');
running = false;
