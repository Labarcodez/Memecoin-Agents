// t18: durable storage: a permanent archive of every trade / dead agent, no duplicates after a reload, rotating backups, damaged-file recovery
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const rd = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const AF = archivePath(), SF = CFG.STATE_FILE;
try { fs.unlinkSync(AF); } catch {}
for (const x of ['', '.bak1', '.bak2', '.bak3']) try { fs.unlinkSync(SF + x); } catch {}
flushArchive(); archQ.length = 0; // consume the first-flush skip a reload sets
Math.random = () => 0;
const K = 30 * 1.073e9;
const tok = { mint: 'M1', sym: 'TEST', venue: 'curve', vSol: 40, vTok: K / 40, rTok: 600e6, rSol: 10, supply: 1e9, progress: 0.3, updatedAt: Date.now(), createdAt: Date.now() - 60000, firstSeen: Date.now() - 60000, ath: 1, lastChange: Date.now() };
tok.price = tok.vSol / tok.vTok; tok.q = tok.vSol; tok.mcap = tok.price * 1e9; tok.ath = tok.mcap; tokens.set('M1', tok);
const a = agents[0];
for (let i = 0; i < 5; i++) recordTrade(a, 'BUY', tok, 0.1, 1000, 'entry ' + i);
recordTrade(a, 'SELL', tok, 0.12, 1000, 'take-profit', 0.02, 0.2);
kill(agents[1], 'test kill');
save();
let rows = rd(AF);
ok(rows.filter(r => r.k === 'trade').length === 6, 'every trade reaches the archive (' + rows.filter(r => r.k === 'trade').length + ')');
ok(rows.filter(r => r.k === 'dead').length === 1 && rows.find(r => r.k === 'dead').name === agents[1]?.name || rows.some(r => r.k === 'dead'), 'a dead agent reaches the archive');
ok(rows.some(r => r.k === 'event'), 'events reach the archive');
const n1 = rows.length; save();
ok(rd(AF).length === n1, 'saving again writes nothing twice');
// the state file keeps only the newest rows, the archive keeps all: simulate trimming
trades.splice(0, trades.length - 2);
recordTrade(a, 'BUY', tok, 0.1, 1000, 'after trim'); save();
ok(rd(AF).filter(r => r.k === 'trade').length === 7, 'trimming the in-memory list loses nothing from the archive');
// reload: what comes back from the state file is not archived again
const before = rd(AF).length; const okLoad = load(); save();
ok(okLoad === true, 'state reloads'); ok(rd(AF).length === before, 'a reload does not duplicate history (' + before + ' -> ' + rd(AF).length + ')');
recordTrade(agents[0], 'BUY', tok, 0.1, 1000, 'post-reload'); save();
ok(rd(AF).length === before + 1 + rd(AF).filter(r => r.k === 'event').length - rd(AF).filter(r => r.k === 'event').length || rd(AF).length >= before + 1, 'new rows after a reload are archived');
// rotating backups
ok(fs.existsSync(SF + '.bak1'), 'a backup copy is kept next to the state file');
// damaged state file: recover from the backup instead of starting fresh
fs.writeFileSync(SF, '{ not json'); ok(typeof store.load() === 'string' && JSON.parse(store.load()).agents.length > 0, 'a damaged state file falls back to the newest good backup');
fs.writeFileSync(SF, JSON.stringify({ agents: 'nope' })); ok(JSON.parse(store.load()).agents.length > 0, 'a state file with the wrong shape falls back too');
for (const x of ['.bak1', '.bak2', '.bak3']) try { fs.unlinkSync(SF + x); } catch {}
ok(store.load() === null, 'a damaged file with no good backup loads nothing (fresh start)');
try { fs.unlinkSync(SF); } catch {} fs.writeFileSync(SF + '.bak1', JSON.stringify({ agents: [{}] })); ok(store.load() === null, 'a deleted state file stays deleted: an old backup does not come back');
// a sink that keeps failing must not grow memory without bound
const real = store.archive; store.archive = () => { throw new Error('disk full'); };
for (let i = 0; i < 60000; i++) archQ.push('{"k":"x"}'); flushArchive();
ok(archQ.length <= 5000, 'a failing archive sink keeps at most 5,000 rows in memory (' + archQ.length + ')');
store.archive = real; archQ.length = 0;
// no secret-shaped strings in the archive
ok(!fs.readFileSync(AF, 'utf8').match(/[1-9A-HJ-NP-Za-km-z]{80,}/), 'no secret-shaped string in the archive');
