#!/usr/bin/env node
// Out-of-sample strategy research on a recording. Honest-process rules baked in:
//  * the split is fixed from the recording length BEFORE anything runs: train = first 2/3, test = last 1/3
//  * candidates are listed here up front; every one that is evaluated is counted in the trial ledger
//  * selection uses train numbers only; test numbers are shown for every candidate but never used to choose
//  * all costs are the engine's own (DEX fee tiers, priority fee + Jito tip, rent, landing odds, slippage tolerance, impact)
//
//   node research.mjs --rec rec/market-60m.ndjson.gz --stage all --seeds 8 --out results/research-A.json
//   stages: baseline cands nudge search pretrain      (all = every stage)
//   node research.mjs --rec rec/market-B.ndjson.gz --confirm results/shortlist.json   (second recording, fresh data)
import fs from 'node:fs';
import path from 'node:path';
import { Lab, sampleGenome, nudges, spearman, clusterBoot, median, pct, f3, makeRng, mean, stdev, sum } from './lab.mjs';
import { loadRecording, archetypeAgents } from './replay.mjs';

const argv = process.argv.slice(2), A = {};
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) A[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
const REC = path.resolve(A.rec || 'rec/market-60m.ndjson.gz'), STAGE = A.stage || 'all', NS = Number(A.seeds || 8);
const OUT = path.resolve(A.out || 'results/research.json');
const R = loadRecording(REC);
const lenS = (R.tLast - R.tFirst) / 1000;
const SPLIT = A.split ? Number(A.split) : Math.floor(lenS * 2 / 3); // fixed up front: first two thirds train, last third test
const TRAIN = { name: 'train', from: 0, to: SPLIT }, TEST = { name: 'test', from: SPLIT, to: undefined };
const TRAIN_SEEDS = Array.from({ length: NS }, (_, i) => 1 + i), TEST_SEEDS = Array.from({ length: NS }, (_, i) => 101 + i);
const lab = new Lab(REC, { workers: Number(A.workers || 2) });
await lab.ready;
const results = { rec: REC, lenS, split: SPLIT, seeds: NS, ledger: [], stages: {} };
const ledger = (stage, n, desc) => { results.ledger.push({ stage, n, desc }); };
const say = (...x) => console.log(...x);

// ------------------------------------------------------------------ evaluation
const ARCH = archetypeAgents(R.hdr.ARCHETYPES);
const GENES = R.hdr.GENES;
async function evaluate(variants, win, seeds, extra = {}) {
  const agents = variants.map(v => ({ squad: v.squad, genes: v.genes, style: v.style || 'v', key: v.key }));
  const ruleByKey = {}, modsByKey = {};
  for (const v of variants) { if (v.rules) ruleByKey[v.key] = v.rules; if (v.mods) modsByKey[v.key] = v.mods; }
  const res = await lab.all(seeds.map(seed => ({ mode: 'fixed', seed, agents, from: win.from, to: win.to, ruleByKey, modsByKey, cfg: { MAX_TRACKED: 1e9 }, ...extra })));
  const out = new Map(variants.map(v => [v.key, { pnl: [], closed: [], wins: [], fees: [], trades: [], fails: 0 }]));
  for (const r of res) {
    const byKey = new Map(r.agents.map(a => [a.key, a]));
    for (const v of variants) { const a = byKey.get(v.key), o = out.get(v.key); o.pnl.push(a.pnl); o.closed.push(a.closed); o.wins.push(a.wins); o.fees.push(a.fees); }
    for (const t of r.trades) { const o = out.get(t[1]); if (!o) continue; if (t[4] === 'FAIL') o.fails++; else o.trades.push(t); }
  }
  const stat = new Map();
  for (const [k, o] of out) {
    const ret = clusterBoot(o.trades, t => t[6], t => t[3], 1000);
    stat.set(k, { pnl: mean(o.pnl), pnlSd: stdev(o.pnl), pnlMin: Math.min(...o.pnl), pnlMax: Math.max(...o.pnl), n: mean(o.closed), wr: sum(o.closed) ? sum(o.wins) / sum(o.closed) : 0,
      fees: mean(o.fees), fails: o.fails / seeds.length, ret: ret.mean, retLo: ret.lo, retHi: ret.hi, clusters: ret.clusters, nPooled: ret.n });
  }
  return stat;
}
const both = async (variants, extra) => { const tr = await evaluate(variants, TRAIN, TRAIN_SEEDS, extra), te = await evaluate(variants, TEST, TEST_SEEDS, extra); return { tr, te }; };
const fmt = s => `${f3(s.pnl).padStart(7)} (${s.pnlMin.toFixed(2)}..${s.pnlMax.toFixed(2)}) n${s.n.toFixed(0).padStart(3)} w${Math.round(s.wr * 100).toString().padStart(3)}% r${s.n ? pct(s.ret).padStart(7) : '    n/a'}${Number.isFinite(s.retLo) ? ` [${pct(s.retLo, 0)},${pct(s.retHi, 0)}]` : ''}`;
function table(title, rows) { // rows: [{id, tr, te}]
  say(`\n${title}\n${'id'.padEnd(46)} ${'TRAIN pnl (seed range) n win ret/trade'.padEnd(58)} TEST`);
  for (const r of rows) say(`${r.id.padEnd(46)} ${fmt(r.tr)}  |  ${fmt(r.te)}`);
}
const compact = s => ({ pnl: +s.pnl.toFixed(4), sd: +s.pnlSd.toFixed(4), min: +s.pnlMin.toFixed(3), max: +s.pnlMax.toFixed(3), n: +s.n.toFixed(2), wr: +s.wr.toFixed(3), ret: +s.ret.toFixed(4), lo: +(s.retLo ?? NaN).toFixed(4), hi: +(s.retHi ?? NaN).toFixed(4), fails: +s.fails.toFixed(2), clusters: s.clusters, nPooled: s.nPooled });
function permP(trainVals, testVals, topK, B = 5000, seed = 3) { // does picking the train-top-K beat random picks on test?
  const idx = trainVals.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, topK).map(x => x[1]);
  const obs = mean(idx.map(i => testVals[i])), rng = makeRng(seed); let ge = 0; const t = [...testVals];
  for (let b = 0; b < B; b++) { for (let i = t.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [t[i], t[j]] = [t[j], t[i]]; } let m = 0; for (let i = 0; i < topK; i++) m += t[i]; if (m / topK >= obs) ge++; }
  return { obs, popMean: mean(testVals), p: (ge + 1) / (B + 1) };
}

