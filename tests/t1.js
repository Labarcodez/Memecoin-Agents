// ---- synthetic tests
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
let clock = Date.now();
const step = () => (clock += 1000);
const a = agents.find(x => x.name === 'NP-01');
ok(a.journal.length === 1 && /archetype/.test(a.journal[0].text), 'birth entry written');
// a fake curve token and a real postMortem through fillSell
const tok = { mint: 'M1', sym: 'TEST', venue: 'curve', vSol: 40, vTok: 800e6, rTok: 500e6, rSol: 10, supply: 1e9, progress: 0.3, price: 40 / 800e6, q: 40, updatedAt: Date.now(), createdAt: Date.now() - 60e3, firstSeen: Date.now() - 60e3, hist: [[Date.now() - 30e3, 30 / 800e6, 30], [Date.now(), 40 / 800e6, 40]], ath: 40 / 800e6, mcap: 50 };
tokens.set('M1', tok);
const rnd = Math.random; Math.random = () => 0;
ok(tryBuy(a, { mint: 'M1', reason: 'test', snap: snapOf(tok), tries: 0 }) === 'done' && a.positions.has('M1'), 'paper buy fills');
const p = a.positions.get('M1');
ok(p.ef && p.ef.chg > 0.3 && p.ef.inflow === 10, 'entry setup recorded: ' + JSON.stringify(p.ef));
// price drops 20% → stop
tok.vSol = 32; tok.price = 32 / 800e6; tok.updatedAt = Date.now();
ok(exitReason(a, p) === 'stop-loss', 'stop-loss fires');
ok(p.minRet < -0.15, 'MAE tracked ' + p.minRet);
trySell(a, { mint: 'M1', reason: 'stop-loss', snap: null, tries: 0 }); Math.random = rnd;
const e = a.journal[a.journal.length - 1];
ok(e.kind === 'trade' && e.quad === 'good decision, bad outcome' && /Never went green/.test(e.text), 'post-mortem: ' + e.quad + ' / ' + e.text);
ok(e.watching && a.book[a.book.length - 1].watchUntil > 0, 'post-exit watch started');
// price recovers above entry, then the watch window ends
tok.vSol = 45; tok.price = 45 / 800e6; tok.updatedAt = Date.now();
watchExits();
a.book[a.book.length - 1].watchUntil = Date.now() - 1; watchExits();
ok(/Shaken out/.test(e.after) && !e.watching, 'after-exit note: ' + e.after);

// ---- learning: winners on strong momentum, losers on weak
const b = agents.find(x => x.name === 'NP-02'); // Momentum archetype, mom 0.2
const push = (ag, ret, chg, extra = {}) => { const t = step(); ag.closed++; ret > 0 ? ag.wins++ : ag.losses++;
  ag.book.push({ id: ++seq.j, t, sym: 'X', mint: 'X', reason: ret > 0 ? 'take-profit' : 'stop-loss', ret, pnl: ret * 1, heldS: 30, mfe: Math.max(ret, 0.01), mae: Math.min(ret, -0.02), quad: '', ef: { chg, inflow: 2, win: 30 }, watched: true, aMax: 0, aMin: 0, aEntryMax: -0.1, ...extra }); };
for (let i = 0; i < 4; i++) { push(b, 0.3, 0.8); push(b, -0.25, 0.25); }
const mom0 = b.genes.mom;
const realNow = Date.now; Date.now = () => clock; // review stamps the test start with now()
learnTick();
const r1 = b.journal[b.journal.length - 1];
ok(r1.kind === 'review' && b.learn.test && b.learn.test.gene === 'mom', 'review started a momentum test: ' + (b.learn.test && b.learn.test.label));
ok(b.genes.mom > mom0, `momentum raised ${mom0} -> ${b.genes.mom}`);
console.log('     review text:', r1.text); for (const n of r1.notes) console.log('     note:', n);
// next 6 trades (opened after the change) are worse -> revert
for (let i = 0; i < 6; i++) push(b, -0.2, 0.9);
learnTick();
ok(b.learn.reverted === 1 && Math.abs(b.genes.mom - mom0) < 1e-9, 'worse results -> reverted to ' + b.genes.mom);
ok(b.lessons.some(l => /made things worse/.test(l.text)), 'lesson recorded: ' + b.lessons.map(l => l.text).join(' | '));
ok(b.learn.blocked.mom > b.closed && !b.learn.test, 'momentum blocked from retry; no new test in the revert review');
console.log('     notes:', b.journal[b.journal.length - 1].notes.join(' / '));

// ---- keep path: a giveback pattern on another agent, then better results
const c = agents.find(x => x.name === 'FS-01'); // trailArm 0.2
for (let i = 0; i < 8; i++) push(c, -0.05, 0.1, { reason: 'stop-loss', mfe: 0.15, mae: -0.16 });
learnTick();
ok(c.learn.test && c.learn.test.gene === 'trailArm', 'giveback -> trail arms sooner: ' + (c.learn.test && c.learn.test.label));
for (let i = 0; i < 6; i++) push(c, 0.1, 0.1, { reason: 'trailing stop', mfe: 0.14, mae: -0.02 });
learnTick();
ok(c.learn.kept === 1, 'better results -> kept; next test: ' + (c.learn.test ? c.learn.test.label : 'none'));
console.log('     lesson:', c.lessons[c.lessons.length - 1].text);

// ---- offspring inherit lessons; champion and near-death entries
c.eq = c.capital * 1.2; c.closed = Math.max(c.closed, 3);
const child = spawn('FINAL', 'TEST');
ok(child.lessons.length >= 1 && child.lessons.every(l => l.inherited) || child.style === 'Random', 'child inherits lessons (' + child.style + '): ' + child.lessons.map(l => l.src).join(','));
console.log('     birth:', child.journal[0].text);
const d = agents.find(x => x.name === 'MG-01');
d.eq = d.capital * 0.7; const s0 = d.genes.sizePct; learnTick();
ok(d.genes.sizePct < s0 && /Down -30%/.test(d.journal[d.journal.length - 1].text), 'near-death cuts size: ' + d.journal[d.journal.length - 1].text);

// ---- idle adapt
const i0 = agents.find(x => x.name === 'FS-02'); const pm = i0.genes.pMin; adaptIdle(i0);
ok(i0.genes.pMin < pm, 'idle loosens entry: ' + i0.journal[i0.journal.length - 1].text);

// ---- snapshot, save, reload round trip
const snap = snapshot(); const sb = snap.agents.find(x => x.name === 'NP-02');
ok(sb.journal.length > 0 && sb.learn.reverted === 1 && Array.isArray(sb.lessons), 'snapshot carries journal, lessons, learn stats');
ok(JSON.stringify(snap).length < 400e3, 'snapshot size ' + JSON.stringify(snap).length);
ok(snapshot(true).agents[0].book !== undefined, 'full snapshot includes trade records');
Date.now = realNow;
save();
running = false;
