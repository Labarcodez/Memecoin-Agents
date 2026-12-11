// Turns an arena snapshot (arena-snapshot.json, or the live /state) into CSV files for the results dashboard.
// Usage: node export-report.mjs [snapshot.json] [out-dir]
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2] || 'arena-snapshot.json';
const out = process.argv[3] || 'report';
const s = JSON.parse(fs.readFileSync(src, 'utf8'));
fs.mkdirSync(out, { recursive: true });

const iso = t => (t ? new Date(t).toISOString().replace(/\.\d+Z$/, 'Z') : '');
const n = (x, d = 4) => (Number.isFinite(x) ? Number(x.toFixed(d)) : '');
const cell = v => { const x = v === undefined || v === null ? '' : String(v); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
function csv(file, cols, rows) {
  fs.writeFileSync(path.join(out, file), [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\n') + '\n');
  console.log(file, rows.length, 'rows');
}
const label = k => s.squads[k].label;

const agents = [...s.agents.map(a => ({ ...a, status: 'alive' })), ...s.graveyard.map(a => ({ ...a, status: 'terminated' }))];
csv('agents.csv',
  ['agent', 'squad', 'status', 'generation', 'style', 'parents', 'capital_sol', 'equity_sol', 'pnl_sol', 'roi_pct', 'max_drawdown_pct', 'closed_trades', 'wins', 'losses', 'win_rate_pct', 'crowns', 'born_utc', 'died_utc', 'lifetime_min', 'cause', 'take_profit_pct', 'stop_loss_pct', 'position_size_pct', 'max_open'],
  agents.sort((a, b) => b.pnl - a.pnl).map(a => ({
    agent: a.name, squad: label(a.squad), status: a.status, generation: a.gen, style: a.style, parents: a.parents.join(' x '),
    capital_sol: n(a.capital), equity_sol: n(a.equity), pnl_sol: n(a.pnl), roi_pct: n(a.roi * 100, 2), max_drawdown_pct: n(a.maxDD * 100, 1),
    closed_trades: a.closed, wins: a.wins, losses: a.losses, win_rate_pct: a.closed ? n((a.wins / a.closed) * 100, 1) : '',
    crowns: a.crowns, born_utc: iso(a.bornAt), died_utc: iso(a.diedAt), lifetime_min: n(((a.diedAt || s.now) - a.bornAt) / 60e3, 1), cause: a.cause || '',
    take_profit_pct: n(a.genes.tp * 100, 0), stop_loss_pct: n(a.genes.sl * 100, 0), position_size_pct: n(a.genes.sizePct * 100, 1), max_open: a.genes.maxOpen,
  })));
csv('trades.csv', ['trade', 'time_utc', 'agent', 'squad', 'side', 'token', 'sol', 'mcap_sol', 'venue', 'reason', 'pnl_sol', 'return_pct'],
  s.trades.map((t, i) => ({ trade: i + 1, time_utc: iso(t.t), agent: t.agent, squad: label(t.squad), side: t.side, token: t.sym, sol: t.sol, mcap_sol: t.mcap, venue: t.venue === 'amm' ? 'PumpSwap' : 'bonding curve', reason: t.reason, pnl_sol: t.pnl ?? '', return_pct: t.ret === undefined ? '' : n(t.ret * 100, 1) })));
csv('pnl_curve.csv', ['time_utc', 'total_pnl_sol'], s.totalHist.map(([t, v]) => ({ time_utc: iso(t), total_pnl_sol: v })));
csv('events.csv', ['event', 'time_utc', 'type', 'squad', 'agent', 'text'],
  s.events.filter(e => e.type !== 'info' || /graduated/.test(e.text)).map((e, i) => ({ event: i + 1, time_utc: iso(e.t), type: e.type, squad: e.squad ? label(e.squad) : '', agent: e.agent || '', text: e.text })));
csv('run.csv', ['setting', 'value'], [
  ['started_utc', iso(s.startedAt)], ['ended_utc', iso(s.now)], ['run_minutes', n((s.now - s.startedAt) / 60e3, 1)],
  ['start_capital_sol', s.cfg.START_SOL], ['agents_per_squad', s.cfg.AGENTS_PER_SQUAD], ['evaluation_every_min', s.cfg.EVAL_MIN],
  ['evaluations_run', s.evalCount], ['kill_drawdown_pct', s.cfg.KILL_DRAWDOWN * 100], ['champion_reward_sol', s.cfg.REWARD_SOL],
  ['curve_fee_pct', s.cfg.CURVE_FEE * 100], ['pumpswap_fee_pct', s.cfg.AMM_FEE * 100], ['tx_cost_sol', s.cfg.TX_COST], ['sol_usd', n(s.solUsd, 2)],
  ['tokens_discovered', s.market.discovered], ['graduations_seen', s.market.graduations], ['market_ticks', s.market.ticks],
].map(([setting, value]) => ({ setting, value })));