// Pass criteria, fixed before any result was looked at. A candidate is only worth shipping if it is selected on train
// (beats its own base archetype with enough trades), beats the base on test too, and on test its mean return per trade is
// positive with the 95% interval (resampled by coin) above zero over at least 30 distinct coins.
function verdictOf(selected, dTr, dTe, te) {
  if (!selected) return 'not selected on train';
  if (!(dTe > 0)) return 'does not hold out of sample';
  if (te.clusters >= 30 && te.retLo > 0) return 'PASSES SCREEN';
  return te.clusters < 30 ? 'better on test but too few trades to say' : 'better on test but not distinguishable from zero';
}
const archKey = (squad, style) => `${squad}:${style}`;
const archBy = {}; for (const a of ARCH) archBy[a.key] = a;
const base = k => ({ key: k, squad: archBy[k].squad, genes: archBy[k].genes, style: archBy[k].style });

say(`recording ${REC}\n  ${R.ticks.length} ticks, ${(lenS / 60).toFixed(1)} min; split at ${(SPLIT / 60).toFixed(1)} min (train ${(SPLIT / 60).toFixed(1)} min, test ${((lenS - SPLIT) / 60).toFixed(1)} min); ${NS} landing seeds per window (train seeds ${TRAIN_SEEDS[0]}.., test seeds ${TEST_SEEDS[0]}..)`);

