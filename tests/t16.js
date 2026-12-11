// t15: an all-in agent selling a worthless token cannot push its wallet below zero
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const a = newAgent('NEW', randomGenes('NEW'), [], 1, 'Random');
a.cash = 0.0002; a.capital = 10; a.eq = 10;
const p = { mint: 'Z', sym: 'ZZ', tokens: 1, solIn: 9.9, netIn: 9.8, txIn: 0.001, rent: 0, failCost: 0, fails: 0, acct: 0, openedAt: Date.now(), peakRet: 0, minRet: 0, ret: 0 };
a.positions.set('Z', p);
closePosition(a, p, null, 'test', -0.0008, 0.0008, null);
ok(a.cash >= -1e-12, 'cash stays >= 0 when the sell fees exceed what the wallet holds (' + a.cash + ')');
ok(a.realized < 0 && Number.isFinite(a.realized), 'the loss is still booked');
const b = newAgent('NEW', randomGenes('NEW'), [], 1, 'Random'); b.cash = 5; b.capital = 10; b.eq = 10;
const q = { ...p, mint: 'Y' }; b.positions.set('Y', q);
closePosition(b, q, null, 'test', -0.0008, 0.0008, null);
ok(Math.abs(b.cash - (5 - 0.0008)) < 1e-12, 'with enough cash the full fee is paid as before');
