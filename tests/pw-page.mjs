// Browser test of the built page: node tests/pw-page.mjs <arena-live.html> <state.json from make-pw-state.js>
// Needs Playwright (default /opt/npm-tools/node_modules/playwright) and Chrome (/usr/bin/google-chrome). No network is used: the page is served from a local port.
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import http from 'node:http';
const [htmlFile, stateFile] = process.argv.slice(2);
const html = fs.readFileSync(htmlFile), state = fs.readFileSync(stateFile, 'utf8');
const srv = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(html); }).listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const URL_ = `http://127.0.0.1:${srv.address().port}/index.html`;
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) process.exitCode = 1; };
const br = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await br.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 1000 } });
const errs = [], cons = [], reqs = [];
const local = u => u.startsWith('http://127.0.0.1:') || u.startsWith('data:') || u.startsWith('blob:');
await ctx.route('**/*', r => (local(r.request().url()) ? r.continue() : (reqs.push(r.request().url()), r.abort()))); // the test never touches the network: every external request is refused (the page only reads public market data)
await ctx.addInitScript(s => { try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('jarvis-arena-state-v1', s); sessionStorage.setItem('seeded', '1'); } } catch {} }, state);
const p = await ctx.newPage();
p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') cons.push(m.text()); }); 
await p.goto(URL_);
await p.waitForFunction(() => document.querySelectorAll('#vet .agent, #proven .agent, #untested .agent').length > 0, null, { timeout: 30000 });
const txt = sel => p.evaluate(s => document.querySelector(s)?.innerText || '', sel);
// --- tabs render
for (const t of ['overview', 'agents', 'live', 'market', 'history']) {
  await p.click(`#tabb-${t}`); await p.waitForTimeout(400);
  ok(await p.isVisible(`#tab-${t}`), `tab ${t} opens and is visible`);
}
await p.click('#tabb-overview'); await p.waitForTimeout(500);
// --- Overview: the luck note and the retired-agents table
const note = await txt('#luckNote');
ok(note.includes('Profit banked at promotion comes from a small exam sample and is mostly luck; judge agents by earned at this tier over 100+ trades.'), 'Overview carries the banked-profit note: ' + note.slice(0, 80));
const dead = await txt('#deadBox');
ok(/all agents ever/i.test(dead), 'the retired-agents card is labelled "all agents ever"');
const rows = await p.evaluate(() => [...document.querySelectorAll('#deadTbl tbody tr')].map(r => [...r.children].map(c => c.innerText.trim())));
ok(rows.length === 4 && rows.map(r => r[0]).join('|') === 'New Pairs|Final Stretch|Migrated|All squads', 'one row per squad plus a total: ' + rows.map(r => r[0]).join(', '));
ok(rows.every(r => r.length === 6 && /^\d+$/.test(r[1]) && /^\d+$/.test(r[2]) && /^(\d+%|—)$/.test(r[3])), 'each row has agents, trades, win rate, P&L and P&L per trade: ' + JSON.stringify(rows[0]));
ok(rows[3][1] === '3' && Number(rows[3][2]) === 36, 'the totals row adds up (3 retired agents, 36 trades): ' + JSON.stringify(rows[3]));
const money = await txt('#money');
ok(/earned at this tier/i.test(money) && /banked from earlier exams/i.test(money) && /trades since promotion/i.test(money), 'Money by tier shows earned at this tier, banked from earlier exams and trades since promotion');
const mv = await p.evaluate(() => [...document.querySelectorAll('#money .mcell')].map(c => ({ head: (c.querySelector('.mv')?.innerText || '') + ' ' + (c.querySelector('.mh')?.innerText || ''), rows: [...c.querySelectorAll('.ml')].map(x => x.innerText.replace(/\s+/g, ' ')) })));
ok(mv.length === 5 && mv.slice(0, 4).every(c => /earned at this tier/.test(c.head)), 'every tier headline is earned-at-this-tier: ' + mv.slice(0, 4).map(c => c.head.replace(/\s+/g, ' ')).join(' | '));
// --- Agents tab: tier panels and agent rows
await p.click('#tabb-agents'); await p.waitForTimeout(600);
for (const id of ['vetMoney', 'provenMoney', 'untestedMoney']) {
  const t = await txt('#' + id);
  ok(/earned at this tier/.test(t) && /trades since promotion/.test(t) && /banked from earlier exams/.test(t), `panel ${id}: ${t.replace(/\s+/g, ' ').slice(0, 140)}`);
}
const provenRow = await p.evaluate(() => [...document.querySelectorAll('#proven .agent')].map(l => l.querySelector('.meta')?.innerText.replace(/\s+/g, ' ')));
ok(provenRow.length >= 1 && provenRow.every(m => /earned at this tier [+\-−]?\d/.test(m) && /trade/.test(m) && /banked from earlier exams/.test(m)), 'tier-1 agent rows show earned at this tier (with trade count) and banked from earlier exams: ' + provenRow[0]);
const untRow = await p.evaluate(() => [...document.querySelectorAll('#untested .agent')].map(l => l.querySelector('.meta')?.innerText.replace(/\s+/g, ' ')));
ok(untRow.length >= 15 && untRow.every(m => /earned at this tier/.test(m) && !/banked from earlier exams/.test(m)), `untested rows (${untRow.length}) show earned at this tier and no banked figure`);
const untNote = await txt('#untestedNote');
ok(/Final Stretch 15/.test(untNote) && /New Pairs 4/.test(untNote) && /Migrated 4/.test(untNote), 'the untested note states the per-squad slots: ' + untNote.slice(0, 260));
const provNote = await txt('#provenNote'), vetNote = await txt('#vetNote');
ok(/60 closed trades/.test(provNote) && /t-statistic/.test(provNote) && /t-statistic/.test(vetNote), 'tier notes state the new second exam');
// --- drawer
await p.click('#proven .aname'); await p.waitForTimeout(500);
const dn = await txt('#dNums');
ok(/Earned at this tier/.test(dn) && /Banked from earlier exams/.test(dn) && /since promotion/.test(dn), 'agent drawer shows earned at this tier and banked from earlier exams: ' + dn.replace(/\s+/g, ' ').slice(0, 200));
await p.keyboard.press('Escape'); await p.waitForTimeout(200);
// --- status line shows the version
ok(/focus-fs/.test(await txt('#status')), 'the status line shows the engine version: ' + (await txt('#status')).slice(0, 120));
await p.screenshot({ path: '/tmp/pw-agents.png', fullPage: false });
await p.click('#tabb-overview'); await p.waitForTimeout(300); await p.screenshot({ path: '/tmp/pw-overview.png', fullPage: true });
// --- storage panel still works
await p.click('#dataBtn'); await p.waitForTimeout(300);
const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#dBackup')]);
await dl.saveAs('/tmp/pw-backup.json'); const bk = JSON.parse(fs.readFileSync('/tmp/pw-backup.json', 'utf8'));
ok(dl.suggestedFilename().startsWith('jarvis-arena-backup-') && bk.agents.length === 27 && bk.agents.every(a => a.rs), `Back up now downloads a restorable file (${bk.agents.length} agents, running sums saved)`);
const st = await txt('#dStatus'); ok(/Saved/.test(st), 'the storage panel status reads: ' + st.slice(0, 120));
const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('#dHist')]); await dl2.saveAs('/tmp/pw-hist.ndjson');
const lines = fs.readFileSync('/tmp/pw-hist.ndjson', 'utf8').split('\n').filter(Boolean).map(JSON.parse); ok(lines.length > 0 && lines.every(x => x.k), `Download full history gives valid rows (${lines.length})`);
// --- a page with no saved state starts fresh (the population the user would get on a new browser)
const ctx2 = await br.newContext(); await ctx2.route('**/*', r => (local(r.request().url()) ? r.continue() : r.abort())); const q = await ctx2.newPage(); const errs2 = []; q.on('pageerror', e => errs2.push(e.message));
await q.goto(URL_); await q.waitForFunction(() => document.querySelectorAll('#untested .agent, #proven .agent').length > 0, null, { timeout: 30000 }); await q.waitForTimeout(1500);
const fresh = await q.evaluate(() => ({ n: document.querySelector('#tabAgentsN').textContent, unt: document.querySelectorAll('#untested .agent').length }));
ok(Number(fresh.n) === 23 && fresh.unt === 23, `a fresh page starts with 4+4+15 agents (agents tab says ${fresh.n}, untested rows ${fresh.unt})`);
ok(errs2.length === 0, 'fresh page: no page errors');
ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
const badCons = cons.filter(c => !/Failed to load resource|net::ERR|fonts\.g|every RPC endpoint is failing/.test(c)); ok(badCons.length === 0, 'no console errors (the refused network calls are ignored)' + (badCons.length ? ': ' + badCons.slice(0, 3).join(' | ') : ''));
ok(!reqs.some(u => /api-key|apikey|helius/i.test(u)), 'no request carries a key; all external requests were blocked by the test (attempted hosts: ' + [...new Set(reqs.map(u => new URL(u).host))].join(', ') + ')');
await br.close(); srv.close();