// ------------------------------------------------------------------ stage: baseline (the 6 current archetypes)
let baseStat = null;
if (['all', 'baseline', 'cands', 'nudge'].includes(STAGE)) {
  const vs = ARCH.map(a => base(a.key));
  baseStat = await both(vs);
  ledger('baseline', vs.length, 'the 6 current archetypes');
  table('BASELINE: the 6 current archetypes (learning on, no evolution)', vs.map(v => ({ id: v.key, tr: baseStat.tr.get(v.key), te: baseStat.te.get(v.key) })));
  const tot = w => sum(vs.map(v => baseStat[w].get(v.key).pnl));
  say(`all six together: train ${f3(tot('tr'))} SOL, test ${f3(tot('te'))} SOL (the no-trade benchmark is 0)`);
  results.stages.baseline = vs.map(v => ({ id: v.key, tr: compact(baseStat.tr.get(v.key)), te: compact(baseStat.te.get(v.key)) }));
  // where does the money go? Engine cost ledger summed per squad over the whole recording (seed 1, archetypes only)
  const cr = await lab.all([{ mode: 'fixed', seed: 1, agents: ARCH, cfg: { MAX_TRACKED: 1e9 } }]);
  say('\nCOST LEDGER, whole recording, seed 1 (SOL): net pnl | DEX fees | network+priority+tip fees | failed-tx fees | account rent | (price impact, drift vs decision price: already inside the fills)');
  const cl = {};
  for (const a of cr[0].agents) { const c = cl[a.squad] ||= { pnl: 0, dex: 0, tx: 0, failed: 0, acct: 0, impact: 0, drift: 0, landed: 0, failedN: 0, expired: 0, closed: 0 }; c.pnl += a.pnl; c.dex += a.cost.dex; c.tx += a.cost.base + a.cost.pri + a.cost.tip - 0; c.failed += a.cost.failed; c.acct += a.cost.accounts; c.impact += a.cost.impact; c.drift += a.cost.drift; c.landed += a.cost.landed; c.failedN += a.cost.failedN; c.expired += a.cost.expired; c.closed += a.closed; }
  for (const [sq, c] of Object.entries(cl)) say(`  ${sq.padEnd(9)} net ${f3(c.pnl)} | dex ${c.dex.toFixed(3)} | tx ${c.tx.toFixed(3)} (of which failed ${c.failed.toFixed(3)}) | rent ${c.acct.toFixed(3)} | impact ${c.impact.toFixed(3)} drift ${c.drift.toFixed(3)} | ${c.landed} landed, ${c.failedN} failed on slippage, ${c.expired} never landed, ${c.closed} closed`);
  results.stages.costs = cl;
}

