// t12: priority-fee percentiles ignore zero slots and never give NaN; every RPC request is counted exactly once
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const fin = o => Object.values(o).every(v => Number.isFinite(v) && v >= 0);
const rows = (zeros, vals) => [...Array(zeros).fill({ prioritizationFee: 0 }), ...vals.map(v => ({ prioritizationFee: v }))];

// 1. percentile helper
ok(pctile([], 0.5) === 0 && pctile(undefined, 0.5) === 0 && pctile([NaN, undefined], 0.5) === 0, 'pctile of nothing is 0, not NaN');
ok(pctile([5, 1, 3], 0.5) === 3 && pctile([1, 2, 3, 4], 1) === 4 && pctile([1, 2, 3, 4], 0) === 1, 'pctile picks the right element, q=1 stays in range');
ok(pctile([1, NaN, 3, 2], 0.5) === 2, 'non-finite values are ignored');

// 2. zero-fee slots
let p = priFromRecent(rows(150, [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]));
ok(p && p.medium >= 500 && p.low > 0 && p.veryHigh >= p.high && p.high >= p.medium && p.medium >= p.low, `150 zero slots do not drag the levels to zero (${JSON.stringify(p)})`);
p = priFromRecent(rows(200, [1000, 2000, 3000]));
ok(p && p.medium === 2000 && fin(p), 'a few (3) nonzero slots are enough');
ok(priFromRecent(rows(200, [1000, 2000])) === null, 'fewer than 3 nonzero slots: no reading (caller uses the defaults)');
ok(priFromRecent(rows(150, [])) === null && priFromRecent([]) === null && priFromRecent(null) === null && priFromRecent(undefined) === null, 'all zero, empty, null: no reading, no throw');
p = priFromRecent([{ prioritizationFee: 'x' }, { prioritizationFee: NaN }, {}, null, { prioritizationFee: -5 }, { prioritizationFee: 10 }, { prioritizationFee: 20 }, { prioritizationFee: '30' }]);
ok(p && fin(p) && p.medium === 20, `garbage rows are skipped; numeric strings count (${JSON.stringify(p)})`);

// 3. cleanLevels: missing/NaN levels fall back to the default; never decreasing
let c = cleanLevels({ low: NaN, medium: 500, high: undefined, veryHigh: 100 }, DEFAULT_PRI);
ok(fin(c) && c.low === 0 && c.medium === 500 && c.high >= 500 && c.veryHigh >= c.high, `bad Helius/Jito levels are repaired (${JSON.stringify(c)})`);
c = cleanLevels(null, DEFAULT_TIP);
ok(fin(c) && c.p25 === DEFAULT_TIP.p25 && c.p99 === DEFAULT_TIP.p99, 'a missing table becomes the default');
const sav = feeMkt; feeMkt = { ...sav, pri: cleanLevels({ medium: 1 }, DEFAULT_PRI), tip: cleanLevels({ p50: NaN }, DEFAULT_TIP) };
const ag = agents.find(x => x.alive); const f = txFees(ag, 'curve');
ok(Number.isFinite(f.total) && f.total > 0, 'txFees stays finite on a repaired table'); feeMkt = sav;

// 4. RPC counting: one request, one count, through the one counter
const calls = []; const realFetch = globalThis.fetch;
globalThis.fetch = async (url, o) => { calls.push(String(url)); return { ok: true, status: 200, json: async () => ({ result: null }) }; };
const snap = () => ({ tot: stats.rpcCalls, minTot: [...rpcMinutes.values()].reduce((s, v) => s + v, 0), eps: RPCS.map(e => e.calls || 0).reduce((s, v) => s + v, 0) });
let b = snap();
await rpc(RPCS[0], 'getHealth', []);
let d = snap();
ok(d.tot - b.tot === 1 && d.minTot - b.minTot === 1 && d.eps - b.eps === 1, 'rpc(): one request is one count in the total, the minute meter and the endpoint');
const own = RPCS[0], mHour = lastHour(own.mins);
await rpc(own, 'getHealth', []);
ok(lastHour(own.mins) === mHour + 1, 'the per-endpoint hourly figure behind RPC_BUDGET_HOUR rises by one');

b = snap(); calls.length = 0;
const r1 = await feedLookupMigration('SIG');
d = snap();
ok(r1 === null && calls.length > 0 && d.tot - b.tot === calls.length, `feedLookupMigration counts each request it sends (${calls.length} sent, ${d.tot - b.tot} counted)`);
ok(d.minTot - b.minTot === calls.length, 'and the minute meter agrees (no double count)');
const listed = calls.filter(u => rpcFor(u)).length;
ok(d.eps - b.eps === listed, `per-endpoint counts match the listed endpoints it hit (${listed})`);
ok(rpcFor('wss://' + RPCS[0].host) === RPCS[0] && rpcFor('wss://unlisted.example/x') === null, 'rpcFor maps a ws url to its http endpoint, null when unlisted');

// 5. the WebSocket feed counts its two logsSubscribe requests
const sent = []; const RealWS = globalThis.WebSocket;
globalThis.WebSocket = class { constructor(u) { this.u = u; sent.length = 0; this.ws = this; setTimeout(() => this.onopen && this.onopen(), 0); setTimeout(() => this.onerror && this.onerror(), 5); } send(x) { sent.push(JSON.parse(x).method); } close() {} };
b = snap();
const wsUrl = 'wss://' + RPCS[0].host;
await feedSession(wsUrl, () => {}, () => {}, new Map());
d = snap();
ok(sent.length === 2 && sent.every(m => m === 'logsSubscribe'), 'feed sent two logsSubscribe requests');
ok(d.tot - b.tot === 2 && d.minTot - b.minTot === 2 && d.eps - b.eps === 2, 'and both were counted once (total, minute meter, endpoint)');
globalThis.WebSocket = RealWS; globalThis.fetch = realFetch;
