// Exact integer replay of the on-chain formulas against the fixtures. Prints the verification table.
import fs from 'node:fs';
const F = JSON.parse(fs.readFileSync('/home/claude/work/mayhem/tests/fixtures-mayhem.json', 'utf8'));
const B = x => BigInt(x), cdiv = (a, b) => (a + b - 1n) / b, abs = x => (x < 0n ? -x : x);
const rows = {};
const add = (k, errUnits, rel) => { const r = rows[k] ||= { n: 0, maxAbs: 0n, maxRel: 0, exact: 0 }; r.n++; if (abs(errUnits) > r.maxAbs) r.maxAbs = abs(errUnits); if (rel > r.maxRel) r.maxRel = rel; if (errUnits === 0n) r.exact++; };
for (const c of F.curve) {
  const vS = B(c.pre.vSol), vT = B(c.pre.vTok), sol = B(c.sol), tok = B(c.tok), tag = `${c.mayhem ? 'mayhem' : 'normal'} curve ${c.side}${c.mayhemAgentTrade ? ' (agent)' : ''}`;
  if (c.side === 'buy') {
    if (c.ix === 'buy_exact_quote_in') { const out = (sol - 1n) * vT / (vS + sol - 1n); add(tag + ' tokens out', out - tok, Math.abs(Number(out - tok)) / Number(tok)); }
    else { const need = cdiv(tok * vS, vT - tok); add(tag + ' SOL in', need - sol, Math.abs(Number(need - sol)) / Number(sol)); }
  } else { const out = tok * vS / (vT + tok); add(tag + ' SOL out', out - sol, Math.abs(Number(out - sol)) / Number(sol)); }
  if (B(c.fee) > 0n) { const f = cdiv(sol * B(c.feeBps), 10000n), cf = cdiv(sol * B(c.creatorFeeBps), 10000n); add(tag + ' fee (protocol+creator)', f + cf - B(c.fee) - B(c.creatorFee), 0); }
}
for (const p of F.pool) {
  const Bs = B(p.pre.base), Q = B(p.pre.quote), V = B(p.pre.vQuote), base = B(p.base), q = B(p.quoteAmount), tag = `${p.mayhem ? 'mayhem' : 'normal'} pool ${p.side}`;
  const eff = Q + V;
  const bps = B(p.lpBps) + B(p.protoBps) + B(p.creatorBps), exactIn = p.side === 'buy' && /exact_quote_in/.test(p.ix);
  if (exactIn) { // spend is the gross amount (fees inside it): net = spend / (1 + bps), then constant product on the net
    const spend = q, net = spend * 10000n / (10000n + bps), m = e => Bs * net / (e + net);
    const e1 = m(eff) - base, e0 = m(Q) - base;
    add(tag + ' exact-in: tokens out (effective = vault + vQuote)', e1, Math.abs(Number(e1)) / Number(base));
    add(tag + ' exact-in: tokens out (vault only, old engine)', e0, Math.abs(Number(e0)) / Number(base));
  } else {
    const model = x => p.side === 'buy' ? cdiv(x * base, Bs - base) : x * base / (Bs + base);
    const e1 = model(eff) - q, e0 = model(Q) - q;
    add(tag + ' quote (effective = vault + vQuote)', e1, Math.abs(Number(e1)) / Number(q));
    add(tag + ' quote (vault only, old engine)', e0, Math.abs(Number(e0)) / Number(q));
    const fees = cdiv(q * B(p.lpBps), 10000n) + cdiv(q * B(p.protoBps), 10000n) + cdiv(q * B(p.creatorBps), 10000n), user = p.side === 'buy' ? q + fees : q - fees;
    add(tag + ' user amount after fees', user - B(p.userAmount), 0);
  }
}
console.log('| case | n | exact | max abs error (lamports or 1e-6 tok) | max rel error |');
console.log('|---|---|---|---|---|');
for (const [k, r] of Object.entries(rows).sort()) console.log(`| ${k} | ${r.n} | ${r.exact} | ${r.maxAbs} | ${r.maxRel ? r.maxRel.toExponential(1) : '-'} |`);