// ------------------------------------------------------------------ stage: pre-registered candidates (the five ideas + entry rules)
if (['all', 'cands'].includes(STAGE)) {
  const cands = []; // {id, group, baseKey, rules?, mods?, genes?}
  const add = (group, baseKey, id, o = {}) => cands.push({ group, baseKey, id: `${group} ${baseKey.split(':')[1]} ${id}`, key: `C${cands.length}`, ...o });
  const FIN = ['FINAL:Bond runner', 'FINAL:Through migration'], NEWK = ['NEW:Sniper', 'NEW:Momentum'], MIG = ['MIGRATED:Fresh momentum', 'MIGRATED:Dip buyer'];
  // (1) Final Stretch: enter only at market cap >= X SOL
  for (const b of FIN) for (const m of [160, 200, 250]) add('1-FS-mcap', b, `mcap>=${m}`, { rules: [{ name: 'minMcapSol', min: m }] });
  // (2) New Pairs: any entry rule on top of the genome
  const nr = [['stillUp5>0', { name: 'stillUp', win: 5, min: 0 }], ['stillUp10>1%', { name: 'stillUp', win: 10, min: 0.01 }], ['noChase5<5%', { name: 'noChase', win: 5, max: 0.05 }], ['noChase5<10%', { name: 'noChase', win: 5, max: 0.10 }],
    ['flow10>=0.3', { name: 'flowNow', win: 10, min: 0.3 }], ['flow10>=1', { name: 'flowNow', win: 10, min: 1 }], ['depth>=35', { name: 'minDepth', min: 35 }], ['depth>=45', { name: 'minDepth', min: 45 }],
    ['seen>=10s', { name: 'minSeen', s: 10 }], ['seen>=20s', { name: 'minSeen', s: 20 }], ['impact<3%', { name: 'maxImpact', max: 0.03 }], ['impact<5%', { name: 'maxImpact', max: 0.05 }],
    ['calm30<10%', { name: 'calm', max: 0.10 }], ['calm30<20%', { name: 'calm', max: 0.20 }]];
  for (const b of NEWK) for (const [id, r] of nr) add('2-NP-rule', b, id, { rules: [r] });
  // (3) Migrated: wider or no early stop, grace period without a stop, later entry
  for (const b of MIG) {
    for (const m of [1.5, 2, 3]) add('3-MG-stop', b, `stop x${m}`, { mods: { stopMult: m } });
    add('3-MG-stop', b, 'no stop', { mods: { stopMult: 100 } });
    for (const s of [30, 60, 120]) add('3-MG-stop', b, `no stop first ${s}s`, { mods: { stopGrace: { s } } });
    for (const s of [60, 120, 300]) add('3-MG-entry', b, `age>=${s}s after graduation`, { rules: [{ name: 'minAgeS', s }] });
  }
  // (4) escalating slippage tolerance on protective sells (all six archetypes)
  for (const b of ARCH.map(a => a.key)) {
    add('4-sellTol', b, 'escalate x(1+fails) cap90%', { mods: { sellTol: { mode: 'escalate', k: 1, cap: 0.9 } } });
    add('4-sellTol', b, 'escalate x(1+2*fails) cap90%', { mods: { sellTol: { mode: 'escalate', k: 2, cap: 0.9 } } });
    add('4-sellTol', b, 'stop sells tol 50%', { mods: { sellTol: { mode: 'wide', cap: 0.5 } } });
    add('4-sellTol', b, 'stop sells tol 90%', { mods: { sellTol: { mode: 'wide', cap: 0.9 } } });
  }
  // (5) Final Stretch: exit before migration vs hold through it
  for (const b of FIN) for (const x of [0.95, 0.985, 1.02]) if (Math.abs(archBy[b].genes.exitProgress - x) > 1e-9) add('5-FS-migration', b, `exitProgress ${x}`, { genes: { ...archBy[b].genes, exitProgress: x } });
  const vs = cands.map(c => ({ key: c.key, squad: archBy[c.baseKey].squad, genes: c.genes || archBy[c.baseKey].genes, style: c.id, rules: c.rules, mods: c.mods }));
  const baseVs = ARCH.map(a => base(a.key));
  const { tr, te } = await both([...vs, ...baseVs]);
  ledger('cands', cands.length, 'pre-registered candidates: 5 ideas (market-cap floor, NP entry rules, MG stops/entry, sell-tolerance escalation, exit-vs-hold migration)');
  const rows = [];
  for (const c of cands) rows.push({ id: c.id, group: c.group, baseKey: c.baseKey, tr: tr.get(c.key), te: te.get(c.key) });
  let lastG = '';
  for (const g of [...new Set(cands.map(c => c.group))]) {
    table(`CANDIDATES ${g} (base archetype P&L: ${[...new Set(cands.filter(c => c.group === g).map(c => c.baseKey))].map(b => `${b.split(':')[1]} train ${f3(tr.get(b).pnl)} test ${f3(te.get(b).pnl)}`).join('; ')})`, rows.filter(r => r.group === g));
  }
  // selection by train only: candidate "improves" if train pnl beats its base; report what test did to those
  say('\nCANDIDATE VERDICTS (selection by TRAIN only: improvement over its own base archetype on train):');
  const verdicts = [];
  for (const r of rows) {
    const b = { tr: tr.get(r.baseKey), te: te.get(r.baseKey) };
    const dTr = r.tr.pnl - b.tr.pnl, dTe = r.te.pnl - b.te.pnl;
    const selected = dTr > 0 && r.tr.n >= 8;
    verdicts.push({ id: r.id, group: r.group, dTr, dTe, selected, trPnl: r.tr.pnl, tePnl: r.te.pnl, teN: r.te.n, teRet: r.te.ret, teLo: r.te.retLo, teHi: r.te.retHi, verdict: verdictOf(selected, dTr, dTe, r.te) });
  }
  const sel = verdicts.filter(v => v.selected);
  say(`  ${sel.length} of ${verdicts.length} candidates beat their base on train (with >= 8 trades per seed); of those, test improved over base for ${sel.filter(v => v.dTe > 0).length}`);
  for (const v of sel) say(`  ${v.id.padEnd(50)} train d ${f3(v.dTr)}  test d ${f3(v.dTe)}  test pnl ${f3(v.tePnl)} (n ${v.teN.toFixed(0)}, ret/trade ${pct(v.teRet)} [${pct(v.teLo, 0)},${pct(v.teHi, 0)}])  => ${v.verdict}`);
  say(`  verdict counts among the train-selected: ${Object.entries(sel.reduce((m, v) => (m[v.verdict] = (m[v.verdict] || 0) + 1, m), {})).map(([k, n]) => k + ' ' + n).join(', ') || 'none selected'}`);
  const allD = verdicts.map(v => v.dTe);
  say(`  for reference: the median test change over ALL ${verdicts.length} candidates is ${f3(median(allD))} SOL, ${allD.filter(x => x > 0).length} improved, ${allD.filter(x => x < 0).length} worsened`);
  say(`  rank correlation train change vs test change across all candidates: ${spearman(verdicts.map(v => v.dTr), verdicts.map(v => v.dTe)).toFixed(2)}`);
  results.stages.cands = { rows: rows.map(r => ({ id: r.id, group: r.group, baseKey: r.baseKey, tr: compact(r.tr), te: compact(r.te) })), verdicts };
}

// ------------------------------------------------------------------ stage: exit-neutral entry test
// Is there any edge in the ENTRY rules themselves? Strip the exits (no stop, no target, no trailing stop: time exit only) and
// measure the return per trade after every cost, for each archetype's entry and for a deliberately permissive entry
// ("buy almost anything that qualifies"), at several fixed holding times. No tuning: every variant is reported.
if (['all', 'entry'].includes(STAGE)) {
  const NEUTRAL = { tp: 50, trailArm: 50, trail: 0.45, sl: 0.45, sizePct: 0.08, maxOpen: 2, speed: 0.6, slip: 0.25 };
  const PERMISSIVE = {
    NEW: { maxAgeS: 600, minMcap: 25, maxMcap: 250, momWin: 10, mom: 0, inflow: 0.2, maxFromAth: 0.4 },
    FINAL: { pMin: 0.45, pMax: 0.995, momWin: 20, mom: 0, inflow: 0.5, maxFromAth: 0.35, exitProgress: 1.02 },
    MIGRATED: { maxAgeS: 5400, minLiq: 15, momWin: 20, mom: -0.1, inflow: -2, minFromAth: 0, maxFromAth: 0.7 },
  };
  const HOLD = { NEW: [30, 60, 120, 300], FINAL: [60, 180, 600], MIGRATED: [60, 300, 900] };
  const vs = [], meta = [];
  for (const squad of ['NEW', 'FINAL', 'MIGRATED']) {
    const entries = [...ARCH.filter(a => a.squad === squad).map(a => ({ name: a.style, genes: a.genes })), { name: 'permissive', genes: PERMISSIVE[squad] }];
    for (const e of entries) for (const H of HOLD[squad]) {
      const genes = { ...e.genes, ...NEUTRAL, maxHoldS: H, ...(squad === 'FINAL' ? { exitProgress: 1.02 } : {}) };
      const key = `X${vs.length}`; vs.push({ key, squad, genes, style: `${e.name} hold ${H}s`, mods: { stopMult: 100 } }); meta.push({ key, squad, entry: e.name, H });
    }
  }
  const extra = { genesRange: { NEW: { tp: [0.15, 100], trailArm: [0.1, 100] }, FINAL: { tp: [0.15, 100], trailArm: [0.1, 100], exitProgress: [0.9, 1.02] }, MIGRATED: { tp: [0.15, 100], trailArm: [0.1, 100] } } };
  const { tr, te } = await both(vs, extra);
  ledger('entry', vs.length, 'exit-neutral entry test: archetype and permissive entries x fixed holding times, time exit only');
  say('\nEXIT-NEUTRAL ENTRY TEST (no stop, no target; time exit only; every cost charged). Return per trade is the whole round trip.');
  const rowsE = meta.map(m => ({ id: `${m.squad} ${m.entry} hold ${m.H}s`, tr: tr.get(m.key), te: te.get(m.key) }));
  table('', rowsE);
  // whole-recording pooled view (no selection happens here, so pooling is fair): mean return per trade by entry type
  const pool = await evaluate(vs, { from: 0, to: undefined }, TRAIN_SEEDS.slice(0, Math.max(2, NS >> 1)), extra);
  say('  whole recording (train+test together), return per trade with 95% interval over distinct coins:');
  for (const m of meta) { const st = pool.get(m.key); say(`    ${(m.squad + ' ' + m.entry + ' hold ' + m.H + 's').padEnd(44)} n ${st.n.toFixed(0).padStart(4)} (${st.clusters} coins)  ${pct(st.ret).padStart(7)} [${pct(st.retLo, 1)}, ${pct(st.retHi, 1)}]  win ${Math.round(st.wr * 100)}%`); }
  results.stages.entry = meta.map(m => ({ ...m, tr: compact(tr.get(m.key)), te: compact(te.get(m.key)), all: compact(pool.get(m.key)) }));
}

// ------------------------------------------------------------------ stage: local nudges around each archetype
if (['all', 'nudge'].includes(STAGE)) {
  const vs = [], meta = [];
  for (const a of ARCH) for (const nu of nudges(GENES, a.squad, a.genes)) { const key = `N${vs.length}`; vs.push({ key, squad: a.squad, genes: { ...a.genes, [nu.gene]: nu.value }, style: `${a.style} ${nu.gene}${nu.dir > 0 ? '+' : '-'}` }); meta.push({ key, base: a.key, gene: nu.gene, dir: nu.dir, value: nu.value }); }
  const baseVs = ARCH.map(a => base(a.key));
  const { tr, te } = await both([...vs, ...baseVs]);
  ledger('nudge', vs.length, 'one-gene +/-25% (>= 8% of range) nudges around each archetype');
  say(`\nNUDGES: ${vs.length} single-gene variants of the 6 archetypes`);
  const nres = { groups: [] };
  for (const a of ARCH) {
    const ms = meta.filter(m => m.base === a.key), b = { tr: tr.get(a.key), te: te.get(a.key) };
    const dTr = ms.map(m => tr.get(m.key).pnl - b.tr.pnl), dTe = ms.map(m => te.get(m.key).pnl - b.te.pnl);
    const best = dTr.map((v, i) => [v, i]).sort((x, y) => y[0] - x[0]).slice(0, 3).map(x => x[1]);
    const p = permP(dTr, dTe, 3);
    say(`  ${a.key.padEnd(28)} base train ${f3(b.tr.pnl)} test ${f3(b.te.pnl)} | ${ms.length} nudges: rho(train d, test d) ${spearman(dTr, dTe).toFixed(2)}; train-best 3 -> mean test d ${f3(p.obs)} vs all-nudge mean ${f3(p.popMean)} (perm p ${p.p.toFixed(3)})`);
    for (const i of best) say(`      ${(ms[i].gene + (ms[i].dir > 0 ? '+' : '-') + ' -> ' + (+ms[i].value.toFixed(3))).padEnd(32)} train d ${f3(dTr[i])}  test d ${f3(dTe[i])}  (test pnl ${f3(te.get(ms[i].key).pnl)}, n ${te.get(ms[i].key).n.toFixed(0)})`);
    nres.groups.push({ base: a.key, rho: spearman(dTr, dTe), topK: p, best: best.map(i => ({ ...ms[i], dTr: dTr[i], dTe: dTe[i] })), nVariants: ms.length, baseTr: compact(b.tr), baseTe: compact(b.te) });
  }
  results.stages.nudge = nres;
}

// ------------------------------------------------------------------ stage: random genome search per squad
if (['all', 'search'].includes(STAGE)) {
  const N = Number(A.rs || 150), rng = makeRng(20261211);
  const vs = [];
  for (const squad of ['NEW', 'FINAL', 'MIGRATED']) for (let i = 0; i < N; i++) vs.push({ key: `R${squad[0]}${i}`, squad, genes: sampleGenome(GENES, squad, rng), style: 'random' });
  const baseVs = ARCH.map(a => base(a.key));
  const { tr, te } = await both([...vs, ...baseVs]);
  ledger('search', vs.length, `random genomes, ${N} per squad (uniform within the engine's gene ranges)`);
  say(`\nRANDOM GENOME SEARCH: ${N} random genomes per squad. Selection by train only (>= 8 trades per seed), test shown for the picks.`);
  const sres = [];
  for (const squad of ['NEW', 'FINAL', 'MIGRATED']) {
    const mine = vs.filter(v => v.squad === squad), s = v => ({ tr: tr.get(v.key), te: te.get(v.key) });
    const trV = mine.map(v => s(v).tr.pnl), teV = mine.map(v => s(v).te.pnl);
    const eligible = mine.filter(v => s(v).tr.n >= 8).sort((x, y) => s(y).tr.pnl - s(x).tr.pnl);
    const top = eligible.slice(0, 10), rho = spearman(trV, teV);
    const archs = ARCH.filter(a => a.squad === squad);
    // permutation test restricted to eligible genomes
    const el = mine.filter(v => s(v).tr.n >= 8), p = el.length >= 20 ? permP(el.map(v => s(v).tr.pnl), el.map(v => s(v).te.pnl), 10) : null;
    say(`  ${squad}: all ${mine.length} random genomes: mean train ${f3(mean(trV))}, mean test ${f3(mean(teV))}; share profitable train ${Math.round(100 * trV.filter(x => x > 0).length / trV.length)}%, test ${Math.round(100 * teV.filter(x => x > 0).length / teV.length)}%`);
    say(`     rank correlation train vs test pnl: ${rho.toFixed(2)}; eligible (>= 8 trades): ${eligible.length}`);
    say(`     train-top-10: train ${f3(mean(top.map(v => s(v).tr.pnl)))} -> test ${f3(mean(top.map(v => s(v).te.pnl)))} (random-pick test mean ${f3(mean(el.map(v => s(v).te.pnl)))}${p ? `, perm p ${p.p.toFixed(3)}` : ''}); picks profitable on test: ${top.filter(v => s(v).te.pnl > 0).length}/10`);
    for (const a of archs) say(`     archetype ${a.style.padEnd(18)} train ${f3(tr.get(a.key).pnl)} test ${f3(te.get(a.key).pnl)}`);
    sres.push({ squad, nTrials: mine.length, meanTrain: mean(trV), meanTest: mean(teV), rho, eligible: eligible.length, top10: top.map(v => ({ genes: v.genes, tr: compact(s(v).tr), te: compact(s(v).te) })), perm: p, shareProfitTrain: trV.filter(x => x > 0).length / trV.length, shareProfitTest: teV.filter(x => x > 0).length / teV.length });
  }
  results.stages.search = sres;
}

// ------------------------------------------------------------------ stage: pre-training by evolution in replay
if (['all', 'pretrain'].includes(STAGE)) {
  const REPS = Number(A.reps || 12), CFGS = [
    { id: 'evalMin10 x1 pass', evalMin: 10, epochs: 1 }, { id: 'evalMin3 x1 pass', evalMin: 3, epochs: 1 },
    { id: 'evalMin3 x3 passes', evalMin: 3, epochs: 3 }, { id: 'evalMin2 x6 passes', evalMin: 2, epochs: 6 },
  ];
  say(`\nPRE-TRAINING: evolution in replay on the train window (${(SPLIT / 60).toFixed(0)} min), then the surviving genomes are tested on the test window.`);
  say(`  ${REPS} independent replicates per configuration (each starts from its own boot population: 2 archetypes + 2 random genomes per squad); control = the same boot population, not pre-trained`);
  const popTest = async (genomesList, seeds) => { // fixed population, learning on, per replicate
    const tasks = [];
    genomesList.forEach((list, ri) => seeds.forEach(seed => tasks.push({ mode: 'fixed', seed, from: TEST.from, agents: list.map((g, i) => ({ squad: g.squad, genes: g.genes, style: g.style, key: `P${ri}_${i}` })), cfg: { MAX_TRACKED: 1e9 } })));
    const res = await lab.all(tasks);
    return genomesList.map((_, ri) => { const rs = res.filter((r, k) => Math.floor(k / seeds.length) === ri); return { pnl: mean(rs.map(r => sum(r.agents.map(a => a.pnl)))), perAgent: mean(rs.map(r => mean(r.agents.map(a => a.pnl)))), trades: mean(rs.map(r => r.trades.filter(t => t[4] !== 'FAIL').length)) }; });
  };
  const evolveTest = async (genomesList, seeds) => { // live-like: evolution continues on the test window
    const tasks = [];
    genomesList.forEach((list, ri) => seeds.forEach(seed => tasks.push({ mode: 'evolve', seed, from: TEST.from, agents: list.map((g, i) => ({ squad: g.squad, genes: g.genes, style: g.style, key: `E${ri}_${i}` })) })));
    const res = await lab.all(tasks);
    return genomesList.map((_, ri) => { const rs = res.filter((r, k) => Math.floor(k / seeds.length) === ri); return mean(rs.map(r => sum(r.agents.map(a => a.pnl)) + r.deadAgg.pnl)); });
  };
  const sSeeds = TEST_SEEDS.slice(0, 4), pres = [];
  // boot populations (one per replicate) via a zero-length run
  const boots = await lab.all(Array.from({ length: REPS }, (_, r) => ({ mode: 'evolve', seed: 1000 + r, from: 0, to: 0 })));
  const bootPops = boots.map(b => b.boot);
  const ctrlFixed = await popTest(bootPops, sSeeds), ctrlEvo = await evolveTest(bootPops, sSeeds);
  say(`  CONTROL (boot population, test window): fixed-population total pnl ${f3(mean(ctrlFixed.map(x => x.pnl)))} SOL (sd across replicates ${stdev(ctrlFixed.map(x => x.pnl)).toFixed(2)}); with live-like evolution ${f3(mean(ctrlEvo))} SOL`);
  for (const c of CFGS) {
    // chain of epochs per replicate; the pass count multiplies the evolution the population sees
    let pops = bootPops, final = null;
    for (let e = 0; e < c.epochs; e++) {
      const res = await lab.all(pops.map((list, r) => ({ mode: 'evolve', seed: 2000 + r * 10 + e, from: 0, to: SPLIT, cfg: { EVAL_MIN: c.evalMin }, agents: list.map((g, i) => ({ squad: g.squad, genes: g.genes, style: g.style, key: `T${r}_${e}_${i}` })) })));
      pops = res.map(r => r.agents.map(a => ({ squad: a.squad, genes: a.genes, style: a.style })));
      final = res;
    }
    const trainPnl = final.map(r => sum(r.agents.map(a => a.pnl)) + r.deadAgg.pnl);
    const fx = await popTest(pops, sSeeds), ev = await evolveTest(pops, sSeeds);
    const d = fx.map((x, i) => x.pnl - ctrlFixed[i].pnl), dE = ev.map((x, i) => x - ctrlEvo[i]);
    const se = x => stdev(x) / Math.sqrt(x.length);
    say(`  ${c.id.padEnd(22)} train-window pnl of the evolving pop ${f3(mean(trainPnl))}; TEST fixed pop ${f3(mean(fx.map(x => x.pnl)))} vs control ${f3(mean(ctrlFixed.map(x => x.pnl)))}: diff ${f3(mean(d))} +/- ${se(d).toFixed(2)} (paired over ${REPS}); better in ${d.filter(x => x > 0).length}/${REPS}`);
    say(`  ${' '.repeat(22)} TEST with live-like evolution ${f3(mean(ev))} vs control ${f3(mean(ctrlEvo))}: diff ${f3(mean(dE))} +/- ${se(dE).toFixed(2)}; better in ${dE.filter(x => x > 0).length}/${REPS}`);
    pres.push({ cfg: c, trainPnl: mean(trainPnl), testFixed: mean(fx.map(x => x.pnl)), ctrlFixed: mean(ctrlFixed.map(x => x.pnl)), diffFixed: mean(d), seFixed: se(d), winsFixed: d.filter(x => x > 0).length, testEvo: mean(ev), ctrlEvo: mean(ctrlEvo), diffEvo: mean(dE), seEvo: se(dE), winsEvo: dE.filter(x => x > 0).length, reps: REPS, trades: mean(fx.map(x => x.trades)), pops: A.keep ? pops : undefined });
  }
  ledger('pretrain', CFGS.length * REPS, `pre-training replicates: ${CFGS.length} configurations x ${REPS} independent populations`);
  results.stages.pretrain = pres;
}

// ------------------------------------------------------------------ ledger
const total = sum(results.ledger.map(l => l.n));
say(`\nTRIAL LEDGER (every configuration evaluated on the train window; each also looked at on test):`);
for (const l of results.ledger) say(`  ${l.stage.padEnd(10)} ${String(l.n).padStart(5)}  ${l.desc}`);
say(`  total ${total}`);
results.totalTrials = total;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(results));
say(`results written to ${OUT}`);
lab.close();
