#!/usr/bin/env node
/*
 * J.A.R.V.I.S. Memecoin Arena: evolutionary PAPER-trading of Solana memecoins.
 *
 * No wallet, no keys, no real orders: every fill is simulated against live on-chain reserves.
 *
 * Three squads of agents trade in parallel:
 *   NEW      "New Pairs"     fresh pump.fun launches on the bonding curve
 *   FINAL    "Final Stretch" bonding curves close to graduating
 *   MIGRATED "Migrated"      tokens that just graduated to PumpSwap
 *
 * Risk:   each agent's genome sets its stop-loss, trailing stop, max hold, position size and max
 *         open positions. An agent that loses KILL_DRAWDOWN of its capital is terminated at once.
 * Reward: at every evaluation, the best agent in each squad (positive score, at least one closed
 *         trade) gets REWARD_SOL more capital and breeds the replacements. The worst agent
 *         (negative score, at least MIN_TRADES_TO_JUDGE trades) is terminated, as is any agent that
 *         sat idle for IDLE_EVALS evaluations. Replacements are mutated crossovers of the squad's
 *         best agents; 20% of the time a fresh random genome is added to the squad instead.
 *
 * Ladder (17 Dec 2026): untested seats per squad (SLOTS: Final Stretch 15, New Pairs 4, Migrated 4); exams at MIN_TRADES_TO_JUDGE=15 trades and TIER2_TRADES=60 trades
 *         (ahead, ahead without the best trade, and for the second exam t >= EXAM2_MIN_T); early kill at EARLY_KILL_DD / EARLY_KILL_T. See README.
 *
 * Data: GeckoTerminal for discovery (new pools, most active pools), Solana RPC getMultipleAccounts
 *       for live bonding-curve and PumpSwap reserves every tick, DexScreener for looking up the pool
 *       after a graduation, Jupiter for the SOL/USD price shown on the dashboard.
 *
 * Fills: decisions made on tick N fill on tick N+1 at the reserves seen then (latency + gap risk),
 *        exact constant-product math with your own price impact, plus fees and a per-transaction cost.
 *
 * Run:   node arena.mjs            (Node 20+; no npm packages needed)
 *        open http://127.0.0.1:8787 for the live dashboard
 * Options (environment variables): START_SOL=10 AGENTS_PER_SQUAD=4 TICK_MS=1500 EVAL_MIN=10
 *        KILL_DRAWDOWN=0.4 REWARD_SOL=2 RUN_MIN=0 (0 = run until stopped) PORT=8787
 *        RPC_URL=https://api.mainnet-beta.solana.com (a private RPC such as Helius is faster)
 *        FRESH=1 to ignore saved state and start a new population
 */
// @node-begin  (platform layer: the browser build swaps this block for its own)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ENV = process.env;
const IN_BROWSER = false;
const DEFAULT_RPC = 'https://api.mainnet-beta.solana.com,https://solana-rpc.publicnode.com';
const DEFAULT_STATE_FILE = () => path.join(DIR, 'arena-state.json');
const fromB64 = s => Buffer.from(s, 'base64');
const archivePath = () => (CFG.STATE_FILE ? path.join(path.dirname(CFG.STATE_FILE), 'arena-archive.ndjson') : '');
const store = {
  // The state file, or when it is there but damaged, the newest readable rotating backup (.bak1 is at most ~30 min older). A missing file is a deliberate fresh start.
  load: () => {
    if (!fs.existsSync(CFG.STATE_FILE)) return null; // deleting the state file is how a person starts over: a backup must not bring it back
    for (const f of [CFG.STATE_FILE, CFG.STATE_FILE + '.bak1', CFG.STATE_FILE + '.bak2', CFG.STATE_FILE + '.bak3']) {
      try { if (!fs.existsSync(f)) continue; const raw = fs.readFileSync(f, 'utf8'); const d = JSON.parse(raw); if (d && Array.isArray(d.agents)) { if (f !== CFG.STATE_FILE) console.error('state file unreadable; restored from ' + path.basename(f)); return raw; } } catch {}
    }
    return null;
  },
  save: json => {
    const f = CFG.STATE_FILE;
    try { // keep up to three older copies, spaced at least 30 minutes apart
      const b1 = f + '.bak1';
      if (fs.existsSync(f) && (!fs.existsSync(b1) || Date.now() - fs.statSync(b1).mtimeMs > 30 * 60e3)) {
        if (fs.existsSync(f + '.bak2')) fs.copyFileSync(f + '.bak2', f + '.bak3');
        if (fs.existsSync(b1)) fs.copyFileSync(b1, f + '.bak2');
        fs.copyFileSync(f, b1);
      }
    } catch {}
    fs.writeFileSync(f + '.tmp', json); fs.renameSync(f + '.tmp', f);
  },
  // Append-only history: every closed trade, dead agent and event, one JSON object per line. Nothing in the engine trims it; it rotates at 64 MB (5 files kept).
  archive: rows => {
    const f = archivePath(); if (!f) return;
    try {
      if (fs.existsSync(f) && fs.statSync(f).size > 64e6) { for (let i = 4; i >= 1; i--) if (fs.existsSync(f + '.' + i)) fs.renameSync(f + '.' + i, f + '.' + (i + 1)); fs.renameSync(f, f + '.1'); }
      fs.appendFileSync(f, rows.join('\n') + '\n');
    } catch (e) { stats.lastError = 'archive: ' + e.message; }
  },
  final: snap => { try { fs.writeFileSync(path.join(DIR, 'arena-snapshot.json'), JSON.stringify(snap)); } catch {} },
  exit: () => setTimeout(() => process.exit(0), 300),
};
// @node-end
const num = (k, d) => (ENV[k] !== undefined && ENV[k] !== '' && ENV[k] !== null ? Number(ENV[k]) : d);
const CFG = {
  START_SOL: num('START_SOL', 10),
  AGENTS_PER_SQUAD: num('AGENTS_PER_SQUAD', 4),
  TICK_MS: num('TICK_MS', 1500),
  EVAL_MIN: num('EVAL_MIN', 10),
  KILL_DRAWDOWN: num('KILL_DRAWDOWN', 0.4),
  REWARD_SOL: num('REWARD_SOL', 2),
  MIN_TRADES_TO_JUDGE: num('MIN_TRADES_TO_JUDGE', 15), // first exam (tier 0 -> 1): closed trades needed (was 3 until 17 Dec 2026: a 3-trade exam promotes losers about as often as winners)
  SKIP_MAYHEM: num('SKIP_MAYHEM', 1) !== 0, // never open a position in a pump.fun mayhem-mode coin (set SKIP_MAYHEM=0 to trade them again); an open position can still be sold
  // ---- LIVE TIER (tier 3). Shadow only in this build: no real order is ever sent. Every limit below is a hard cap, not a suggestion.
  LIVE_GATE_TRADES: num('LIVE_GATE_TRADES', 30), // a tier-2 agent needs this many trades at tier 2 before it can be copied into the live tier
  LIVE_GATE_T: num('LIVE_GATE_T', 1.28), // ...and a t-statistic of its per-trade returns at least this high (about 90% one-sided), still ahead without its best trade
  LIVE_MAX_AGENTS: num('LIVE_MAX_AGENTS', 3), // live slots; each gets an equal share of the allocatable balance
  LIVE_SHADOW_SOL: num('LIVE_SHADOW_SOL', 10), // starting balance of a manual (no wallet address) shadow ledger
  LIVE_RESERVE_SOL: num('LIVE_RESERVE_SOL', 0.05), // never allocated: keeps fees and account rent payable
  LIVE_ALLOC_FRAC: num('LIVE_ALLOC_FRAC', 0.8), // share of (balance - reserve) handed to agents; the rest stays in the wallet
  LIVE_MAX_TRADE_PCT: num('LIVE_MAX_TRADE_PCT', 0.04), // one order may use at most this share of the live balance...
  LIVE_MAX_TRADE_SOL: num('LIVE_MAX_TRADE_SOL', 0.5), // ...and never more than this many SOL
  LIVE_MAX_EXPOSURE: num('LIVE_MAX_EXPOSURE', 0.6), // all open live positions together, as a share of the live balance
  LIVE_AGENT_KILL: num('LIVE_AGENT_KILL', 0.25), // a live agent that loses this much of its allocation is retired at once
  LIVE_REVIEW_TRADES: num('LIVE_REVIEW_TRADES', 10), // after this many live trades an agent with negative live P&L is retired
  LIVE_DAY_LOSS: num('LIVE_DAY_LOSS', 0.08), // lose this share of the balance within 24 h and new entries stop until the day is over
  LIVE_MAX_DD: num('LIVE_MAX_DD', 0.2), // lose this share from the peak: everything is sold and the tier stays halted until you resume it
  LIVE_FAIL_RATE: num('LIVE_FAIL_RATE', 0.5), // half of the last 20 orders failing halts entries for 15 minutes
  LIVE_BAL_MS: num('LIVE_BAL_MS', 30000), // how often the wallet's on-chain balance is read (read-only)
  // ---- SQUAD FOCUS (17 Dec 2026). The bottom rung (untested, tier 0) is refilled per squad: each agent that moves up or is shut down is replaced by a newcomer
  // until the squad holds SLOTS[squad] untested agents. Data from 152 h: New Pairs and Migrated lost money on every trade, Final Stretch lost the least, so FS keeps 15 slots and NP/MG 4.
  SLOTS: { FINAL: num('SLOTS_FINAL', 15), NEW: num('SLOTS_NEW', 4), MIGRATED: num('SLOTS_MIGRATED', 4) },
  // Cap on living agents per squad on all rungs together (each holds START_SOL, so this caps the capital a squad can have): the refill stops here. NP and MG tier-1/2 agents
  // keep their seats but the squad never grows past its cap. A squad that is already over the cap (an older save) is not refilled until it falls under it.
  SQUAD_CAP: { FINAL: num('SQUAD_MAX_FINAL', 60), NEW: num('SQUAD_MAX_NEW', 12), MIGRATED: num('SQUAD_MAX_MIGRATED', 12) },
  // Legacy single-number mode: UNTESTED_TARGET=n gives every squad n slots and lifts the per-squad caps (SQUAD_MAX then applies to all). null = use SLOTS and SQUAD_CAP.
  UNTESTED_TARGET: num('UNTESTED_TARGET', null),
  SQUAD_MAX: num('SQUAD_MAX', 60), // living agents per squad on all rungs together (an upper bound for every squad; the per-squad SQUAD_CAP can only lower it)
  // ---- EXAMS (17 Dec 2026). Per-trade SD is about 36%, so 3 and 12 trades promoted losers about as often as winners.
  TIER2_TRADES: num('TIER2_TRADES', 60), // second exam (tier 1 -> 2): closed trades at tier 1 needed
  EXAM1_WITHOUT_BEST: num('EXAM1_WITHOUT_BEST', 1) !== 0, // first exam: realized P&L minus the single best trade must still be positive (it was not required before 17 Dec 2026)
  EXAM2_WITHOUT_BEST: num('EXAM2_WITHOUT_BEST', 1) !== 0, // second exam: the same
  EXAM2_MIN_T: num('EXAM2_MIN_T', 1.0), // second exam: t-statistic of the per-trade returns (net of all costs) over the trades at this tier must be at least this (a non-finite value such as -Infinity switches the test off)
  // Early kill, tiers 0 and 1 only (tier 2 keeps the 40% line and the live gate): a clearly losing agent is not carried to its exam.
  EARLY_KILL_DD: num('EARLY_KILL_DD', 0.25), // shut down at once when equity is this share below capital (0 = off). KILL_DRAWDOWN (40%) stays for every tier
  EARLY_KILL_T: num('EARLY_KILL_T', -1.5), // ...or when, after EARLY_KILL_MIN_TRADES trades at the tier, the t-statistic of its per-trade returns is at or below this
  EARLY_KILL_MIN_TRADES: num('EARLY_KILL_MIN_TRADES', 30),
  IDLE_EVALS: num('IDLE_EVALS', 2),
  MAX_TRACKED: num('MAX_TRACKED', 190),
  RUN_MIN: num('RUN_MIN', 0),
  PORT: num('PORT', 8787),
  CURVE_FEE: num('CURVE_FEE', 0.0125),
  AMM_FEE: num('AMM_FEE', 0), // 0 = pump.fun's market-cap tiers for PumpSwap (1.25% down to 0.30%); set a number to force one rate
  // Transaction costs. Live fee levels replace the DEFAULT_* tables below when the fee feeds answer.
  BASE_FEE_LAMPORTS: num('BASE_FEE_LAMPORTS', 5000), // Solana fee per signature
  CU_CURVE: num('CU_CURVE', 200000), // compute-unit limit requested for a bonding-curve trade (uses ~55-80k; the priority fee is charged on the limit)
  CU_AMM: num('CU_AMM', 200000), // ...and for a PumpSwap swap (uses ~90-130k)
  JITO: String(ENV.JITO ?? '1') !== '0', // send with a Jito tip
  PLATFORM_FEE: num('PLATFORM_FEE', 0), // trading-terminal fee per trade (e.g. 0.01 for 1%); 0 = your own bot
  ATA_RENT: num('ATA_RENT', 0.00076735), // Token-2022 account rent (170 B at 2,575 lamports/byte since 9 Dec 2026): paid on the buy, refunded when the sell closes it
  ACCT_RENT: num('ACCT_RENT', 0.000682375), // pump.fun's per-wallet volume-tracker account: once per agent per program (curve, PumpSwap)
  FEED: num('FEED', 1), // 1 = WebSocket discovery feed for new launches and migrations (GeckoTerminal stays on as a backup)
  FEATURE_PROBES_HOUR: num('FEATURE_PROBES_HOUR', 240), // research: tokens per hour probed for holder concentration and creator history (2 RPC calls each); 0 = off
  RPC_BUDGET_HOUR: num('RPC_BUDGET_HOUR', 0), // cap on calls per hour to your own RPC (first in the list); the rest go to the free one. 0 = no cap
  ORDER_TTL: num('ORDER_TTL', 4), // ticks a buy keeps trying to land before it is dropped
  FILL_MODEL: String(ENV.FILL_MODEL ?? 'conservative'), // 'current': fill at the reserves of the tick the order lands. 'conservative': never better than the quote the agent saw when it decided (a favourable move between decision and landing is not credited, an adverse one is paid in full)
  FILL_SLIP: num('FILL_SLIP', 0), // conservative mode only: extra adverse slippage per side (0.005 = 0.5%), a flat haircut on tokens bought / SOL received
  FEE_POLL_MS: num('FEE_POLL_MS', 30000),
  MIN_ORDER_SOL: num('MIN_ORDER_SOL', 0.05),
  SAVE_MS: num('SAVE_MS', 30000),
  RPC_URLS: String(ENV.RPC_URL || DEFAULT_RPC).split(',').map(x => x.trim()).filter((x, i, a) => x && a.indexOf(x) === i),
  RPC_CONCURRENCY: num('RPC_CONCURRENCY', 10),
  STATE_FILE: ENV.STATE_FILE || DEFAULT_STATE_FILE(),
  FRESH: String(ENV.FRESH) === '1',
};

const WSOL = 'So11111111111111111111111111111111111111112';
const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const PUMPSWAP_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
// A pump.fun protocol fee recipient: written by curve trades, so its recent fees reflect what pump traders pay.
// (Read-only accounts such as the program itself say almost nothing about fees.)
const PUMP_FEE_ACCOUNTS = ['2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp'];
const INITIAL_REAL_TOKENS = 793_100_000; // tokens sold on a standard curve before it graduates
const UA = 'Mozilla/5.0 (JARVIS-arena paper trader)';

const SQUADS = {
  NEW: { label: 'New Pairs', prefix: 'NP' },
  FINAL: { label: 'Final Stretch', prefix: 'FS' },
  MIGRATED: { label: 'Migrated', prefix: 'MG' },
};

// ---------------------------------------------------------------- genome
// [min, max, 'int'?] ranges per squad. Mutation and random genomes stay inside them.
const EXIT_GENES = {
  tp: [0.15, 2.5], // take profit, return on SOL in
  sl: [0.08, 0.45], // stop loss
  trailArm: [0.1, 1.0], // trailing stop arms once the position is up this much
  trail: [0.08, 0.45], // ...and fires when it gives back this much from its peak
  sizePct: [0.04, 0.25], // share of equity per entry
  maxOpen: [1, 4, 'int'],
  speed: [0, 1], // fee aggressiveness: 0 = cheapest priority fee and tip, 1 = top of the market; faster landing
  slip: [0.03, 0.5], // slippage tolerance (terminals suggest 10-35%, 50% on brand-new coins): a fill worse than the quote at decision time by more than this fails
};
const GENES = {
  NEW: {
    maxAgeS: [30, 600, 'int'], minMcap: [25, 60], maxMcap: [45, 250], momWin: [10, 60, 'int'],
    mom: [0, 0.6], inflow: [0.2, 8], maxFromAth: [0.03, 0.4], maxHoldS: [20, 900, 'int'], ...EXIT_GENES,
  },
  FINAL: {
    pMin: [0.45, 0.92], pMax: [0.9, 0.995], momWin: [20, 120, 'int'], mom: [0, 0.4], inflow: [0.5, 20],
    maxFromAth: [0.03, 0.35], exitProgress: [0.9, 1.02], maxHoldS: [30, 1800, 'int'], ...EXIT_GENES,
  },
  MIGRATED: {
    maxAgeS: [60, 5400, 'int'], minLiq: [15, 150], momWin: [20, 180, 'int'], mom: [-0.1, 0.4], inflow: [-2, 20],
    minFromAth: [0, 0.5], maxFromAth: [0.05, 0.7], maxHoldS: [30, 3600, 'int'], ...EXIT_GENES,
  },
};
// Hand-written starting archetypes; the rest of generation 1 is random.
const ARCHETYPES = {
  NEW: [
    { style: 'Sniper', maxAgeS: 90, minMcap: 28, maxMcap: 60, momWin: 15, mom: 0.05, inflow: 0.5, maxFromAth: 0.15, maxHoldS: 180, tp: 0.6, sl: 0.2, trailArm: 0.3, trail: 0.15, sizePct: 0.08, maxOpen: 3, speed: 0.85, slip: 0.25 },
    { style: 'Momentum', maxAgeS: 400, minMcap: 40, maxMcap: 150, momWin: 30, mom: 0.2, inflow: 3, maxFromAth: 0.1, maxHoldS: 400, tp: 1.0, sl: 0.25, trailArm: 0.4, trail: 0.2, sizePct: 0.12, maxOpen: 2, speed: 0.6, slip: 0.15 },
  ],
  FINAL: [
    { style: 'Bond runner', pMin: 0.7, pMax: 0.97, momWin: 60, mom: 0.05, inflow: 3, maxFromAth: 0.12, exitProgress: 0.985, maxHoldS: 600, tp: 0.35, sl: 0.15, trailArm: 0.2, trail: 0.1, sizePct: 0.15, maxOpen: 2, speed: 0.5, slip: 0.1 },
    { style: 'Through migration', pMin: 0.8, pMax: 0.99, momWin: 90, mom: 0.08, inflow: 5, maxFromAth: 0.1, exitProgress: 1.02, maxHoldS: 1200, tp: 1.0, sl: 0.2, trailArm: 0.35, trail: 0.18, sizePct: 0.12, maxOpen: 2, speed: 0.5, slip: 0.15 },
  ],
  MIGRATED: [
    { style: 'Fresh momentum', maxAgeS: 600, minLiq: 60, momWin: 60, mom: 0.1, inflow: 5, minFromAth: 0, maxFromAth: 0.2, maxHoldS: 900, tp: 0.5, sl: 0.2, trailArm: 0.25, trail: 0.12, sizePct: 0.12, maxOpen: 2, speed: 0.6, slip: 0.12 },
    { style: 'Dip buyer', maxAgeS: 3600, minLiq: 40, momWin: 60, mom: -0.05, inflow: 0.5, minFromAth: 0.3, maxFromAth: 0.6, maxHoldS: 1200, tp: 0.3, sl: 0.15, trailArm: 0.2, trail: 0.1, sizePct: 0.1, maxOpen: 3, speed: 0.3, slip: 0.08 },
  ],
};

const rand = (a, b) => a + Math.random() * (b - a);
const gauss = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function fixGenes(g, squad) {
  for (const [k, [lo, hi, kind]] of Object.entries(GENES[squad])) {
    g[k] = clamp(Number.isFinite(g[k]) ? g[k] : rand(lo, hi), lo, hi);
    if (kind === 'int') g[k] = Math.round(g[k]);
  }
  const order = (a, b) => { if (g[a] > g[b]) [g[a], g[b]] = [g[b], g[a]]; };
  if (squad === 'NEW') order('minMcap', 'maxMcap');
  if (squad === 'FINAL') order('pMin', 'pMax');
  if (squad === 'MIGRATED') order('minFromAth', 'maxFromAth');
  return g;
}
const randomGenes = squad => fixGenes(Object.fromEntries(Object.keys(GENES[squad]).map(k => [k, NaN])), squad);
function crossover(A, B) { const g = {}; for (const k of Object.keys(A)) g[k] = Math.random() < 0.5 ? A[k] : B[k]; return g; }
function mutate(g, squad, rate = 0.35, sigma = 0.12) {
  const out = { ...g };
  for (const [k, [lo, hi]] of Object.entries(GENES[squad])) if (Math.random() < rate) out[k] = g[k] + gauss() * sigma * (hi - lo);
  return fixGenes(out, squad);
}

// ---------------------------------------------------------------- state
let tokens = new Map(); // mint -> token
let agents = []; // alive and dead (dead are dropped into graveyard)
let graveyard = []; // the most recent dead agents, for display
// Running totals over every agent that ever died, so the P&L stays right after old graveyard rows are dropped.
const emptyAgg = () => ({ pnl: 0, closed: 0, wins: 0, count: 0, bySquad: Object.fromEntries(Object.keys(SQUADS).map(k => [k, { pnl: 0, closed: 0, wins: 0, count: 0 }])) });
function addDead(agg, g) {
  for (const o of [agg, agg.bySquad[g.squad]]) if (o) { o.pnl += g.pnl; o.closed += g.closed; o.wins += g.wins; o.count++; }
  agg.kept = (agg.kept || 0) + (g.learn?.kept || 0); agg.reverted = (agg.reverted || 0) + (g.learn?.reverted || 0);
  if (g.cost) { agg.cost ||= emptyCost(); for (const k of Object.keys(g.cost)) agg.cost[k] = (agg.cost[k] || 0) + (g.cost[k] || 0); }
}
let deadAgg = emptyAgg();
let trades = [];
let events = [];
let totalHist = [];
let squadHist = []; // dashboard: [t, P&L per squad in SQUADS order (living + dead)], sampled with totalHist
let seq = { NEW: 0, FINAL: 0, MIGRATED: 0, id: 0, j: 0 };
let evalCount = 0;
let startedAt = Date.now();
let lastEvalAt = Date.now();
let solUsd = 0;
const dropped = new Map(); // mint -> time dropped, avoids re-adding dead tokens right away
const stats = { ticks: 0, rpcCalls: 0, rpcErrors: 0, rpcMs: 0, gtCalls: 0, gtErrors: 0, lastTickMs: 0, discovered: 0, graduations: 0, lastError: '' };
const migrationQueue = new Map();
// Coins the engine can't price correctly are never traded: curves quoted in another token (USDC, other pump coins),
// because the math here is in SOL. pump.fun "mayhem mode" coins (about 60% of launches) are NOT traded by default (SKIP_MAYHEM, 11 Dec 2026: the user judged them scams); when SKIP_MAYHEM=0 their curve is the
// usual constant product on virtual reserves with a sell capped by the REAL SOL in the curve (tiny), and their PumpSwap
// pool is priced on vault quote + Pool.virtual_quote_reserves (see refreshMarket, quoteSell and tests/t6.js).
const skipMints = new Map(); // mint -> reason
const skip = (mint, why) => { skipMints.set(mint, why); stats.skipped = (stats.skipped || 0) + 1; if (skipMints.size > 5000) skipMints.delete(skipMints.keys().next().value); };
const heldBy = mint => agents.some(a => a.positions.has(mint) || a.pending.some(o => o.mint === mint));
const dropStats = {}; // mint -> {since, nextTry}

// Record/replay hooks (record.mjs, replay.mjs). Untouched in normal runs. While RECORD is on, the clock is
// held still for the synchronous part of each tick so a replay can reproduce it to the millisecond.
const engineHooks = { clock: 0, refreshed: null };
const now = () => engineHooks.clock || Date.now();
const r4 =x => Math.round(x * 1e4) / 1e4;
function log(type, squad, agent, text) {
  const e = { t: now(), type, squad, agent, text };
  events.push(e); if (events.length > 400) events.shift();
  console.log(new Date().toISOString().slice(11, 19), type.padEnd(7), (agent || '').padEnd(6), text);
}

// ---------------------------------------------------------------- network
async function getJSON(url, opts = {}, ms = 8000) {
  // Browsers refuse a custom user-agent (and it would force a CORS preflight), so only Node sends one.
  // Error text carries the host only: the path or query of an RPC URL may hold an API key.
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms), headers: { accept: 'application/json', ...(IN_BROWSER ? {} : { 'user-agent': UA }), ...(opts.headers || {}) } });
  if (!r.ok) { const e = new Error(`HTTP ${r.status} ${(/^[a-z]+:\/\/[^/?#]*/i.exec(url) || [''])[0]}`); e.status = r.status; throw e; }
  return r.json();
}
// Several RPC endpoints, tried in order. An endpoint that fails rests for a while; one that caps
// accounts per call ("A maximum of 10 accounts is allowed") gets smaller chunks from then on.
const KNOWN_CHUNK = { 'solana-rpc.publicnode.com': 10 }; // free endpoints with a lower accounts-per-call cap
const RPCS = CFG.RPC_URLS.map(url => { const host = url.replace(/^https?:\/\//, '').split(/[/?]/)[0]; return { url, host, chunk: KNOWN_CHUNK[host] || 100, until: 0, fails: 0 }; });
const rpcMinutes = new Map(); // minute -> calls, for the usage meter
const lastHour = map => { const cur = Math.floor(now() / 60e3); let n = 0; for (const [m, c] of map) if (m > cur - 60) n += c; return n; };
// The first endpoint is the user's own (e.g. Helius). With a budget set, once it has served RPC_BUDGET_HOUR calls in the
// last hour, calls go to the next endpoint until older minutes roll off: the paid plan's credits last the month.
const overBudget = ep => CFG.RPC_BUDGET_HOUR > 0 && RPCS.length > 1 && ep === RPCS[0] && lastHour(ep.mins || new Map()) >= CFG.RPC_BUDGET_HOUR;
const pickRpc = () => RPCS.find(e => e.until <= now() && !overBudget(e)) || RPCS.find(e => e.until <= now()) || [...RPCS].sort((a, b) => a.until - b.until)[0];
// The ONE place an RPC request is counted (usage meter and the per-endpoint hourly budget). Every HTTP or WebSocket
// request sent to an RPC endpoint calls it exactly once, as it is sent. `ep` is the RPCS entry, or null for an endpoint
// that is not listed (it still counts in the totals).
function rpcCount(ep) {
  stats.rpcCalls++;
  const m = Math.floor(now() / 60e3); rpcMinutes.set(m, (rpcMinutes.get(m) || 0) + 1);
  if (rpcMinutes.size > 70) rpcMinutes.delete(rpcMinutes.keys().next().value);
  if (!ep) return;
  ep.calls = (ep.calls || 0) + 1;
  ep.mins ||= new Map(); ep.mins.set(m, (ep.mins.get(m) || 0) + 1);
  if (ep.mins.size > 70) ep.mins.delete(ep.mins.keys().next().value);
}
// The RPCS entry for a URL in its http or ws form: the same url, else the same host (null if not listed)
const rpcFor = url => { const host = String(url).replace(/^[a-z]+:\/\//i, '').split(/[/?]/)[0]; return RPCS.find(e => e.url === url) || RPCS.find(e => e.host === host) || null; };
async function rpc(ep, method, params) {
  const t0 = now(); rpcCount(ep);
  try {
    const j = await getJSON(ep.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }, 10000);
    if (j.error) throw new Error('RPC ' + j.error.message);
    stats.rpcMs = stats.rpcMs ? stats.rpcMs * 0.8 + (now() - t0) * 0.2 : now() - t0;
    return j.result;
  } catch (e) { stats.rpcErrors++; stats.lastError = `${ep.host}: ${e.message}`; throw e; }
}
async function pool(jobs, limit) {
  const out = new Array(jobs.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, async () => { while (next < jobs.length) { const i = next++; out[i] = await jobs[i](); } }));
  return out;
}
async function getAccounts(keys) {
  const out = new Map();
  if (!keys.length) return out;
  for (let attempt = 0; attempt <= RPCS.length; attempt++) {
    const ep = attempt === 0 ? pickRpc() : RPCS.find(e => e.until <= now()) || [...RPCS].sort((a, b) => a.until - b.until)[0];
    const chunks = [];
    for (let i = 0; i < keys.length; i += ep.chunk) chunks.push(keys.slice(i, i + ep.chunk));
    try {
      const res = await pool(chunks.map(c => () => rpc(ep, 'getMultipleAccounts', [c, { encoding: 'base64', commitment: 'processed' }])), CFG.RPC_CONCURRENCY);
      res.forEach((r, ci) => r.value.forEach((v, j) => out.set(chunks[ci][j], v)));
      ep.fails = 0; stats.rpcHost = ep.host;
      return out;
    } catch (e) {
      const cap = /maximum of (\d+) accounts/i.exec(e.message);
      if (cap && Number(cap[1]) < ep.chunk) { ep.chunk = Number(cap[1]); attempt--; continue; }
      ep.fails++; ep.until = now() + Math.min(120e3, 5e3 * 2 ** ep.fails);
    }
  }
  throw new Error('every RPC endpoint is failing');
}
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(buf) {
  let n = 0n; for (const x of buf) n = n * 256n + BigInt(x);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of buf) { if (x === 0) s = '1' + s; else break; }
  return s;
}
const u64 = (b, o) => Number(new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(o, true));
const i128 = (b, o) => { const dv = new DataView(b.buffer, b.byteOffset, b.byteLength); return Number((dv.getBigInt64(o + 8, true) << 64n) + dv.getBigUint64(o, true)); }; // signed: Pool.virtual_quote_reserves

// ---------------------------------------------------------------- discovery (GeckoTerminal)
const GT = 'https://api.geckoterminal.com/api/v2/networks/solana';
// GeckoTerminal's free tier allows roughly 10 calls a minute, so the cycle runs one call every GT_MS.
const GT_MS = num('GT_MS', 6500);
const GT_CYCLE = [
  ['new_pools?page=1', 'new'], ['dexes/pumpswap/pools?sort=h24_tx_count_desc', 'top-amm'],
  ['new_pools?page=1', 'new'], ['dexes/pump-fun/pools?sort=h24_tx_count_desc', 'top-curve'],
  ['new_pools?page=1', 'new'], ['new_pools?page=2', 'new'],
  ['new_pools?page=1', 'new'], ['dexes/pump-fun/pools?sort=h24_volume_usd_desc', 'top-curve'],
];
function ingestPool(p, source) {
  const a = p.attributes, rel = p.relationships;
  const dex = rel?.dex?.data?.id;
  if (dex !== 'pump-fun' && dex !== 'pumpswap') return;
  if (rel.quote_token.data.id.replace('solana_', '') !== WSOL) return;
  const mint = rel.base_token.data.id.replace('solana_', '');
  if (skipMints.has(mint)) return;
  const created = Date.parse(a.pool_created_at) || now();
  const venue = dex === 'pump-fun' ? 'curve' : 'amm';
  const t = tokens.get(mint);
  if (t) {
    if (venue === 'amm' && t.venue === 'curve' && t.complete) switchToAmm(t, a.address, created);
    return;
  }
  const d = dropped.get(mint);
  if (d && now() - d.at < 10 * 60e3) return;
  if (venue === 'curve' && source === 'new' && now() - created > 20 * 60e3) return;
  if (venue === 'amm' && now() - created > 3 * 3600e3) return; // migrated squad only cares about fresh migrations
  tokens.set(mint, {
    mint, sym: String(a.name || '').split(' / ')[0].slice(0, 16) || mint.slice(0, 4), venue, addr: a.address, vaults: null,
    createdAt: created, firstSeen: now(), migratedAt: venue === 'amm' ? created : 0, supply: 1e9, src: source,
    price: 0, mcap: 0, progress: venue === 'amm' ? 1 : 0, q: 0, hist: [], ath: d && d.venue === venue ? d.ath || 0 : 0, lastChange: now(), updatedAt: 0,
    complete: venue === 'amm', migrating: false, dead: false,
  });
  stats.discovered++;
}
function switchToAmm(t, pool, created) {
  // PumpSwap starts from fixed reserves whether or not we bought on the curve, so our own SOL no longer sits in the pool.
  for (const a of allAgents()) { // a buy queued on the curve is cancelled: its price check does not carry over to the pool. Sells go on without one.
    const p = a.positions.get(t.mint); if (p) p.netIn = 0;
    a.pending = a.pending.filter(o => !(o.mint === t.mint && o.side === 'BUY'));
    for (const o of a.pending) if (o.mint === t.mint) o.snap = null;
  }
  t.venue = 'amm'; t.addr = pool; t.vaults = null; t.vQ = 0; t.quoteV = undefined; t.migrating = false; t.complete = true; t.progress = 1;
  t.migratedAt = created || now(); t.hist = []; t.firstSeen = now(); t.updatedAt = 0;
  migrationQueue.delete(t.mint);
  log('info', null, null, `${t.sym} graduated to PumpSwap`);
}
async function gtLoop() {
  let i = 0, fails = 0;
  while (running) {
    const [q, source] = GT_CYCLE[i++ % GT_CYCLE.length];
    let wait = GT_MS;
    try {
      stats.gtCalls++;
      const j = await getJSON(`${GT}/${q}`);
      for (const p of j.data || []) ingestPool(p, source);
      fails = 0;
    } catch (e) {
      // A rate-limit reply often lacks CORS headers, so a browser sees only a network error: back off on any failure.
      stats.gtErrors++; stats.lastError = 'GeckoTerminal: ' + e.message; fails++;
      wait = e.status === 429 ? 45000 : Math.min(60e3, GT_MS * 2 ** Math.min(fails, 3));
    }
    await sleep(wait);
  }
}
async function migrationLoop() {
  while (running) {
    for (const [mint, m] of migrationQueue) {
      const t = tokens.get(mint);
      if (!t || t.venue === 'amm') { migrationQueue.delete(mint); continue; }
      if (now() < m.nextTry) continue;
      m.nextTry = now() + 8000;
      try {
        const pairs = await getJSON(`https://api.dexscreener.com/tokens/v1/solana/${mint}`);
        const p = (pairs || []).find(x => x.dexId === 'pumpswap' && x.quoteToken?.address === WSOL);
        if (p) switchToAmm(t, p.pairAddress, p.pairCreatedAt || now());
      } catch (e) { stats.lastError = e.message; }
      if (t.venue !== 'amm' && now() - m.since > 5 * 60e3) { t.dead = true; t.migrating = false; migrationQueue.delete(mint); log('info', null, null, `${t.sym}: PumpSwap pool not found 5 min after graduating`); }
      break; // one lookup per pass
    }
    await sleep(1500);
  }
}
async function solPriceLoop() {
  while (running) {
    try { const j = await getJSON(`https://lite-api.jup.ag/price/v3?ids=${WSOL}`); solUsd = j[WSOL]?.usdPrice || solUsd; }
    catch { // fallback: the deepest SOL/USD pair on DexScreener
      try {
        const pairs = await getJSON(`https://api.dexscreener.com/tokens/v1/solana/${WSOL}`);
        const p = (pairs || []).filter(x => x.baseToken?.address === WSOL && /^USD/.test(x.quoteToken?.symbol || '')).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
        if (p) solUsd = Number(p.priceUsd) || solUsd;
      } catch {}
    }
    await sleep(60e3);
  }
}

// ---------------------------------------------------------------- market state
function pushPrice(t, price, q) {
  const changed = !t.hist.length || t.hist[t.hist.length - 1][1] !== price || t.hist[t.hist.length - 1][2] !== q;
  t.price = price; t.q = q; t.updatedAt = now();
  if (changed) {
    t.hist.push([now(), price, q]); t.lastChange = now();
    while (t.hist.length > 2 && (t.hist.length > 500 || now() - t.hist[1][0] > 20 * 60e3)) t.hist.shift();
  }
  if (price > t.ath) t.ath = price;
}
async function refreshMarket(src = tokens) { // src: record.mjs also polls recently dropped tokens
  const live = [...src.values()].filter(t => !t.dead);
  // one-time pool lookups for PumpSwap pools: vault addresses
  const needInfo = live.filter(t => t.venue === 'amm' && !t.vaults).slice(0, 100);
  if (needInfo.length) {
    const accs = await getAccounts(needInfo.map(t => t.addr));
    for (const t of needInfo) {
      const a = accs.get(t.addr);
      if (!a) { t.vaultTries = (t.vaultTries || 0) + 1; if (t.vaultTries > 20) t.dead = true; continue; } // the RPC may not have seen a brand-new pool yet
      if (a.owner !== PUMPSWAP_PROGRAM) { t.dead = true; continue; }
      const b = fromB64(a.data[0]);
      if (b.length > 244) { t.mayhem = b[243] === 1; t.cashback = b[244] === 1; } // Pool.is_mayhem_mode @243, is_cashback_coin @244
      if (b.length < 203 || b58(b.subarray(43, 75)) !== t.mint || b58(b.subarray(75, 107)) !== WSOL) { t.dead = true; continue; }
      t.vaults = { base: b58(b.subarray(139, 171)), quote: b58(b.subarray(171, 203)) };
    }
  }
  const keys = [];
  for (const t of live) {
    if (t.dead || t.migrating) continue;
    if (t.venue === 'curve') keys.push(t.addr);
    else if (t.vaults) keys.push(t.vaults.base, t.vaults.quote, t.addr); // + the Pool account: virtual_quote_reserves (i128 @245) moves the price
  }
  const accs = await getAccounts(keys);
  for (const t of live) {
    if (t.dead || t.migrating) continue;
    try { // a truncated or odd account for one token must not abort the read for every other token
    if (t.venue === 'curve') {
      const a = accs.get(t.addr);
      if (!a) continue;
      const b = fromB64(a.data[0]);
      if (a.owner !== PUMP_PROGRAM || b.length < 49) { t.dead = true; continue; }
      if (b.length >= 115) { // newer curve layout: is_mayhem_mode @81, is_cashback_coin @82, quote_mint @83..115 (all zero = SOL)
        const other = b.subarray(83, 115).some(x => x) && b58(b.subarray(83, 115)) !== WSOL;
        if (other) { skip(t.mint, 'quote'); t.dead = true; continue; } // priced in another token: this math is SOL-only
        t.mayhem = b[81] === 1; t.cashback = b[82] === 1;
      }
      const vTok = u64(b, 8) / 1e6, vSol = u64(b, 16) / 1e9, rTok = u64(b, 24) / 1e6, rSol = u64(b, 32) / 1e9, supply = u64(b, 40) / 1e6;
      if (b[48] === 1) { // graduated: price moves to PumpSwap
        if (!t.hist.length) { t.dead = true; continue; } // already graduated before we saw it: not a live event
        t.complete = true; t.migrating = true; t.gradAt = now(); stats.graduations++;
        migrationQueue.set(t.mint, { since: now(), nextTry: now() + 1500 });
        continue;
      }
      if (!(vTok > 0 && vSol > 0)) continue;
      if (vTok > 2e9 || vSol > 1e7 || rTok > 2e9 || rSol > 1e7) throw new Error('implausible curve reserves'); // a garbled read must not become a price
      Object.assign(t, { vTok, vSol, rTok, rSol, supply: supply || 1e9 });
      t.progress = clamp(1 - rTok / INITIAL_REAL_TOKENS, 0, 1);
      pushPrice(t, vSol / vTok, vSol);
    } else if (t.vaults) {
      const ab = accs.get(t.vaults.base), aq = accs.get(t.vaults.quote), ap = accs.get(t.addr);
      if (!ab || !aq) continue;
      // PumpSwap prices on EFFECTIVE quote reserves = vault balance + Pool.virtual_quote_reserves (signed i128 @245). It is negative while
      // protocol/creator fees wait in the vault, and positive (about +17.6 SOL) on "boosted" pools, normal and mayhem alike.
      if (ap) { const pb = fromB64(ap.data[0]); t.vQ = pb.length >= 261 ? i128(pb, 245) / 1e9 : 0; if (pb.length > 244) { t.mayhem = pb[243] === 1; t.cashback = pb[244] === 1; } }
      const baseR = u64(fromB64(ab.data[0]), 64) / 1e6, quoteV = u64(fromB64(aq.data[0]), 64) / 1e9, quoteR = quoteV + (t.vQ || 0);
      if (!(baseR > 0 && quoteR > 0)) continue;
      if (baseR > 1e11 || quoteR > 1e7) throw new Error('implausible pool reserves'); // a garbled read must not become a price
      Object.assign(t, { baseR, quoteR, quoteV });
      pushPrice(t, quoteR / baseR, quoteR);
    }
    t.mcap = t.price * (t.supply || 1e9);
    t.badN = 0;
    } catch (e) { t.badN = (t.badN || 0) + 1; stats.badAccounts = (stats.badAccounts || 0) + 1; if (t.badN > 5) t.dead = true; }
  }
}
// price change and SOL inflow over the last `win` seconds
function feat(t, win) {
  t._f ||= {};
  if (t._f[win]) return t._f[win];
  const T = now() - win * 1000; const h = t.hist;
  let s = h[0];
  for (let i = h.length - 1; i >= 0; i--) if (h[i][0] <= T) { s = h[i]; break; }
  return (t._f[win] = s ? { chg: t.price / s[1] - 1, inflow: t.q - s[2] } : { chg: 0, inflow: 0 });
}

// ---------------------------------------------------------------- execution math
// pump.fun PumpSwap fee for canonical (graduated) pools, by market cap in SOL: [floor, total fee]. pump.fun/docs/fees, 7 Dec 2026.
const AMM_TIERS = [[0, 0.0125], [420, 0.012], [1470, 0.0115], [2460, 0.011], [3440, 0.0105], [4420, 0.01], [9820, 0.0095], [14740, 0.009], [19650, 0.0085], [24560, 0.008], [29470, 0.0075], [34380, 0.007], [39300, 0.0065], [44210, 0.006], [49120, 0.0055], [54030, 0.00525], [58940, 0.005], [63860, 0.00475], [68770, 0.0045], [73681, 0.00425], [78590, 0.004], [83500, 0.00375], [88400, 0.0035], [93330, 0.00325], [98240, 0.003]];
const ammFee = mcap => { let f = AMM_TIERS[0][1]; for (const [m, x] of AMM_TIERS) { if (mcap >= m) f = x; else break; } return f; };
const feeOf = t => (t.venue === 'curve' ? CFG.CURVE_FEE : CFG.AMM_FEE > 0 ? CFG.AMM_FEE : ammFee(t.mcap || 0));
function quoteBuy(t, solIn) {
  const net = solIn * (1 - feeOf(t));
  if (t.venue === 'curve') {
    const k = t.vSol * t.vTok;
    return Math.min(t.vTok - k / (t.vSol + net), t.rTok);
  }
  const k = t.baseR * t.quoteR;
  return t.baseR - k / (t.quoteR + net);
}
// A paper buy never reaches the chain, so the live reserves lack our own SOL. Selling straight into them
// would charge our price impact twice. Instead put our net SOL back into the pool first (the state the market
// would be in had we really bought), then sell along the same curve. Unchanged market => round trip = (1 - fee)^2.
function quoteSell(t, amount, netIn) {
  let gross;
  if (t.venue === 'curve') {
    const k = t.vSol * t.vTok, V = t.vSol + netIn;
    gross = Math.min(V - k / (k / V + amount), t.rSol + netIn);
  } else {
    const k = t.baseR * t.quoteR, V = t.quoteR + netIn;
    gross = V - k / (k / V + amount);
    gross = Math.min(gross, (t.quoteV ?? t.quoteR) + netIn); // payout is capped at the REAL vault balance (pump_amm InsufficientRealQuoteReserves)
  }
  return Math.max(0, gross) * (1 - feeOf(t));
}
const priced = t => t && !t.dead && !t.migrating && t.updatedAt > 0 && (t.venue === 'curve' ? t.vTok > 0 : t.baseR > 0);
// ---------------------------------------------------------------- transaction costs & landing
// Every paper transaction pays what a real one would: the Solana base fee, a priority fee (compute-unit price x the
// requested compute-unit limit) and, sent through Jito, a tip. Each agent's speed gene picks its place in the live
// fee market, from the cheapest level (0) to the top (1). Paying more lands sooner; an order that lands after the
// price moved past the agent's slippage tolerance fails on chain and still pays the base and priority fee, not the tip.
// The landing odds per tick are a modelling assumption (LAND_MIN..LAND_MAX), not measured data.
// Fallbacks, from live readings on 2026-12-11 (Helius estimate for the pump.fun program; Jito landed-tip floor).
const DEFAULT_PRI = { low: 0, medium: 200, high: 50_000, veryHigh: 6_000_000 }; // micro-lamports per CU
const DEFAULT_TIP = { p25: 0.000001, p50: 0.000002, p75: 0.000006, p95: 0.00005, p99: 0.001 }; // SOL, typical of Jito's landed-tip floor in Dec 2026
const JITO_MIN_TIP = 0.000001; // 1,000 lamports
const LAND_MIN = num('LAND_MIN', 0.4), LAND_MAX = num('LAND_MAX', 0.95);
let feeMkt = { pri: { ...DEFAULT_PRI }, tip: { ...DEFAULT_TIP }, priSrc: 'default', tipSrc: 'default', priAt: 0, tipAt: 0 };
const interp = (xs, s) => { const x = clamp(s, 0, 1) * (xs.length - 1), i = Math.min(xs.length - 2, Math.floor(x)); return xs[i] + (xs[i + 1] - xs[i]) * (x - i); };
function txFees(a, venue) {
  const sp = a.genes.speed ?? 0.5, P = feeMkt.pri, T = feeMkt.tip;
  const cuPrice = interp([P.low, P.medium, P.high, P.veryHigh], sp); // micro-lamports per CU
  const pri = cuPrice * (venue === 'amm' ? CFG.CU_AMM : CFG.CU_CURVE) / 1e15;
  const tip = CFG.JITO ? Math.max(JITO_MIN_TIP, interp([T.p25, T.p50, T.p75, T.p95, T.p99], sp)) : 0;
  const base = CFG.BASE_FEE_LAMPORTS / 1e9;
  return { base, pri, tip, total: base + pri + tip };
}
const lands = a => Math.random() < LAND_MIN + (LAND_MAX - LAND_MIN) * clamp(a.genes.speed ?? 0.5, 0, 1);
const emptyCost = () => ({ dex: 0, platform: 0, base: 0, pri: 0, tip: 0, accounts: 0, failed: 0, impact: 0, drift: 0, sent: 0, landed: 0, failedN: 0, expired: 0 });
function ensureCost(a) { a.cost ||= emptyCost(); ensureLearn(a); return a.cost; }
function payFailed(a, fees) {
  const c = ensureCost(a), full = fees.base + fees.pri;
  // A wallet cannot pay more than it holds: an agent that is all-in and fails a sell pays only what is left, so cash never goes below zero.
  const k = full > 0 ? Math.min(1, Math.max(0, a.cash) / full) : 0, base = fees.base * k, pri = fees.pri * k, cost = base + pri;
  a.cash -= cost; a.fees += cost; c.failed += cost; c.failedN++; c.base += base; c.pri += pri;
  a.learn.w.failed++; a.learn.w.txFees += cost;
  return cost;
}
const snapOf = t => ({ venue: t.venue, vSol: t.vSol, vTok: t.vTok, rTok: t.rTok, rSol: t.rSol, baseR: t.baseR, quoteR: t.quoteR, quoteV: t.quoteV, price: t.price, mcap: t.mcap });
// Fill-model haircut. 'current' returns the landing quote untouched. 'conservative' caps it at the quote from the snapshot the agent decided on
// (an order is exposed to every adverse move before it lands; a favourable move is not credited, because the audit could not show it is capturable:
// it is not distinguishable from zero in the recordings and the landing-delay law is an assumption) and then takes FILL_SLIP off. No extra random draws.
const fillCap = (land, seen) => CFG.FILL_MODEL === 'conservative' && Number.isFinite(seen) ? Math.min(land, seen) * (1 - CFG.FILL_SLIP) : land;
// marginal price after putting our own netIn back into the pool (the state a real buy would have left)
function adjPx(t, netIn) {
  const k = t.venue === 'curve' ? t.vSol * t.vTok : t.baseR * t.quoteR, V = (t.venue === 'curve' ? t.vSol : t.quoteR) + netIn;
  return V * V / k;
}
function costTotals() {
  const tot = emptyCost();
  for (const c of [...agents.map(a => ensureCost(a)), deadAgg.cost || emptyCost()]) for (const k of Object.keys(tot)) tot[k] += c[k] || 0;
  return Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6]));
}
// calls in the last full 60 minutes (or since start), scaled to a 30-day month
function rpcUsage() {
  const cur = Math.floor(now() / 60e3); let calls = 0, mins = 0;
  for (const [m, n] of rpcMinutes) if (m < cur && m >= cur - 60) { calls += n; mins++; }
  const perHour = mins ? calls / mins * 60 : 0;
  const own = RPCS.length > 1 ? RPCS[0] : null, ownHour = own ? lastHour(own.mins || new Map()) : 0;
  return { perHour: Math.round(perHour), perMonth: Math.round(perHour * 24 * 30), minutes: mins, total: stats.rpcCalls,
    own: own ? { host: own.host, lastHour: ownHour, perMonth: Math.round((mins >= 60 ? ownHour : ownHour / Math.max(1, mins) * 60) * 24 * 30), budget: CFG.RPC_BUDGET_HOUR, capped: overBudget(own) } : null };
}
// Percentile of the finite numbers in xs (0 when there are none): never NaN or undefined, whatever the RPC sent.
const pctile = (xs, q) => { const s = (Array.isArray(xs) ? xs : []).filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[clamp(Math.floor(q * s.length), 0, s.length - 1)] : 0; };
// A fee table with every level a finite number >= 0 (a missing or bad level takes the default's) and never falling
// from one level to the next, so the speed-gene interpolation in txFees can neither go NaN nor run backwards.
function cleanLevels(t, def) {
  const out = {}; let prev = 0;
  for (const k of Object.keys(def)) { const v = Number(t?.[k]); out[k] = prev = Math.max(prev, Number.isFinite(v) && v >= 0 ? v : def[k]); }
  return out;
}
// Priority-fee levels from getRecentPrioritizationFees rows. Most slots pay 0, which would drag every percentile to 0,
// so zero slots are left out; with fewer than PRI_MIN_NONZERO paying slots there is no reading: null (use the defaults).
// There is no configured min/max for these fees, so nothing is clamped beyond finite and >= 0.
const PRI_MIN_NONZERO = 3;
function priFromRecent(rows) {
  const xs = (Array.isArray(rows) ? rows : []).map(x => Number(x?.prioritizationFee)).filter(x => Number.isFinite(x) && x > 0);
  if (xs.length < PRI_MIN_NONZERO) return null;
  return cleanLevels({ low: pctile(xs, 0.25), medium: pctile(xs, 0.5), high: pctile(xs, 0.75), veryHigh: pctile(xs, 0.95) }, DEFAULT_PRI);
}
// Live fee market: Helius getPriorityFeeEstimate when the RPC is Helius, otherwise recent prioritization fees on the
// pump.fun accounts; Jito's published tip floor for tips. Falls back to the defaults above when a source fails.
async function feeLoop() {
  while (running) {
    const helius = RPCS.find(e => /helius/.test(e.host) && !overBudget(e));
    try {
      if (helius) {
        const r = await rpc(helius, 'getPriorityFeeEstimate', [{ accountKeys: [PUMP_PROGRAM, ...PUMP_FEE_ACCOUNTS], options: { includeAllPriorityFeeLevels: true } }]);
        const L = r?.priorityFeeLevels;
        if (L && Number.isFinite(L.medium)) { feeMkt.pri = cleanLevels({ low: L.low, medium: L.medium, high: L.high, veryHigh: L.veryHigh }, DEFAULT_PRI); feeMkt.priSrc = 'Helius estimate'; feeMkt.priAt = now(); }
      } else {
        const ep = pickRpc();
        const r = await rpc(ep, 'getRecentPrioritizationFees', [PUMP_FEE_ACCOUNTS]);
        const p = priFromRecent(r); // zero-fee slots ignored; null when too few slots paid anything
        if (p) { feeMkt.pri = p; feeMkt.priSrc = 'recent fees'; feeMkt.priAt = now(); }
        else { feeMkt.pri = { ...DEFAULT_PRI }; feeMkt.priSrc = 'default'; feeMkt.priAt = 0; }
      }
    } catch (e) { stats.lastError = 'priority fees: ' + e.message; }
    if (CFG.JITO && !feeMkt.tipBlocked) {
      try {
        const j = await getJSON('https://bundles.jito.wtf/api/v1/bundles/tip_floor');
        const f = Array.isArray(j) ? j[0] : j;
        if (f && Number.isFinite(f.landed_tips_50th_percentile)) {
          feeMkt.tip = cleanLevels({ p25: f.landed_tips_25th_percentile, p50: f.landed_tips_50th_percentile, p75: f.landed_tips_75th_percentile, p95: f.landed_tips_95th_percentile, p99: f.landed_tips_99th_percentile }, DEFAULT_TIP);
          feeMkt.tipSrc = 'Jito tip floor'; feeMkt.tipAt = now();
        }
      } catch (e) {
        // Jito's API only allows its own explorer as a browser origin, so a page can't read it: keep the typical values.
        if (IN_BROWSER) { feeMkt.tipBlocked = true; feeMkt.tipSrc = 'typical values (Jito blocks browser pages)'; } else feeMkt.tipErr = e.message;
      }
    }
    await sleep(CFG.FEE_POLL_MS);
  }
}

// What the position would bring in if sold now: proceeds after DEX and platform fees, minus this agent's
// transaction fees for the sell, plus the token-account rent the sell refunds.
function posValue(p, a) {
  const t = tokens.get(p.mint);
  if (priced(t)) {
    const gross = quoteSell(t, p.tokens, p.netIn ?? p.solIn * (1 - feeOf(t)));
    p.lastValue = Math.max(0, gross * (1 - CFG.PLATFORM_FEE) - (a ? txFees(a, t.venue).total : 0)) + (p.rent || 0);
  }
  return p.lastValue ?? p.solIn;
}
function equity(a) { let e = a.cash; for (const p of a.positions.values()) e += posValue(p, a); return e; }

// ---------------------------------------------------------------- agents
function newAgent(squad, genes, parents = [], gen = 1, style = '') {
  const n = ++seq[squad];
  const a = {
    id: ++seq.id, name: `${SQUADS[squad].prefix}-${String(n).padStart(2, '0')}`, squad, gen, parents, style, genes,
    capital: CFG.START_SOL, cash: CFG.START_SOL, positions: new Map(), pending: [], cooldown: new Map(),
    closed: 0, wins: 0, losses: 0, realized: 0, fees: 0, crowns: 0, peakEq: CFG.START_SOL, maxDD: 0,
    tier: 0, base: { closed: 0, wins: 0, losses: 0, realized: 0, fees: 0 }, banked: 0, career: [], // see promote(): each promotion starts a fresh account; the profit is banked
    rs: { n: 0, s: 0, ss: 0 }, // running sums of the per-trade returns at the current tier (for the t-statistic); restarted at each promotion
    bornAt: now(), tradesWindow: 0, idleEvals: 0, eqHist: [[now(), CFG.START_SOL]], alive: true, eq: CFG.START_SOL,
  };
  ensureLearn(a); ensureCost(a);
  agents.push(a);
  return a;
}
const roi = a => a.eq / a.capital - 1;
const score = a => (a.eq - a.capital) / CFG.START_SOL - 0.5 * a.maxDD; // reward top-ups don't dilute it
// Untested = too few closed trades for the engine to judge. Tested agents are either ahead of their capital (profitable) or not.
const untested = a => tierOf(a) === 0;
// Best single closed trade in SOL, or null when it cannot be known (an older agent whose 60-trade book no longer covers all its trades).
const bestOf = a => a.bestPnl ?? (!a.base?.closed && a.closed > 0 && a.book && a.book.length >= a.closed ? Math.max(...a.book.map(r => r.pnl)) : null); // tier-relative: after a promotion the best trade restarts (null until the first trade at the new tier)
// Score with the best trade taken out. 15 hours of data: 12 of 15 profitable agents were ahead only because of one trade.
const robustScore = a => { const b = bestOf(a); return b === null ? null : (a.eq - a.capital - b) / CFG.START_SOL - 0.5 * a.maxDD; };
// Only an agent that is tested, ahead, and still ahead without its best trade earns the champion top-up or is bred from.
const crownOk = a => !untested(a) && tierClosed(a) >= CFG.MIN_TRADES_TO_JUDGE && score(a) > 0 && (robustScore(a) ?? -1) > 0; // a fresh start must show the same minimum record at its tier before the +REWARD_SOL
// The ladder. Tier 0 = untested. Passing the first exam (CFG.MIN_TRADES_TO_JUDGE closed trades, ahead of capital) makes tier 1. The second
// (CFG.TIER2_TRADES closed trades, ahead of capital and still ahead without the best trade) makes tier 2. Failing either exam shuts the agent down.
const tierOf = a => a.tier ?? (a.exam2 ? 2 : a.exam1 ? 1 : 0);
// Every promotion starts a FRESH account (see promote): closed trades, realized P&L, capital, peak and drawdown restart at the new tier, and the profit made so far is
// banked. The exams and the kill line therefore judge only what the agent does at its current tier, never luck carried up from an easier one.
const tierClosed = a => a.closed - (a.base?.closed || 0);
const tierRealized = a => a.realized - (a.base?.realized || 0);
const lifePnl = a => (a.banked || 0) + a.eq - a.capital; // everything the agent has made, banked profit included
// Trades needed at the current tier before its exam; 0 = no exam (tier 2 is the top paper tier: a future live tier would be examined from here)
const examNeed = a => (tierOf(a) === 0 ? CFG.MIN_TRADES_TO_JUDGE : tierOf(a) === 1 ? CFG.TIER2_TRADES : 0);
const examDue = a => { const n = examNeed(a); return n > 0 && tierClosed(a) >= n; };
const ENGINE_VERSION = '2026-12-17 focus-fs';
// Per-squad refill: untested seats to keep full, and the most living agents the squad may hold (see CFG.SLOTS / CFG.SQUAD_CAP; UNTESTED_TARGET is the legacy uniform mode).
const slotsOf = squad => CFG.UNTESTED_TARGET ?? CFG.SLOTS[squad] ?? 15;
const capOf = squad => (CFG.UNTESTED_TARGET !== null ? CFG.SQUAD_MAX : Math.min(CFG.SQUAD_MAX, CFG.SQUAD_CAP[squad] ?? Infinity));
// Best single trade at the current tier: the running best, else (an older save) the book of the last 60 trades when it covers the tier.
const bestAtTier = a => { const b = bestOf(a); if (b !== null) return b; const n = Math.min(tierClosed(a), (a.book || []).length); return n > 0 ? Math.max(...a.book.slice(-n).map(r => r.pnl)) : null; };
// t-statistic of the per-trade returns (net of every cost: pnl / SOL in) over the trades at the current tier. Exact from running sums (a.rs, restarted at each promotion);
// an agent loaded from an older save without them falls back to its book (last 60 trades), like the live gate.
function tierTStat(a) {
  const n = tierClosed(a), r = a.rs;
  if (r && r.n === n && n >= 5) { const m = r.s / n, v = Math.max(0, (r.ss - n * m * m) / (n - 1)); return v > 1e-12 ? m / Math.sqrt(v / n) : (m > 0 ? 99 : 0); }
  return liveTStat(a);
}
// The exam rules: [pass, why not]. Both exams: ahead of the account (realized and in total) and still ahead without the single best trade. Second exam: also t >= EXAM2_MIN_T.
function examVerdict(a) {
  const rr = tierRealized(a), pnl = a.eq - a.capital;
  if (!(rr > 0 && pnl > 0)) return [false, 'not ahead of its capital'];
  if (tierOf(a) === 0 ? CFG.EXAM1_WITHOUT_BEST : CFG.EXAM2_WITHOUT_BEST) { const b = bestAtTier(a); if (b === null || !(rr - b > 0)) return [false, 'ahead only because of its best trade']; }
  if (tierOf(a) === 1 && Number.isFinite(CFG.EXAM2_MIN_T)) { const t = tierTStat(a); if (t === null || !(t >= CFG.EXAM2_MIN_T)) return [false, `t-statistic ${t === null ? 'n/a' : t.toFixed(2)} below ${CFG.EXAM2_MIN_T}`]; }
  return [true, ''];
}
// Parents for newcomers: tier 2 first (ahead over its whole career), then tier 1 agents that are ahead over their career and not behind their fresh bankroll.
const breedOk = a => (tierOf(a) >= 2 ? lifePnl(a) > 0 : tierOf(a) === 1 && lifePnl(a) > 0 && a.eq >= a.capital);
const fillWhy = {}; // squad -> [{ name, moved }]: why each empty untested seat is being refilled (a death or a promotion), for the log line

// ---------------------------------------------------------------- journals & self-improvement
// Every closed trade gets a post-mortem in the agent's journal (process first, outcome second), and the
// token is followed for two minutes after the exit. Every few trades the agent reviews its recent record,
// picks its biggest leak and changes ONE setting, then judges that change on the next trades and keeps it
// or reverts it. Learned settings live in the genome, so offspring inherit them along with the lessons.
const LEARN = {
  REVIEW_EVERY: num('REVIEW_EVERY', 4), // closed trades between self-reviews
  MIN_TRADES: num('LEARN_MIN_TRADES', 8), // own closed trades before the first change; below this it only observes
  MEASURE: num('LEARN_MEASURE', 6), // trades opened after a change that it is judged on before it is kept or reverted
  WINDOW: num('LEARN_WINDOW', 20), // trades a review looks back over
  WATCH_S: num('WATCH_S', 120), // how long a token is followed after an exit
};
const pc = (x, d = 0) => (x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
const med = xs => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = xs => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const sdev = xs => { if (xs.length < 2) return 0; const m = mean(xs); return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)); };
const GPCT = new Set(['speed', 'slip', 'mom', 'maxFromAth', 'minFromAth', 'pMin', 'pMax', 'exitProgress', 'tp', 'sl', 'trailArm', 'trail', 'sizePct']);
const gfmt = (k, v) => (GPCT.has(k) ? Math.round(v * 100) + '%' : /S$/.test(k) ? Math.round(v) + 's' : (+v).toFixed(1) + ' SOL');
const GNAME = { speed: 'fee level', slip: 'slippage tolerance', mom: 'min momentum', inflow: 'min inflow', tp: 'take profit', sl: 'stop loss', trailArm: 'trail arms at', trail: 'trail gives back', maxHoldS: 'max hold', sizePct: 'position size', maxAgeS: 'max token age', pMin: 'min bonded', minLiq: 'min liquidity' };
const lc = s => s.charAt(0).toLowerCase() + s.slice(1);

function ensureLearn(a) {
  a.journal ||= []; a.book ||= []; a.lessons ||= [];
  a.learn ||= { reviews: 0, changes: 0, kept: 0, reverted: 0, reviewAt: a.closed || 0, test: null, blocked: {}, warned: false };
  a.learn.w ||= emptyWin();
  return a;
}
const emptyWin = () => ({ sent: 0, landed: 0, failed: 0, expired: 0, txFees: 0, vol: 0, drift: 0, buyNet: 0 });
function jot(a, kind, text, extra) {
  const e = { id: ++seq.j, t: now(), kind, text, ...extra };
  a.journal.push(e); if (a.journal.length > 150) a.journal.shift();
  return e;
}
function addLesson(a, k, text, src = a.name) {
  a.lessons = a.lessons.filter(l => l.k !== k);
  a.lessons.push({ k, text, src, t: now() }); if (a.lessons.length > 6) a.lessons.shift();
}
function inherit(child, parents) {
  for (const p of parents) for (const l of p.lessons || []) if (!child.lessons.some(x => x.k === l.k)) child.lessons.push({ ...l, src: l.src || p.name, inherited: true });
  child.lessons = child.lessons.slice(-6);
}
// Change one gene, kept inside its range. Returns the new value, or null if it could not move.
function setGene(a, k, v) {
  const from = a.genes[k], g = fixGenes({ ...a.genes, [k]: v }, a.squad);
  if (!(Math.abs(g[k] - from) > 1e-9)) return null;
  a.genes = g; return g[k];
}

// What the agent saw when it bought: the evidence behind the entry.
function entrySetup(a, t) {
  const f = feat(t, a.genes.momWin);
  return { chg: r4(f.chg), inflow: r4(f.inflow), win: a.genes.momWin, mcap: Math.round(t.mcap), ageS: Math.round((now() - t.createdAt) / 1000), prog: r4(t.progress || 0), fromAth: r4(t.ath ? 1 - t.price / t.ath : 0), venue: t.venue, px: t.price };
}
const setupText = (a, ef) => ef ? `bought on ${pc(ef.chg)} over ${ef.win}s with ${ef.inflow.toFixed(1)} SOL net inflow, mcap ${ef.mcap} SOL, token ${ef.ageS < 120 ? ef.ageS + 's' : Math.round(ef.ageS / 60) + ' min'} old` +
  (ef.venue === 'curve' ? `, ${Math.round(ef.prog * 100)}% bonded` : ', on PumpSwap') + (ef.fromAth > 0.02 ? `, ${pc(-ef.fromAth)} off its high` : ', at its high') : 'entry details not recorded (opened before journals existed)';

// Post-mortem: classify the decision separately from the outcome, then follow the token after the exit.
function postMortem(a, p, t, reason, pnl) {
  ensureLearn(a);
  const g = a.genes, ret = pnl / p.solIn, mfe = p.peakRet || 0, mae = Math.min(p.minRet ?? 0, ret), heldS = Math.round((now() - p.openedAt) / 1000);
  let quad, note;
  if (reason === 'terminated') { quad = 'forced exit'; note = 'Closed because the agent was shut down.'; }
  else if (ret > 0) {
    if (mae <= -0.8 * g.sl) { quad = 'bad decision, good outcome'; note = `Nearly hit the stop (${pc(mae)}) before it paid. Luck, not edge: a few more like this and the entry rules need work.`; }
    else {
      quad = 'good decision, good outcome';
      note = reason === 'take-profit' ? `Hit the ${pc(g.tp)} target as planned.` : reason === 'trailing stop' ? `Trailing stop banked ${pc(ret)} of a ${pc(mfe)} peak.` : `Closed green on a ${reason}.`;
    }
  } else if (ret < -g.sl - 0.12) { quad = 'good decision, bad outcome'; note = `Slipped past the ${pc(-g.sl)} stop to ${pc(ret)}: ${reason === 'no price' ? 'the market vanished' : 'price gapped between ticks'}. Liquidity risk, not a broken rule.`; }
  else if (mfe >= Math.max(0.08, g.trailArm * 0.5)) { quad = 'bad decision, bad outcome'; note = `Was up ${pc(mfe)} and finished ${pc(ret)}. My exit rules let a winner turn into a loser.`; }
  else if (reason === 'stop-loss' && mfe < 0.03) { quad = 'good decision, bad outcome'; note = 'Never went green; the stop capped the loss as planned. One of these is variance; a run of them means my entries are weak.'; }
  else if (reason === 'time exit') { quad = 'good decision, bad outcome'; note = `Went nowhere in ${heldS}s and fees made it a small loss.`; }
  else { quad = 'good decision, bad outcome'; note = `Loss within plan (${reason}).`; }
  const watch = reason !== 'terminated' && priced(t);
  const rec = { id: ++seq.j, t: now(), sym: p.sym, mint: p.mint, reason, ret: r4(ret), pnl: r4(pnl), heldS, mfe: r4(mfe), mae: r4(mae), quad, ef: p.ef || null,
    exitPx: watch ? t.price : 0, opened: p.openedAt, tokens: p.tokens, netIn: p.netIn ?? 0, venue: t?.venue, basis: p.solIn + (p.txIn ?? 0), watchUntil: watch ? now() + LEARN.WATCH_S * 1000 : 0, aMax: 0, aMin: 0, aEntryMax: null, watched: false };
  a.book.push(rec); if (a.book.length > 60) a.book.shift();
  const left = Math.max(0, LEARN.REVIEW_EVERY - (a.closed - a.learn.reviewAt));
  const ex = [];
  if (p.txIn !== undefined) ex.push(`${(p.txIn + (p.txOut || 0)).toFixed(4)} SOL network, priority and tip fees`);
  if (p.slipIn !== undefined) ex.push(`entry ${pc(-p.slipIn, 1)} vs the price I saw (impact + delay)`);
  if (p.fails) ex.push(`${p.fails} sell attempt${p.fails > 1 ? 's' : ''} failed on slippage first (${(p.failCost || 0).toFixed(4)} SOL)`);
  jot(a, 'trade', note, { exec: ex.length ? 'Execution: ' + ex.join(', ') + '.' : '', ref: rec.id, sym: p.sym, ret: rec.ret, pnl: rec.pnl, reason, quad, heldS, mfe: rec.mfe, mae: rec.mae, setup: setupText(a, p.ef), watching: watch,
    next: reason === 'terminated' ? '' : `No change from one trade; it goes into the next review${left ? ` (in ${left} trade${left > 1 ? 's' : ''})` : ''}.` });
}
function watchExits() {
  for (const a of allAgents()) {
    if (!a.alive) continue;
    for (const r of a.book) {
      if (!r.watchUntil) continue;
      const t = tokens.get(r.mint);
      if (priced(t) && r.exitPx > 0) {
        const m = t.price / r.exitPx - 1; r.aMax = Math.max(r.aMax, m); r.aMin = Math.min(r.aMin, m);
        if (r.basis > 0) { // had I held: what the position would be worth after every cost, vs what it cost me
          const val = quoteSell(t, r.tokens, t.venue === r.venue ? r.netIn : 0) * (1 - CFG.PLATFORM_FEE) - CFG.BASE_FEE_LAMPORTS / 1e9;
          r.aEntryMax = Math.max(r.aEntryMax ?? -1, val / r.basis - 1);
        }
      }
      if (now() >= r.watchUntil || !t || t.dead) {
        const secs = Math.round((now() - r.t) / 1000);
        r.watchUntil = 0; r.watched = true;
        let txt;
        if (r.ret > 0 && r.aMax >= 0.3) txt = `Sold too early: it ran another ${pc(r.aMax)} within ${secs}s.`;
        else if (r.reason === 'stop-loss' && r.aEntryMax > 0.02) txt = `Shaken out: had I held, I'd have been back above breakeven (${pc(r.aEntryMax)}) within ${secs}s.`;
        else if (r.aMin <= -0.25) txt = `Good exit: it fell another ${pc(r.aMin)} within ${secs}s.`;
        else txt = `Moved ${pc(r.aMax)} / ${pc(r.aMin)} in the next ${secs}s: the exit didn't cost much either way.`;
        const e = a.journal.find(x => x.ref === r.id);
        if (e) { e.after = txt; e.watching = false; }
      }
    }
  }
}

function recStats(W) {
  const wins = W.filter(r => r.ret > 0), losses = W.filter(r => r.ret <= 0);
  const gw = wins.reduce((s, r) => s + r.pnl, 0), gl = -losses.reduce((s, r) => s + r.pnl, 0);
  let run = 0, streak = 0; for (const r of W) { run = r.ret <= 0 ? run + 1 : 0; streak = Math.max(streak, run); }
  const reasons = {}; for (const r of W) reasons[r.reason] = (reasons[r.reason] || 0) + 1;
  return { n: W.length, nWins: wins.length, nLosses: losses.length, wr: W.length ? wins.length / W.length : 0, avg: mean(W.map(r => r.ret)), avgWin: mean(wins.map(r => r.ret)), avgLoss: mean(losses.map(r => r.ret)),
    pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : 0, streak, reasons, badCalls: W.filter(r => /^bad decision/.test(r.quad)).length };
}
// Look for leaks in the recent record. Each finding proposes one gene change, most important first.
function diagnose(a, W) {
  const g = a.genes, R = GENES[a.squad], span = k => R[k][1] - R[k][0], out = [];
  const add = (key, gene, to, why, lesson) => out.push({ key, gene, to, why, lesson });
  const withEf = W.filter(r => r.ef), wins = withEf.filter(r => r.ret > 0), losses = withEf.filter(r => r.ret <= 0);
  // 1. entries: did winners come on stronger momentum or more buying than losers?
  if (wins.length >= 3 && losses.length >= 3) {
    const mW = med(wins.map(r => r.ef.chg)), mL = med(losses.map(r => r.ef.chg)), mid = (mW + mL) / 2;
    if (mW - mL >= 0.05 && g.mom < mid) add('entry-momentum', 'mom', g.mom + clamp(0.5 * (mid - g.mom), 0.01, 0.12 * span('mom')), `Winners were bought on ${pc(mW)} momentum (median of ${wins.length}), losers on ${pc(mL)} (median of ${losses.length}).`, `Stronger momentum at entry paid: winners ${pc(mW)} vs losers ${pc(mL)}.`);
    const iW = med(wins.map(r => r.ef.inflow)), iL = med(losses.map(r => r.ef.inflow)), imid = (iW + iL) / 2;
    if (iW - iL >= 0.5 && g.inflow < imid) add('entry-inflow', 'inflow', g.inflow + clamp(0.5 * (imid - g.inflow), 0.1, 0.12 * span('inflow')), `Winners had ${iW.toFixed(1)} SOL of net buying at entry (median), losers ${iL.toFixed(1)} SOL.`, `Real buying pressure at entry separated winners (${iW.toFixed(1)} SOL) from losers (${iL.toFixed(1)} SOL).`);
  }
  const L = W.filter(r => r.ret <= 0), ng = L.filter(r => r.mfe < 0.03);
  if (L.length >= 4 && ng.length / L.length >= 0.6 && (W.length - L.length) / W.length < 0.45)
    add('never-green', 'mom', g.mom + 0.08 * span('mom'), `${ng.length} of ${L.length} losers never went green after I bought.`, 'Most of my losers never went green: my entry fires on weak or late moves.');
  // 2. exits: winners that turned into losers
  const gb = W.filter(r => r.mfe >= 0.08 && r.ret <= r.mfe * 0.33);
  if (gb.length >= 3 && gb.length / W.length >= 0.25) {
    const pk = med(gb.map(r => r.mfe));
    if (pk < g.trailArm) add('giveback', 'trailArm', Math.max(pk * 0.8, R.trailArm[0]), `${gb.length} trades were up a median ${pc(pk)} and gave most of it back; my trailing stop only arms at ${pc(g.trailArm)}, so it never kicked in.`, `I let ${gb.length} winners slip away: lock gains in sooner.`);
    else add('giveback', 'trail', g.trail * 0.75, `${gb.length} trades were up a median ${pc(pk)} and gave most of it back through a ${pc(g.trail)} trailing stop.`, 'My trailing stop gave back too much: keep it tighter.');
  }
  // 3. stops: too tight (shaken out) or too loose (winners never need the room)
  const sls = W.filter(r => r.reason === 'stop-loss' && r.watched && r.aEntryMax != null), back = sls.filter(r => r.aEntryMax > 0.02);
  if (sls.length >= 3 && back.length / sls.length >= 0.5) add('shaken-out', 'sl', g.sl * 1.2, `Stopped out ${sls.length} times; ${back.length} of those came back above my entry within 2 minutes.`, 'My stop sat inside normal noise: price often recovered after stopping me out.');
  else {
    const Wn = W.filter(r => r.ret > 0), stops = W.filter(r => r.reason === 'stop-loss');
    if (Wn.length >= 4 && stops.length >= 3) {
      const dip = Math.min(...Wn.map(r => r.mae));
      if (-dip < g.sl * 0.5) add('loose-stop', 'sl', Math.max(-dip * 1.4, g.sl * 0.75), `None of my ${Wn.length} winners dipped below ${pc(dip)}, yet my stop sits at ${pc(-g.sl)} and ${stops.length} stop-losses averaged ${pc(mean(stops.map(r => r.ret)))}.`, `My winners barely dip first (worst ${pc(dip)}): cut losers sooner.`);
    }
  }
  // 4. selling too early
  const ex = W.filter(r => (r.reason === 'take-profit' || r.reason === 'trailing stop') && r.watched), ran = ex.filter(r => r.aMax >= 0.3);
  if (ex.length >= 3 && ran.length / ex.length >= 0.5) {
    const why = `After ${ran.length} of ${ex.length} profit exits, price ran another ${pc(med(ran.map(r => r.aMax)))} (median) within 2 minutes.`;
    if (ran.filter(r => r.reason === 'take-profit').length >= ran.length / 2) add('sold-early', 'tp', g.tp * 1.3, why, 'I sell winners too early: let them run further.');
    else add('sold-early', 'trail', g.trail * 1.2, why, 'My trailing stop shakes me out of runners: give them more room.');
  }
  // 5. dead money
  const te = W.filter(r => r.reason === 'time exit');
  if (te.length >= 4 && te.length / W.length >= 0.35 && med(te.map(r => Math.abs(r.ret))) < 0.06)
    add('dead-money', 'maxHoldS', g.maxHoldS * 0.7, `${te.length} trades hit my ${Math.round(g.maxHoldS)}s time limit going nowhere (median ${pc(med(te.map(r => r.ret)))}).`, 'Trades that go nowhere early rarely recover: exit faster.');
  // 6. execution: transactions failing on slippage, landing late, or fees eating the edge. These are plumbing
  // problems with a clear fix, so they go to the front of the queue.
  const x = a.learn.w, won = W.filter(r => r.pnl > 0).reduce((t, r) => t + r.pnl, 0), strategy = out.splice(0);
  if (x.sent >= 4 && x.failed / x.sent >= 0.3)
    add('slip-fails', 'slip', g.slip * 1.35, `${Math.round(x.failed)} of my last ${Math.round(x.sent)} transactions failed on slippage at a ${pc(g.slip)} tolerance.`, 'My slippage tolerance was too tight for how fast these tokens move: orders kept failing.');
  if ((x.landed >= 4 && x.buyNet > 0 && x.drift / x.buyNet >= 0.04) || (x.expired >= 3 && x.expired / (x.sent + x.expired) >= 0.3))
    add('late', 'speed', g.speed + 0.15, `Price moved ${pc(x.buyNet ? x.drift / x.buyNet : 0, 1)} against my buys before they landed, and ${Math.round(x.expired)} orders never landed.`, 'I landed late and paid up for it: a higher priority fee lands sooner.');
  if (x.landed >= 4 && x.vol > 0 && (x.txFees / x.vol >= 0.015 || (won > 0 && x.txFees >= 0.3 * won)))
    add('fees-heavy', 'speed', g.speed - 0.15, `Priority fees and tips came to ${x.txFees.toFixed(4)} SOL, ${pc(x.txFees / x.vol, 1)} of my volume${won > 0 ? ` and ${pc(x.txFees / won)} of my winning P&L` : ''}.`, 'Priority fees and tips were eating my edge: pay less for speed.');
  out.push(...strategy);
  return out;
}
function review(a) {
  const L = a.learn; L.reviews++; L.reviewAt = a.closed;
  const own = a.book.filter(r => r.reason !== 'terminated'), W = own.slice(-LEARN.WINDOW), s = recStats(W), notes = [];
  let settle = false;
  // 1. judge the change being tested
  if (L.test) {
    // Only trades opened after the change count: a trade entered before it says nothing about the new setting.
    const t = L.test, after = own.filter(r => (r.opened ?? r.t) > t.t);
    if (after.length >= LEARN.MEASURE) {
      // Keep a change only when the improvement beats the noise (one standard error); otherwise go back.
      // A lenient rule would keep about half of all changes even when settings don't matter, and genes would drift.
      const xs = after.map(r => r.ret), avg = mean(xs), bx = t.baseXs?.length > 1 ? t.baseXs : xs;
      const se = Math.sqrt(sdev(xs) ** 2 / xs.length + sdev(bx) ** 2 / bx.length), diff = avg - t.base;
      const span = `${pc(t.base, 1)} → ${pc(avg, 1)} per trade over ${after.length} trades, noise ±${pc(se, 1).replace('+', '')}`;
      if (diff > se) {
        L.kept++;
        addLesson(a, t.key, `${t.lesson} Changed ${t.label}: results improved beyond the noise (${span}).`);
        notes.push(`Kept ${t.label}: ${span}.`);
        log('learn', a.squad, a.name, `kept ${t.label} (${pc(t.base, 1)} → ${pc(avg, 1)}/trade)`);
      } else {
        for (const [k, v] of Object.entries(t.before)) setGene(a, k, v);
        L.reverted++; L.blocked[t.gene] = a.closed + 3 * LEARN.REVIEW_EVERY; settle = true;
        const worse = diff < -se;
        addLesson(a, t.key, `Tried ${t.label}: ${worse ? 'it made things worse' : 'no clear improvement'} (${span}), so I went back.`);
        notes.push(`Undid ${t.label}: ${worse ? 'worse' : 'not clearly better'} (${span}).`);
        log('learn', a.squad, a.name, `undid ${t.label} (${worse ? 'worse' : 'no clear gain'}: ${pc(t.base, 1)} → ${pc(avg, 1)}/trade)`);
      }
      L.test = null;
    } else notes.push(`Still testing ${t.label}: ${after.length} of ${LEARN.MEASURE} trades in.`);
  }
  // 2. start a new test: one change at a time, so its effect can be measured
  if (settle) notes.push('Letting results settle before the next change.');
  else if (!L.test) {
    const cands = diagnose(a, W).filter(c => !(L.blocked[c.gene] > a.closed));
    if (own.length < LEARN.MIN_TRADES) {
      notes.push(cands.length ? `Pattern to watch, not acting yet (${own.length} of ${LEARN.MIN_TRADES} trades needed): ${cands[0].why}` : `Observing: ${own.length} of ${LEARN.MIN_TRADES} trades before I change anything.`);
    } else {
      let done = false;
      for (const c of cands) {
        const from = a.genes[c.gene], to = setGene(a, c.gene, c.to);
        if (to === null) continue;
        const label = `${GNAME[c.gene] || c.gene} ${gfmt(c.gene, from)} → ${gfmt(c.gene, to)}`;
        const baseXs = own.slice(-2 * LEARN.MEASURE).map(r => r.ret), base = mean(baseXs);
        L.test = { t: now(), key: c.key, gene: c.gene, before: { [c.gene]: from }, base, baseXs, label, lesson: c.lesson };
        L.changes++;
        notes.push(`Change: ${label}. ${c.why} Baseline ${pc(base, 1)} per trade over my last ${Math.min(own.length, 2 * LEARN.MEASURE)} trades; I'll judge it after ${LEARN.MEASURE} trades.`);
        log('learn', a.squad, a.name, `testing ${label}. ${c.why}`);
        done = true; break;
      }
      if (!done) notes.push(cands.length ? 'No change: the fixes I found are at their limits or were just reverted.' : 'No change: nothing stands out beyond variance.');
    }
  }
  // 3. risk: size follows results. Not part of the test: return per trade does not depend on size.
  // Judged on trades since the last size change only, and never while a test runs (size moves fees and impact).
  const sinceSize = own.filter(r => (r.opened ?? r.t) > (L.sizeAt || 0));
  if (own.length >= LEARN.MIN_TRADES && !L.test && sinceSize.length >= 6) {
    const z = recStats(sinceSize), from = a.genes.sizePct; let to = null, why = '';
    const sd = Math.sqrt(mean(sinceSize.map(r => (r.ret - z.avg) ** 2))), t = sd > 0 ? z.avg / (sd / Math.sqrt(z.n)) : 0; // a hot streak is not evidence: growing size needs 20 trades and t >= 2
    if (sinceSize.length >= 20 && t >= 2 && z.avg > 0.03 && z.pf > 1.5 && a.maxDD < 0.2) { to = setGene(a, 'sizePct', from * 1.15); why = `the edge is holding (${pc(z.avg, 1)} per trade over ${z.n})`; }
    else if (z.avg < -0.03) { to = setGene(a, 'sizePct', from * 0.85); why = `results are negative (${pc(z.avg, 1)} per trade over ${z.n})`; }
    if (to !== null) { L.sizeAt = now(); notes.push(`Risk: position size ${gfmt('sizePct', from)} → ${gfmt('sizePct', to)} because ${why}.`); }
  }
  const exits = Object.entries(s.reasons).map(([k, v]) => `${v} ${k}`).join(', ');
  const x = L.w, execLine = x.sent + x.expired >= 1 ? ` Execution: ${Math.round(x.landed)} of ${Math.round(x.sent)} transactions landed${x.failed >= 1 ? `, ${Math.round(x.failed)} failed on slippage` : ''}${x.expired >= 1 ? `, ${Math.round(x.expired)} orders never landed` : ''}; ${x.txFees.toFixed(4)} SOL in network, priority and tip fees${x.vol ? ` (${pc(x.txFees / x.vol, 1)} of volume)` : ''}.` : '';
  for (const k of Object.keys(L.w)) L.w[k] *= 0.5; // rolling window: older execution stats fade
  jot(a, 'review', `Review #${L.reviews}, last ${s.n} trades: win rate ${Math.round(s.wr * 100)}%, ${pc(s.avg, 1)} per trade, profit factor ${Number.isFinite(s.pf) ? s.pf.toFixed(2) : 'no losses'}, avg win ${s.nWins ? pc(s.avgWin) : 'n/a'}, avg loss ${s.nLosses ? pc(s.avgLoss) : 'n/a'}, worst losing streak ${s.streak}. Exits: ${exits || 'none'}.${s.badCalls ? ` ${s.badCalls} flagged as bad decisions.` : ''}${execLine}`, { notes });
}
// No setups while squad-mates are trading: widen the net a little rather than wait to be culled.
function adaptIdle(a) {
  const R = GENES[a.squad], parts = [];
  const moves = [['mom', -0.1 * (R.mom[1] - R.mom[0])], ['inflow', -0.15 * (R.inflow[1] - R.inflow[0])]];
  if (a.squad === 'NEW') moves.push(['maxAgeS', 0.3 * a.genes.maxAgeS]);
  if (a.squad === 'FINAL') moves.push(['pMin', -0.05]);
  if (a.squad === 'MIGRATED') moves.push(['minLiq', -0.2 * a.genes.minLiq]);
  for (const [k, d] of moves) { const from = a.genes[k], to = setGene(a, k, from + d); if (to !== null) parts.push(`${GNAME[k]} ${gfmt(k, from)} → ${gfmt(k, to)}`); }
  const msg = parts.length ? `No trades this round while squad-mates traded. Loosening my entry rules: ${parts.join(', ')}.` : 'No trades this round while squad-mates traded, and my entry rules are already as loose as they go.';
  jot(a, 'adapt', msg); log('learn', a.squad, a.name, lc(msg));
}
function learnTick() {
  watchExits();
  for (const a of agents) {
    if (!a.alive) continue;
    ensureLearn(a);
    if (a.closed - a.learn.reviewAt >= LEARN.REVIEW_EVERY) review(a);
    const dd = 1 - a.eq / a.capital;
    if (dd >= 0.25 && !a.learn.warned) {
      a.learn.warned = true;
      const from = a.genes.sizePct, to = setGene(a, 'sizePct', from * 0.7);
      const msg = `Down ${pc(-dd)} of capital; ${pc(-CFG.KILL_DRAWDOWN)} gets me shut down.${to !== null ? ` Cutting position size ${gfmt('sizePct', from)} → ${gfmt('sizePct', to)} to survive.` : ''}`;
      jot(a, 'risk', msg); log('learn', a.squad, a.name, lc(msg));
    } else if (dd < 0.1) a.learn.warned = false;
  }
}

function universeOk(a, t) {
  const g = a.genes;
  if (!priced(t) || now() - t.updatedAt > 6000) return false;
  if ((now() - t.firstSeen) / 1000 < Math.min(g.momWin * 0.5, 30)) return false;
  if (a.squad === 'NEW') {
    if (t.venue !== 'curve' || (now() - t.createdAt) / 1000 > g.maxAgeS || t.progress >= 0.6) return false;
    if (t.mcap < g.minMcap || t.mcap > g.maxMcap) return false;
  } else if (a.squad === 'FINAL') {
    if (t.venue !== 'curve' || t.progress < g.pMin || t.progress > g.pMax) return false;
  } else {
    if (t.venue !== 'amm' || (now() - (t.migratedAt || t.createdAt)) / 1000 > g.maxAgeS || t.quoteR < g.minLiq) return false;
  }
  return true;
}
function wantsEntry(a, t) {
  if (!universeOk(a, t)) return false;
  const g = a.genes, f = feat(t, g.momWin);
  const fromAth = t.ath ? 1 - t.price / t.ath : 0;
  if (a.squad === 'MIGRATED' && fromAth < g.minFromAth) return false;
  return f.chg >= g.mom && f.inflow >= g.inflow && fromAth <= g.maxFromAth;
}
function exitReason(a, p) {
  const t = tokens.get(p.mint), g = a.genes;
  const held = (now() - p.openedAt) / 1000;
  if (!priced(t)) {
    if (t && t.migrating && !t.dead) return null; // wait for the PumpSwap pool
    return held > 120 ? 'no price' : null;
  }
  const ret = (posValue(p, a) - (p.rent || 0)) / p.solIn - 1;
  p.ret = ret; p.peakRet = Math.max(p.peakRet, ret); p.minRet = Math.min(p.minRet ?? 0, ret);
  if (ret <= -g.sl) return 'stop-loss';
  if (ret >= g.tp) return 'take-profit';
  if (p.peakRet >= g.trailArm && (1 + ret) / (1 + p.peakRet) - 1 <= -g.trail) return 'trailing stop';
  if (held >= g.maxHoldS) return 'time exit';
  if (a.squad === 'FINAL' && t.venue === 'curve' && g.exitProgress < 1 && t.progress >= g.exitProgress) return 'pre-migration exit';
  return null;
}
function recordTrade(a, side, t, sol, amount, reason, pnl, ret, x) {
  if (a.live) { liveNote(side); if (side === 'BUY' || side === 'SELL') liveOutbox(a, side, t, sol, amount, reason); L.trades.push({ t: now(), agent: a.name, squad: a.squad, side, sym: t?.sym || '?', mint: t?.mint || '', sol: r4(sol), mcap: t ? Math.round(t.mcap * 10) / 10 : 0, venue: t?.venue || '', reason, pnl: pnl === undefined ? undefined : r4(pnl), ret: ret === undefined ? undefined : r4(ret), ...x }); if (L.trades.length > 1000) L.trades.shift(); return; } // live trades have their own tape
  trades.push({ t: now(), agent: a.name, squad: a.squad, side, sym: t?.sym || '?', mint: t?.mint || '', sol: r4(sol), mcap: t ? Math.round(t.mcap * 10) / 10 : 0, venue: t?.venue || '', reason, pnl: pnl === undefined ? undefined : r4(pnl), ret: ret === undefined ? undefined : r4(ret), ...x });
  if (side === 'BUY' && t && t.fxAt) trades[trades.length - 1].fx = fxOf(t); // what was known about the token's holders and creator when it was bought
  if (trades.length > 5000) trades.shift();
}
// A tick-by-tick order: it lands with a probability set by the agent's speed gene, or keeps waiting. Once it lands it
// is checked against the quote the agent saw when it decided; past the slippage tolerance the transaction fails.
// Returns 'done' (filled, failed or dropped) or 'wait'.
// Survival awareness in the sizing itself: the closer an agent is to the kill line, and the more of its own peak it has given back, the smaller it bets.
function riskGovernor(a) {
  const e = equity(a), toKill = Math.max(0, 1 - e / a.capital) / CFG.KILL_DRAWDOWN, fromPeak = a.peakEq > a.capital * 1.05 ? Math.max(0, 1 - e / a.peakEq) / 0.3 : 0;
  return Math.max(0.35, 1 - Math.max(toKill, fromPeak));
}
function tryBuy(a, o) {
  const t = tokens.get(o.mint), c = ensureCost(a), w = a.learn.w;
  if (!priced(t) || a.positions.has(o.mint) || a.positions.size >= a.genes.maxOpen) return 'done';
  if (a.live && !liveEntryOpen()) return 'done'; // halted or switched off since the order was queued
  const fees = txFees(a, t.venue), rent = CFG.ATA_RENT;
  const acct0 = a.accts && a.accts[t.venue] ? 0 : CFG.ACCT_RENT; // the first buy per program also pays for the account: size must leave room for it
  let size = Math.min(equity(a) * a.genes.sizePct * riskGovernor(a), a.cash - fees.total - rent - acct0);
  if (a.live) size = Math.min(size, liveTradeCap(), liveRoom()); // scaled to the live balance: a percentage of it, an absolute cap, and a cap on everything open
  if (size < CFG.MIN_ORDER_SOL) return 'done';
  if (!lands(a)) {
    if (++o.tries >= CFG.ORDER_TTL) { c.expired++; w.expired++; return 'done'; }
    return 'wait';
  }
  c.sent++; w.sent++;
  let plat = size * CFG.PLATFORM_FEE, into = size - plat;
  const fee = feeOf(t), amount0 = quoteBuy(t, into); // amount0: tokens the landing reserves would give
  if (t.venue === 'curve' && amount0 >= t.rTok - 1e-6) { // the curve sells out: pay only for the tokens that were left
    const need = (t.vSol * t.vTok / (t.vTok - amount0) - t.vSol) / (1 - fee);
    if (need < into) { into = need; size = into / (1 - CFG.PLATFORM_FEE); plat = size - into; }
  }
  const expect = o.snap ? quoteBuy(o.snap, into) : amount0;
  if (!(amount0 > 0)) { c.sent--; w.sent--; return 'done'; }
  if (amount0 < expect * (1 - a.genes.slip)) { // the price ran past the tolerance: the buy fails on chain
    payFailed(a, fees);
    a.cooldown.set(t.mint, now() - 15 * 60e3 + 20e3); // don't chase it again for 20 s
    recordTrade(a, 'FAIL', t, 0, 0, `buy failed: price moved ${pc(expect / amount0 - 1)} > ${pc(a.genes.slip)} tolerance`, undefined, undefined, { fee: r4(fees.base + fees.pri) });
    return 'done';
  }
  const amount = o.snap && o.snap.venue === t.venue ? fillCap(amount0, expect) : amount0; // what the fill model credits
  const net = into * (1 - fee), px0 = o.snap?.price || t.price, pxL = t.price * amount0 / amount; // pxL: landing price as filled (= t.price in 'current')
  a.accts ||= {}; const acct = a.accts[t.venue] ? 0 : CFG.ACCT_RENT; a.accts[t.venue] = 1; // pump.fun's volume tracker, once per program
  c.accounts = (c.accounts || 0) + acct;
  c.landed++; c.dex += into * fee; c.platform += plat; c.base += fees.base; c.pri += fees.pri; c.tip += fees.tip;
  c.impact += net - amount * pxL; c.drift += amount * (pxL - px0);
  w.landed++; w.txFees += fees.total; w.vol += size; w.drift += amount * (pxL - px0); w.buyNet += net;
  a.cash -= size + fees.total + rent + acct; a.fees += into * fee + plat + fees.total + acct;
  a.positions.set(t.mint, { mint: t.mint, sym: t.sym, tokens: amount, solIn: size, netIn: net, txIn: fees.total, rent, failCost: 0, fails: 0, acct, openedAt: now(), peakRet: 0, minRet: 0, ret: 0, entryMcap: t.mcap, entryVenue: t.venue, ef: o.ef || entrySetup(a, t), slipIn: r4(1 - amount * px0 / net) });
  a.tradesWindow++; a.cooldown.set(t.mint, now());
  recordTrade(a, 'BUY', t, size, amount, o.reason, undefined, undefined, { fee: r4(fees.total), slip: r4(1 - amount * px0 / net), wait: o.tries });
  return 'done';
}
function trySell(a, o, force = false) {
  const p = a.positions.get(o.mint), c = ensureCost(a), w = a.learn.w;
  if (!p) return 'done';
  const t = tokens.get(o.mint);
  if (!priced(t)) {
    if (!force && o.reason !== 'no price' && t && !t.dead) return 'wait'; // mid-migration: wait for the pool. A dead or missing token is closed at the last mark below
    // The market vanished: close at the last mark, cut in half if the token is dead.
    const proceeds = Math.max(0, p.lastValue ?? 0) * (t?.dead ? 0.5 : 1);
    return closePosition(a, p, t, o.reason, proceeds, 0, null);
  }
  const fees = txFees(a, t.venue);
  if (!force && !lands(a)) { o.tries++; return 'wait'; }
  c.sent++; w.sent++;
  const fee = feeOf(t), netIn = p.netIn ?? p.solIn * (1 - fee);
  const gross0 = quoteSell(t, p.tokens, netIn), expect = o.snap ? quoteSell(o.snap, p.tokens, netIn) : gross0; // gross0: SOL the landing reserves would pay
  // An exit that keeps failing widens its own tolerance (x3 after one failure, x5 after two, up to 90%): being stuck in a falling coin costs more than a worse fill.
  const sellTol = Math.min(0.9, a.genes.slip * (1 + 2 * (p.fails || 0)));
  if (!force && gross0 < expect * (1 - sellTol)) { // dumped past the tolerance: the sell fails, the position stays
    const cost = payFailed(a, fees); p.failCost = (p.failCost || 0) + cost; p.fails = (p.fails || 0) + 1;
    recordTrade(a, 'FAIL', t, 0, 0, `sell failed (${o.reason}): price moved ${pc(gross0 / expect - 1)}, past ${pc(-sellTol)} tolerance`, undefined, undefined, { fee: r4(cost) });
    return 'done'; // the exit rule fires again next tick with a fresh quote
  }
  const gross = o.snap && o.snap.venue === t.venue ? fillCap(gross0, expect) : gross0; // what the fill model credits
  const plat = gross * CFG.PLATFORM_FEE, pre = gross / (1 - fee);
  const px0 = o.snap ? adjPx(o.snap, netIn) : adjPx(t, netIn), pxNow0 = adjPx(t, netIn), pxNow = pxNow0 * (gross0 > 0 ? gross / gross0 : 1); // pxNow: landing price as filled
  c.landed++; c.dex += pre - gross; c.platform += plat; c.base += fees.base; c.pri += fees.pri; c.tip += fees.tip;
  c.impact += p.tokens * pxNow0 - gross0 / (1 - fee); c.drift += p.tokens * (px0 - pxNow);
  w.landed++; w.txFees += fees.total; w.vol += gross;
  a.fees += pre - gross + plat + fees.total;
  return closePosition(a, p, t, o.reason, gross - plat - fees.total + (p.rent || 0), fees.total, { fee: r4(fees.total), slip: r4(1 - pre / (p.tokens * px0)), wait: o.tries });
}
// proceeds = SOL back in the wallet (rent refund included)
function closePosition(a, p, t, reason, proceeds, sellFees, x) {
  // A near-worthless exit can net less than the sell fees: a wallet cannot pay more than it holds, so an agent with no spare cash pays only what is left (cash never goes below zero).
  if (proceeds < 0) proceeds = Math.max(proceeds, -Math.max(0, a.cash));
  a.cash += proceeds;
  const pnl = proceeds - (p.rent || 0) - (p.solIn + (p.txIn ?? 0.0015)) - (p.failCost || 0) - (p.acct || 0);
  const was = a.closed, prevBest = bestOf(a); // before this trade is counted
  a.realized += pnl; a.closed++; pnl > 0 ? a.wins++ : a.losses++; a.failClosed = (a.failClosed || 0) + (p.failCost || 0);
  if (a.rs) { const r = pnl / p.solIn; if (Number.isFinite(r)) { a.rs.n++; a.rs.s += r; a.rs.ss += r * r; } } // a missed trade leaves rs.n behind tierClosed: tierTStat then falls back to the book
  if (prevBest !== null || was === (a.base?.closed || 0)) a.bestPnl = Math.max(prevBest ?? -Infinity, pnl);
  if (tierOf(a) === 0 && tierClosed(a) === CFG.MIN_TRADES_TO_JUDGE) { // record complete: it opens nothing new, settles what it holds, then the first exam decides
    a.testedAt = now();
    log('info', a.squad, a.name, `finished testing after ${a.closed} trades (realized ${a.realized >= 0 ? '+' : ''}${a.realized.toFixed(3)} SOL): the first exam decides`);
    jot(a, 'note', `Finished testing: ${a.closed} closed trades, realized ${a.realized >= 0 ? '+' : ''}${a.realized.toFixed(3)} SOL. Ahead of my capital and still ahead without my best trade means I move up to tier 1; anything else means I am shut down.`);
  }
  a.positions.delete(p.mint); a.tradesWindow++; p.txOut = sellFees;
  recordTrade(a, 'SELL', t || { sym: p.sym, mint: p.mint, mcap: 0, venue: p.entryVenue }, proceeds - (p.rent || 0) + sellFees, p.tokens, reason, pnl, pnl / p.solIn, x || undefined);
  postMortem(a, p, t, reason, pnl);
  return 'done';
}
// kept for the kill path and older callers
const fillSell = (a, o, force = false) => trySell(a, o, force) === 'done';

function decide() {
  const pool = [...tokens.values()].filter(t => priced(t) && !(CFG.SKIP_MAYHEM && t.mayhem)); // mayhem-mode coins are never bought
  for (const a of allAgents()) {
    if (!a.alive) continue;
    for (const p of a.positions.values()) {
      if (a.pending.some(o => o.mint === p.mint)) continue;
      const r = exitReason(a, p);
      if (r) { const t = tokens.get(p.mint); a.pending.push({ side: 'SELL', mint: p.mint, reason: r, snap: priced(t) ? snapOf(t) : null, tries: 0 }); }
    }
    const openSlots = a.genes.maxOpen - a.positions.size - a.pending.filter(o => o.side === 'BUY').length;
    if (openSlots <= 0 || a.cash < CFG.MIN_ORDER_SOL + 0.01 || examDue(a) || (a.live && !liveEntryOpen())) continue; // an agent whose exam is due opens nothing new: it settles its trades, then sits the exam
    let best = null, bestMom = -Infinity;
    for (const t of pool) {
      if (a.positions.has(t.mint) || a.pending.some(o => o.mint === t.mint) || now() - (a.cooldown.get(t.mint) || 0) < 15 * 60e3) continue;
      if (!wantsEntry(a, t)) continue;
      const m = feat(t, a.genes.momWin).chg;
      if (m > bestMom) { bestMom = m; best = t; }
    }
    if (best) a.pending.push({ side: 'BUY', mint: best.mint, reason: `${(bestMom * 100).toFixed(0)}% / ${a.genes.momWin}s, mcap ${best.mcap.toFixed(0)} SOL`, snap: snapOf(best), ef: entrySetup(a, best), tries: 0 });
  }
}
function executePending() {
  for (const a of allAgents()) {
    if (!a.alive || !a.pending.length) continue;
    const keep = [];
    for (const o of a.pending) if ((o.side === 'BUY' ? tryBuy(a, o) : trySell(a, o)) === 'wait') keep.push(o);
    a.pending = keep;
  }
}

// ---------------------------------------------------------------- evolution
function kill(a, cause) {
  for (const p of [...a.positions.values()]) fillSell(a, { mint: p.mint, reason: 'terminated' }, true);
  a.eq = equity(a); a.alive = false; a.diedAt = now(); a.cause = cause; a.pending = [];
  jot(a, 'note', `Shut down: ${cause}. Final ROI ${pc(roi(a), 1)} over ${a.closed} trades.`);
  graveyard.push(summary(a, false, 0)); const gy = graveyard[graveyard.length - 1]; gy.pnl = r4(lifePnl(a)); addDead(deadAgg, { ...gy, pnl: lifePnl(a) }); // the whole career, banked profit included; exact, not the 4-decimal display value
  if (graveyard.length > 300) graveyard.shift();
  log('kill', a.squad, a.name, `terminated: ${cause} (ROI ${(roi(a) * 100).toFixed(1)}%, ${a.closed} trades)`);
  agents = agents.filter(x => x !== a);
  if (!a.exam1) (fillWhy[a.squad] ||= []).push({ name: a.name, moved: false }); // an agent that died before passing the first exam leaves an untested seat; later deaths do not
  (deathLog[a.squad] ||= []).push(`${a.name}: ${cause.replace(/\s*\(.*/, '')}`); if (deathLog[a.squad].length > 12) deathLog[a.squad].shift();
}
const deathLog = {}; // squad -> the last causes of death, told to every newcomer
function spawn(squad, why, fill = false) {
  const reason = fill ? (why ? `filling the untested rung after ${why} moved up` : `keeping ${slotsOf(squad)} untested agents in the squad`) : (why ? `replacing ${why}` : `keeping ${slotsOf(squad)} untested agents in the squad`);
  const elite = agents.filter(x => x.alive && x.squad === squad && breedOk(x)).sort((x, y) => tierOf(y) - tierOf(x) || lifePnl(y) - lifePnl(x)); // not bred from one lucky trade; tier 2 parents first
  let a;
  if (elite.length && Math.random() < 0.7) {
    const A = elite[0], B = elite[1] || elite[0];
    a = newAgent(squad, mutate(crossover(A.genes, B.genes), squad), [...new Set([A.name, B.name])], Math.max(A.gen, B.gen) + 1, 'Bred');
    inherit(a, [...new Set([A, B])]);
    jot(a, 'note', `Born from ${a.parents.join(' × ')} (gen ${a.gen}), ${reason}. Started with a mix of their genomes, including settings they had learned${a.lessons.length ? `, and ${a.lessons.length} of their lessons` : ''}.`);
    log('spawn', squad, a.name, `born from ${a.parents.join(' x ')} (gen ${a.gen}), ${reason}`);
  } else {
    a = newAgent(squad, randomGenes(squad), [], 1, 'Random');
    jot(a, 'note', `Fresh random genome, ${reason}. No inherited lessons.`);
    log('spawn', squad, a.name, `fresh random genome, ${reason}`);
  }
  jot(a, 'note', `The ladder: I start untested. After ${CFG.MIN_TRADES_TO_JUDGE} closed trades I am shut down unless I am ahead of my capital and still ahead without my best trade; then I am tier 1. After ${CFG.TIER2_TRADES} closed trades I am shut down again unless I am ahead, still ahead without my best trade and my per-trade t-statistic is at least ${CFG.EXAM2_MIN_T}; then I am tier 2. Losing ${(CFG.EARLY_KILL_DD * 100).toFixed(0)}% of capital before tier 2, or a t-statistic of ${CFG.EARLY_KILL_T} or lower after ${CFG.EARLY_KILL_MIN_TRADES} trades, ends me early; losing ${(CFG.KILL_DRAWDOWN * 100).toFixed(0)}% of capital ends me at once at any tier.${deathLog[squad]?.length ? ` Recently shut down in my squad: ${deathLog[squad].slice(-3).join('; ')}.` : ''}`);
  return a;
}
// The bottom rung always stays full: each agent that moves up a tier or is shut down is replaced by a newcomer in the same squad.
function topUpUntested() {
  for (const squad of Object.keys(SQUADS)) {
    const live = agents.filter(a => a.alive && a.squad === squad);
    let fresh = live.filter(untested).length, total = live.length;
    const want = slotsOf(squad), cap = capOf(squad); // a squad over its slot count or its cap (an older save) simply is not refilled until it is back under
    while (fresh < want && total < cap) { const w = fillWhy[squad]?.shift(); spawn(squad, w ? w.name : null, !!(w && w.moved)); fresh++; total++; }
    if (fillWhy[squad]?.length > 40) fillWhy[squad].length = 0;
  }
}
// The two exams. Runs every tick. An agent whose exam is due stops opening trades (see decide), settles what it holds, and is judged on cash alone.
// Passing = a FRESH START at the next tier (see promote); failing = shut down.
function ladder() {
  for (const a of [...agents]) {
    if (!a.alive) continue;
    const early = earlyKillWhy(a); // a clearly losing agent is not carried to its exam (open positions are sold by kill)
    if (early) { kill(a, early); continue; }
    if (!examDue(a)) continue;
    if (a.positions.size || a.pending.length) continue;
    a.eq = equity(a);
    const tier = tierOf(a), pnl = a.eq - a.capital, rr = tierRealized(a), tc = tierClosed(a);
    const real = `${rr >= 0 ? '+' : ''}${rr.toFixed(3)} SOL realized, ${pnl >= 0 ? '+' : ''}${pnl.toFixed(3)} SOL in total`;
    const [pass, why] = examVerdict(a);
    if (tier === 0) {
      if (pass) { (fillWhy[a.squad] ||= []).push({ name: a.name, moved: true }); promote(a, `passed the first exam after ${tc} trades (${real}), still ahead without its best trade`); }
      else kill(a, `failed the ${CFG.MIN_TRADES_TO_JUDGE}-trade exam: ${why} (${real})`);
    } else {
      if (pass) promote(a, `passed the second exam after ${tc} trades at tier 1 (${real}), still ahead without its best trade${Number.isFinite(CFG.EXAM2_MIN_T) ? `, t-statistic ${tierTStat(a).toFixed(2)}` : ''}`);
      else kill(a, `failed the ${CFG.TIER2_TRADES}-trade exam: ${why} (${real})`);
    }
  }
}
// Early kill (tiers 0 and 1): after EARLY_KILL_MIN_TRADES trades at the tier a t-statistic of EARLY_KILL_T or lower means the agent is losing on average beyond noise.
// (The equity-based -EARLY_KILL_DD rule runs every tick in riskCheck.)
function earlyKillWhy(a) {
  if (!(examNeed(a) > 0) || !(CFG.EARLY_KILL_MIN_TRADES > 0)) return null;
  const n = tierClosed(a); if (n < CFG.EARLY_KILL_MIN_TRADES) return null;
  const t = tierTStat(a);
  return t !== null && t <= CFG.EARLY_KILL_T ? `early kill: t-statistic ${t.toFixed(2)} over ${n} trades at tier ${tierOf(a)}, at or below ${CFG.EARLY_KILL_T}` : null;
}
// A promotion is a fresh start: the profit is banked, the account goes back to START_SOL, and the trade count, realized P&L, best trade, peak and
// drawdown restart. Genome, journal, lessons and name stay. The next exam then judges only what the agent does at its new tier, with the same
// bankroll every agent at that tier has had, and the kill line sits at 40% below the fresh bankroll.
function promote(a, why) {
  const from = tierOf(a), to = from + 1, earned = a.eq - a.capital; // champion top-ups sit in capital, not in profit
  a.career ||= [];
  a.career.push({ tier: from, closed: tierClosed(a), wins: a.wins - (a.base?.wins || 0), realized: r4(tierRealized(a)), pnl: r4(earned), fees: r4(a.fees - (a.base?.fees || 0)), maxDD: r4(a.maxDD), at: now() });
  if (a.career.length > 6) a.career.shift();
  a.banked = (a.banked || 0) + earned;
  a.capital = a.cash = a.eq = a.peakEq = CFG.START_SOL; a.maxDD = 0; a.bestPnl = null; a.idleEvals = 0; a.tradesWindow = 0;
  a.base = { closed: a.closed, wins: a.wins, losses: a.losses, realized: a.realized, fees: a.fees };
  a.rs = { n: 0, s: 0, ss: 0 };
  a.tier = to; a.tierAt = now(); if (to === 1) a.exam1 = now(); else a.exam2 = now();
  a.eqHist.push([now(), CFG.START_SOL]);
  log(to === 2 ? 'reward' : 'info', a.squad, a.name, `${why}: moves up to tier ${to} with a fresh ${CFG.START_SOL} SOL account (${earned >= 0 ? '+' : ''}${earned.toFixed(3)} SOL banked, ${r4(a.banked)} in all)`);
  jot(a, 'note', `Promoted to tier ${to}: ${why}. My profit of ${earned >= 0 ? '+' : ''}${earned.toFixed(3)} SOL is banked (${r4(a.banked)} in all) and I start again with ${CFG.START_SOL} SOL, a trade count of 0 and no best trade. ${to === 1 ? `My next exam comes after ${CFG.TIER2_TRADES} trades at this tier: ahead, still ahead without my best trade, and a t-statistic of at least ${CFG.EXAM2_MIN_T}.` : 'Tier 2 has no further exam, but the kill line is still 40% below this fresh account and I can still be cut when I fall behind.'}`);
}
function evaluate() {
  evalCount++; lastEvalAt = now();
  const minAge = CFG.EVAL_MIN * 60e3 * 0.9;
  for (const squad of Object.keys(SQUADS)) {
    const live = agents.filter(a => a.alive && a.squad === squad);
    // "Idle" only counts when squad-mates found trades in the same window: a dead market is not the agent's fault.
    const squadActive = live.some(a => a.tradesWindow > 0);
    for (const a of live) {
      if (a.tradesWindow > 0 || a.positions.size > 0) a.idleEvals = 0;
      else if (squadActive) { a.idleEvals++; adaptIdle(a); }
      a.tradesWindow = 0;
    }
    const ranked = [...live].sort((x, y) => score(y) - score(x));
    const champ = ranked.find(crownOk); // best score among agents that are ahead even without their best trade
    if (champ) {
      const was = roi(champ);
      champ.capital += CFG.REWARD_SOL; champ.cash += CFG.REWARD_SOL; champ.crowns++; champ.eq = equity(champ);
      log('reward', squad, champ.name, `squad champion (ROI ${(was * 100).toFixed(1)}%, ahead even without its best trade): +${CFG.REWARD_SOL} SOL capital`);
      jot(champ, 'note', `Squad champion at evaluation #${evalCount} (ROI ${pc(was, 1)}): +${CFG.REWARD_SOL} SOL capital.`);
    }
    const doomed = [];
    // Only agents that are behind their capital can be cut by rank or for idleness: a profitable agent is never shut down for a drawdown penalty or a quiet spell.
    const losing = ranked.filter(a => tierOf(a) >= 1 && tierClosed(a) >= CFG.MIN_TRADES_TO_JUDGE && a.eq < a.capital && now() - a.bornAt >= minAge); // at its current tier, behind its fresh bankroll
    const worst = losing[losing.length - 1];
    if (worst && worst !== champ) doomed.push([worst, `ranked last in ${SQUADS[squad].label} and behind its capital`]);
    for (const a of ranked) if (a !== champ && !doomed.some(d => d[0] === a) && a.idleEvals >= CFG.IDLE_EVALS && a.eq <= a.capital && lifePnl(a) <= 0) doomed.push([a, `idle for ${a.idleEvals} evaluations and not ahead over its career`]); // banked profit still protects an idle agent
    for (const [a, cause] of doomed) kill(a, cause);
  }
}
function riskCheck() {
  for (const a of [...agents]) {
    if (!a.alive) continue;
    a.eq = equity(a);
    a.peakEq = Math.max(a.peakEq, a.eq);
    a.maxDD = Math.max(a.maxDD, 1 - a.eq / a.peakEq);
    if (a.eq <= a.capital * (1 - CFG.KILL_DRAWDOWN)) kill(a, `lost ${(CFG.KILL_DRAWDOWN * 100).toFixed(0)}% of capital`);
    else if (CFG.EARLY_KILL_DD > 0 && examNeed(a) > 0 && a.eq <= a.capital * (1 - CFG.EARLY_KILL_DD)) kill(a, `early kill: lost ${(CFG.EARLY_KILL_DD * 100).toFixed(0)}% of capital before passing the second exam`); // tiers 0 and 1 only
  }
}


// ================================================================ LIVE TIER (tier 3), SHADOW MODE
// The live tier is kept completely apart from the paper arena: its own agents, ledger, balance, graveyard, trade tape and save section.
// Nothing in the paper totals, ranks, exams or evaluations ever includes it, and it never includes them.
//  * A live agent is a COPY of a tier-2 agent that earned it (CFG.LIVE_GATE_*). Its genome is frozen: no self-edits, no breeding. The paper agent keeps testing.
//  * The live ledger is one wallet: pool (SOL no agent holds) + the equity of the live agents. Allocations move SOL between the pool and the agents and never create or destroy any.
//  * Position sizes scale with the live BALANCE: each agent gets an equal share of (balance - reserve) x LIVE_ALLOC_FRAC, and a single order is capped at a share of the balance and an absolute amount.
//    A deposit or withdrawal (seen in the wallet's on-chain balance) is a flow: it changes the balance and the sizes, never the profit.
//  * Mode 'shadow': orders are filled by the same paper fill model, against this ledger. The wallet address is PUBLIC and read-only (getBalance). 'armed' (real orders) does not exist here:
//    sending one needs a signer, and a signer needs a key, which this program never asks for, stores or logs.
let liveAgents = [];
const allAgents = () => (liveAgents.length ? agents.concat(liveAgents) : agents);
const liveBlank = () => ({ mode: 'off', wallet: '', manual: CFG.LIVE_SHADOW_SOL, startBank: null, flows: 0, ref: null, pool: 0, real: null, realAt: 0, realErr: '', halt: null, peakAdj: null, dayAt: now(), dayAdj0: null, fails: [], deployAt: 0, seq: 0, deadPnl: 0, retired: {}, graveyard: [], trades: [], hist: [], oseq: 0, outbox: [] });
let L = liveBlank();
const liveLog = (type, agent, text) => log(type, 'LIVE', agent, '[live] ' + text);
// Order intents for the separate, optional real-order executor (live/signer.mjs). The engine only WRITES this list; it never holds a key and never sends anything. The executor polls GET /live/orders.
function liveOutbox(a, side, t, sol, amount, reason) {
  if (L.mode !== 'shadow' || !t || !t.mint || (side !== 'BUY' && side !== 'SELL')) return;
  L.oseq = (L.oseq || 0) + 1;
  L.outbox.push({ seq: L.oseq, at: now(), side, mint: t.mint, sym: t.sym || '?', venue: t.venue === 'amm' ? 'amm' : 'curve', solIn: side === 'BUY' ? r4(sol) : undefined, tokens: amount > 0 ? amount : undefined, expectPx: amount > 0 && sol > 0 ? sol / amount : undefined, slipTol: a.genes?.slip ?? 0.15, agent: a.name, twin: a.twin, reason: String(reason || '').slice(0, 60) });
  if (L.outbox.length > 300) L.outbox.splice(0, L.outbox.length - 300);
}
const WALLET_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/; // a Solana PUBLIC address; anything else (a secret key, a seed phrase, a JSON key file) is refused unread
const liveBank = () => L.pool + liveAgents.reduce((s, a) => s + (a.alive ? equity(a) : 0), 0);
const livePnl = () => (L.startBank == null ? 0 : liveBank() - L.startBank - L.flows);
const liveSource = () => (L.wallet ? L.real : L.manual);
const liveWithdrawalPending = () => { const s = liveSource(); return s != null && L.ref != null && s < L.ref - 1e-9; }; // the wallet holds less than the ledger has booked: the agents still hold money that is gone
const liveEntryOpen = () => L.mode === 'shadow' && L.startBank != null && !L.halt && !liveWithdrawalPending() && liveBank() - CFG.LIVE_RESERVE_SOL >= 4 * CFG.MIN_ORDER_SOL;
const liveTradeCap = () => Math.max(0, Math.min(CFG.LIVE_MAX_TRADE_SOL, CFG.LIVE_MAX_TRADE_PCT * liveBank()));
const liveExposure = () => liveAgents.reduce((s, a) => s + [...a.positions.values()].reduce((x, p) => x + p.solIn, 0), 0);
const liveRoom = () => Math.max(0, CFG.LIVE_MAX_EXPOSURE * liveBank() - liveExposure());
const liveNote = side => { L.fails.push(side === 'FAIL' ? 1 : 0); if (L.fails.length > 20) L.fails.shift(); };
const liveSlotShare = () => Math.max(0, (liveBank() - CFG.LIVE_RESERVE_SOL) * CFG.LIVE_ALLOC_FRAC / CFG.LIVE_MAX_AGENTS);
function liveTStat(a) { // t-statistic of the per-trade returns at the agent's current tier (its book holds the last 60 trades)
  const n = tierClosed(a); if (!(n >= 5)) return null; // slice(-0) would be the WHOLE book: a freshly promoted agent must not be judged on its old tier
  const xs = (a.book || []).slice(-Math.min(n, 60)).map(r => r.ret).filter(Number.isFinite);
  if (xs.length < 5) return null;
  const m = xs.reduce((s, x) => s + x, 0) / xs.length, v = xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
  return v > 0 ? m / Math.sqrt(v / xs.length) : (m > 0 ? 99 : 0);
}
function liveGate(a) { // why a tier-2 agent can or cannot be copied into the live tier: [ok, reason]
  const n = tierClosed(a), t = liveTStat(a), rb = robustScore(a);
  if (n < CFG.LIVE_GATE_TRADES) return [false, `${n} of ${CFG.LIVE_GATE_TRADES} trades at tier 2`];
  if (!(tierRealized(a) > 0 && a.eq > a.capital)) return [false, 'not ahead of its account'];
  if (!((rb ?? -1) > 0)) return [false, 'ahead only because of its best trade'];
  if (t === null || t < CFG.LIVE_GATE_T) return [false, `t-statistic ${t === null ? 'n/a' : t.toFixed(2)} below ${CFG.LIVE_GATE_T}`];
  return [true, `t-statistic ${t.toFixed(2)} over ${n} trades`];
}
function liveFund(a, delta) { // move SOL between the pool and an agent; the balance is unchanged
  if (delta > 0) { const d = Math.min(delta, Math.max(0, L.pool - CFG.LIVE_RESERVE_SOL)); if (d <= 0) return 0; L.pool -= d; a.cash += d; a.capital += d; a.peakEq += d; return d; }
  const d = Math.min(-delta, Math.max(0, a.cash - 0.0005), Math.max(0, a.capital - 0.02)); if (d <= 0) return 0;
  a.cash -= d; a.capital -= d; a.peakEq = Math.max(a.eq - d, a.peakEq - d, 0); L.pool += d; return -d;
}
function liveAllocate() { // keep each live agent's account in step with the balance (hysteresis: only moves when it is 10% off)
  if (L.startBank == null || L.mode === 'off') return;
  const target = liveSlotShare();
  for (const a of liveAgents) {
    const diff = target - a.capital;
    if (Math.abs(diff) > 0.1 * Math.max(target, 0.05)) liveFund(a, diff);
    a.eq = equity(a);
  }
}
function liveSyncSource() { // the balance source (wallet reading or manual number) is the truth about deposits and withdrawals
  const v = liveSource();
  if (v == null || !Number.isFinite(v)) return;
  if (L.startBank == null) { L.startBank = v; L.pool = v; L.ref = v; L.peakAdj = v; L.dayAdj0 = v; L.dayAt = now(); liveLog('info', null, `ledger opened with ${v.toFixed(4)} SOL (${L.wallet ? 'wallet balance' : 'manual shadow balance'}; shadow: no real order is sent)`); return; }
  if (v === L.ref) return;
  let flow = v - L.ref;
  if (flow < 0 && L.pool + flow < 0) { // more than the pool holds: take the rest back from the agents' idle cash; what cannot be covered yet stays owed (ref moves only by what was applied) and entries stay shut
    let need = -flow - L.pool;
    for (const a of liveAgents) { if (need <= 1e-12) break; need += liveFund(a, -need); }
    flow = -Math.min(-flow, Math.max(0, L.pool));
    if (flow === 0) return;
  }
  const full = flow === v - L.ref; L.pool += flow; L.flows += flow; L.ref = full ? v : L.ref + flow;
  liveLog('info', null, `${flow >= 0 ? 'deposit' : 'withdrawal'} of ${Math.abs(flow).toFixed(4)} SOL seen: balance and position sizes follow, profit does not`);
}
async function liveReadBalance() {
  const w = L.wallet;
  try { const r = await rpc(pickRpc(), 'getBalance', [w, { commitment: 'confirmed' }]); if (!Number.isFinite(r?.value)) throw new Error('no balance in the reply'); if (w !== L.wallet) return; /* the address changed while the read was in flight: its answer is for another wallet */ L.real = r.value / 1e9; L.realErr = ''; }
  catch (e) { if (w === L.wallet) L.realErr = String(e.message || e).slice(0, 120); }
}
function liveHalt(why, hard, until = 0) {
  if (L.halt && (L.halt.hard || !hard)) return; // never downgrade; a hard stop upgrades a timed one (and sells what the timed one left open)
  L.halt = { why, at: now(), hard: !!hard, until: hard ? 0 : until };
  for (const a of liveAgents) a.pending = a.pending.filter(o => o.side !== 'BUY');
  if (hard) for (const a of liveAgents) for (const p of [...a.positions.values()]) fillSell(a, { mint: p.mint, reason: 'live halt' }, true);
  liveLog('kill', null, `HALTED${hard ? ' (everything sold)' : ''}: ${why}`);
}
function liveBreakers() {
  if (L.startBank == null || L.mode === 'off') return;
  const adj = liveBank() - L.flows;
  L.peakAdj = Math.max(L.peakAdj ?? adj, adj);
  if (now() - L.dayAt >= 24 * 3600e3) { L.dayAt = now(); L.dayAdj0 = adj; }
  L.dayAdj0 ??= adj;
  if (L.halt?.until && now() >= L.halt.until) { liveLog('info', null, `halt over: ${L.halt.why}`); L.halt = null; L.fails = []; }
  if (L.halt?.hard) return;
  // Losses are measured against the balance the peak (or the day's start) would be today, i.e. with every deposit and withdrawal since then added: a 2 SOL loss is 2% of a 100 SOL wallet and 20% of a 10 SOL one.
  const peakBase = (L.peakAdj ?? 0) + L.flows, dayBase = (L.dayAdj0 ?? 0) + L.flows;
  if (peakBase > 0 && (L.peakAdj - adj) / peakBase >= CFG.LIVE_MAX_DD) return liveHalt(`down ${(((L.peakAdj - adj) / peakBase) * 100).toFixed(1)}% from its peak (limit ${(CFG.LIVE_MAX_DD * 100).toFixed(0)}%)`, true); // also while a timed halt is on: its open positions must still be sold
  if (L.halt) return;
  if (dayBase > 0 && (L.dayAdj0 - adj) / dayBase >= CFG.LIVE_DAY_LOSS) return liveHalt(`down ${(((L.dayAdj0 - adj) / dayBase) * 100).toFixed(1)}% in 24 h (limit ${(CFG.LIVE_DAY_LOSS * 100).toFixed(0)}%): no new entries until the day is over`, false, L.dayAt + 24 * 3600e3);
  if (L.fails.length >= 10 && L.fails.reduce((s, x) => s + x, 0) / L.fails.length >= CFG.LIVE_FAIL_RATE) liveHalt(`${Math.round(L.fails.reduce((s, x) => s + x, 0))} of the last ${L.fails.length} orders failed: no new entries for 15 minutes`, false, now() + 15 * 60e3);
}
function liveRetire(a, cause) {
  for (const p of [...a.positions.values()]) fillSell(a, { mint: p.mint, reason: 'live retire' }, true);
  a.eq = equity(a); a.alive = false; a.diedAt = now(); a.cause = cause; a.pending = [];
  const pnl = a.eq - a.capital; L.deadPnl += pnl; L.pool += a.eq; a.cash = 0;
  jot(a, 'note', `Retired from the live tier: ${cause}. Live P&L ${pnl >= 0 ? '+' : ''}${pnl.toFixed(4)} SOL over ${a.closed} live trades.`);
  const g = summary(a, false, 0); g.pnl = r4(pnl); L.graveyard.push(g); if (L.graveyard.length > 100) L.graveyard.shift();
  if (a.twin != null) L.retired[a.twin] = now();
  liveAgents = liveAgents.filter(x => x !== a);
  liveLog('kill', a.name, `retired: ${cause} (live P&L ${pnl.toFixed(4)} SOL, ${a.closed} trades)`);
}
function liveRisk() {
  for (const a of [...liveAgents]) {
    if (!a.alive) continue;
    a.eq = equity(a); a.peakEq = Math.max(a.peakEq, a.eq); a.maxDD = Math.max(a.maxDD, a.peakEq > 0 ? 1 - a.eq / a.peakEq : 0);
    if (L.mode === 'off') liveRetire(a, 'live tier switched off');
    else if (a.eq <= a.capital * (1 - CFG.LIVE_AGENT_KILL)) liveRetire(a, `lost ${(CFG.LIVE_AGENT_KILL * 100).toFixed(0)}% of its live allocation`);
    else if (a.closed >= CFG.LIVE_REVIEW_TRADES && a.realized < 0 && a.eq < a.capital) liveRetire(a, `not earning live: ${a.realized.toFixed(3)} SOL after ${a.closed} live trades`);
  }
}
function liveDeploy() { // copy the best qualified tier-2 agent into a free live slot
  if (!liveEntryOpen() || liveAgents.length >= CFG.LIVE_MAX_AGENTS) return;
  const taken = new Set(liveAgents.map(a => a.twin));
  for (const [k, t] of Object.entries(L.retired)) if (!(now() - t <= 24 * 3600e3)) delete L.retired[k]; // the 24 h cool-off is over: forget it (the save does not grow)
  const cands = agents.filter(a => a.alive && tierOf(a) === 2 && !taken.has(a.id) && now() - (L.retired[a.id] || 0) > 24 * 3600e3 && liveGate(a)[0])
    .sort((x, y) => (liveTStat(y) ?? 0) - (liveTStat(x) ?? 0));
  if (!cands.length) return;
  const src = cands[0], share = liveSlotShare();
  if (share < 4 * CFG.MIN_ORDER_SOL) return; // the balance is too small to give an agent a workable account
  const take = Math.min(share, Math.max(0, L.pool - CFG.LIVE_RESERVE_SOL)); if (take < share * 0.5) return;
  const id = 1e6 + ++L.seq;
  const a = { id, name: `LV-${src.name}`, squad: src.squad, gen: src.gen, parents: [src.name], style: 'Live copy', genes: { ...src.genes }, live: true, frozen: true, twin: src.id,
    capital: take, cash: take, positions: new Map(), pending: [], cooldown: new Map(), closed: 0, wins: 0, losses: 0, realized: 0, fees: 0, crowns: 0, peakEq: take, maxDD: 0,
    tier: 3, base: { closed: 0, wins: 0, losses: 0, realized: 0, fees: 0 }, banked: 0, career: [], bornAt: now(), tradesWindow: 0, idleEvals: 0, eqHist: [[now(), take]], alive: true, eq: take };
  L.pool -= take; ensureLearn(a); ensureCost(a);
  a.lessons = (src.lessons || []).map(x => ({ ...x }));
  const [, why] = liveGate(src);
  jot(a, 'note', `Deployed to the live tier as a frozen copy of ${src.name} (${why}). My genome never changes here. Allocation ${take.toFixed(3)} SOL, scaled with the live balance. Shadow mode: no real order is sent. Limits: ${(CFG.LIVE_AGENT_KILL * 100).toFixed(0)}% loss retires me; the tier halts at ${(CFG.LIVE_MAX_DD * 100).toFixed(0)}% drawdown.`);
  liveAgents.push(a);
  liveLog('spawn', a.name, `deployed as a copy of ${src.name} with ${take.toFixed(3)} SOL (${why})`);
}
let lastLiveSample = 0;
function liveTick() {
  if (L.mode === 'off' && !liveAgents.length) return;
  if (L.mode !== 'off') {
    if (L.wallet && now() - L.realAt > CFG.LIVE_BAL_MS) { L.realAt = now(); liveReadBalance(); }
    liveSyncSource();
  }
  liveRisk(); liveBreakers(); liveAllocate();
  if (L.mode !== 'off' && now() - L.deployAt > 30e3) { L.deployAt = now(); liveDeploy(); }
  if (now() - lastLiveSample >= 15e3) { lastLiveSample = now(); for (const a of liveAgents) { a.eqHist.push([now(), r4(a.eq)]); if (a.eqHist.length > 720) a.eqHist.shift(); } L.hist.push([now(), r4(liveBank())]); if (L.hist.length > 1500) L.hist.shift(); }
}
// The only way in from the dashboard. Returns { ok } or { ok: false, error }. A refused address is never stored or logged.
function liveConfig(m = {}) {
  if (!m || typeof m !== 'object') return { ok: false, error: 'Bad request.' };
  if (m.mode === 'armed') return { ok: false, error: 'Real orders are not available in this build. The live tier runs in shadow mode only: it needs a signing key to send anything, and this program never asks for, stores or logs one.' };
  let w, v; // validate everything first: a refused message changes nothing
  if (m.wallet !== undefined) {
    w = String(m.wallet ?? '').trim();
    if (w !== '' && !WALLET_RE.test(w)) return { ok: false, error: 'That is not a Solana public address, so it was refused and not stored. Paste only the public address (32 to 44 letters and digits). Never paste a private key or seed phrase anywhere.' };
    if (L.startBank != null && !!w !== !!L.wallet) return { ok: false, error: 'Reset the live ledger first (Live tier, Reset) before switching between a wallet address and a manual balance.' };
  }
  if (m.manual !== undefined) {
    v = Number(m.manual);
    if (!(v >= 0 && v <= 1e6)) return { ok: false, error: 'The manual shadow balance must be a number of SOL from 0 to 1,000,000.' };
  }
  if (m.mode !== undefined && m.mode !== 'off' && m.mode !== 'shadow') return { ok: false, error: 'Mode must be off or shadow.' };
  if (w !== undefined && w !== L.wallet) { L.wallet = w; L.real = null; L.realAt = 0; L.realErr = ''; }
  if (v !== undefined) L.manual = v;
  if (m.mode !== undefined && m.mode !== L.mode) { L.mode = m.mode; liveLog('info', null, m.mode === 'off' ? 'live tier switched off: live agents are retired and their SOL returns to the ledger' : 'live tier switched to SHADOW: no real order is ever sent'); }
  if (m.op === 'halt') liveHalt('stopped by you', true);
  if (m.op === 'resume' && L.halt) { L.halt = null; L.fails = []; L.peakAdj = liveBank() - L.flows; L.dayAt = now(); L.dayAdj0 = L.peakAdj; liveLog('info', null, 'halt cleared by you; the drawdown peak restarts from here'); }
  if (m.op === 'reset') {
    for (const a of [...liveAgents]) liveRetire(a, 'live ledger reset by you');
    const keep = { mode: L.mode, wallet: L.wallet, manual: L.manual, oseq: L.oseq || 0 }; L = { ...liveBlank(), ...keep }; liveLog('info', null, 'live ledger reset');
  }
  return { ok: true };
}
function liveSave(level = 0) {
  const nT = level >= 3 ? 0 : 300, nG = level >= 3 ? 10 : 60, last = (xs, n) => (n ? xs.slice(-n) : []);
  return { ...L, hist: last(L.hist, level >= 2 ? 100 : 800), graveyard: last(L.graveyard, nG), trades: last(L.trades, nT),
    agents: liveAgents.map(a => ({ ...a, journal: last(a.journal, 60), book: last(a.book, 40), eqHist: last(a.eqHist, 120), positions: [...a.positions.values()], cooldown: [...a.cooldown.entries()] })) };
}
function liveLoad(d) { // a damaged live section must never take the paper arena down with it: it is dropped, the tier starts empty and OFF
  try { liveLoadRaw(d); } catch (e) { L = liveBlank(); liveAgents = []; stats.lastError = 'live section of the save was damaged and was dropped: ' + String(e.message).slice(0, 100); log('info', null, null, '[live] the live section of the save was damaged and was dropped; the live tier starts empty and OFF'); }
}
function liveLoadRaw(d) {
  L = liveBlank(); liveAgents = [];
  if (!d || typeof d !== 'object') return;
  const n0 = (x, def) => (Number.isFinite(x) ? x : def);
  L = { ...L, mode: d.mode === 'shadow' ? 'shadow' : 'off', wallet: WALLET_RE.test(d.wallet || '') ? d.wallet : '', manual: n0(d.manual, CFG.LIVE_SHADOW_SOL), startBank: Number.isFinite(d.startBank) ? d.startBank : null,
    flows: n0(d.flows, 0), ref: Number.isFinite(d.ref) ? d.ref : null, pool: n0(d.pool, 0), real: Number.isFinite(d.real) ? d.real : null, halt: d.halt && typeof d.halt === 'object' ? d.halt : null,
    peakAdj: Number.isFinite(d.peakAdj) ? d.peakAdj : null, dayAt: n0(d.dayAt, now()), dayAdj0: Number.isFinite(d.dayAdj0) ? d.dayAdj0 : null, fails: Array.isArray(d.fails) ? d.fails.slice(-20) : [],
    seq: n0(d.seq, 0), oseq: n0(d.oseq, 0), outbox: Array.isArray(d.outbox) ? d.outbox.filter(o => o && Number.isFinite(o.seq) && typeof o.mint === 'string').slice(-300) : [], deadPnl: n0(d.deadPnl, 0), retired: d.retired && typeof d.retired === 'object' ? d.retired : {}, graveyard: Array.isArray(d.graveyard) ? d.graveyard : [], trades: Array.isArray(d.trades) ? d.trades : [], hist: Array.isArray(d.hist) ? d.hist : [] };
  liveAgents = (Array.isArray(d.agents) ? d.agents : []).map(a => ({ ...a, live: true, tier: 3, positions: new Map((a.positions || []).map(p => [p.mint, p])), cooldown: new Map(a.cooldown || []), pending: [] }));
  for (const a of liveAgents) {
    for (const k of ['cash', 'capital', 'eq', 'peakEq']) if (!Number.isFinite(a[k])) a[k] = k === 'cash' ? 0 : a.capital > 0 ? a.capital : 0.02;
    for (const k of ['realized', 'fees', 'maxDD', 'closed', 'wins', 'losses']) if (!Number.isFinite(a[k])) a[k] = 0;
    for (const k of ['journal', 'book', 'lessons', 'eqHist']) if (!Array.isArray(a[k])) a[k] = k === 'eqHist' ? [[now(), a.eq]] : [];
    if (a.alive === false) a.alive = true; a.pending = []; // a saved live agent is alive: a retired one is removed from the list, never saved
    for (const [m, p] of [...a.positions]) if (!(p.solIn > 0 && p.tokens > 0)) a.positions.delete(m);
    fixGenes(a.genes, a.squad); ensureCost(a); ensureLearn(a);
  }
}
function liveSnapshot() {
  const bank = liveBank(), held = liveAgents.reduce((s, a) => s + a.eq, 0);
  const cands = agents.filter(a => a.alive && tierOf(a) === 2).map(a => { const [ok, why] = liveGate(a); return { name: a.name, squad: a.squad, tierClosed: tierClosed(a), t: liveTStat(a) === null ? null : r4(liveTStat(a)), ok, why, taken: liveAgents.some(x => x.twin === a.id) }; }).sort((x, y) => y.tierClosed - x.tierClosed).slice(0, 8);
  return {
    mode: L.mode, executor: { name: 'shadow', sends: false }, armedAvailable: false,
    banner: L.mode === 'off' ? 'OFF' : 'SHADOW: simulated fills on a separate ledger. No real order is sent.',
    source: L.wallet ? 'wallet' : 'manual', wallet: L.wallet, manual: L.manual, real: L.real, realAt: L.realAt, realErr: L.realErr,
    started: L.startBank != null, startBank: L.startBank == null ? null : r4(L.startBank), flows: r4(L.flows), bank: r4(bank), pnl: r4(livePnl()), pool: r4(L.pool), inAgents: r4(held), reserve: CFG.LIVE_RESERVE_SOL,
    allocated: r4(liveAgents.reduce((s, a) => s + a.capital, 0)), slotShare: r4(liveSlotShare()), tradeCap: r4(liveTradeCap()), exposure: r4(liveExposure()), exposureCap: r4(CFG.LIVE_MAX_EXPOSURE * bank),
    entryOpen: liveEntryOpen(), halt: L.halt, fails: L.fails.reduce((s, x) => s + x, 0), failsOf: L.fails.length, deadPnl: r4(L.deadPnl),
    drawdown: (L.peakAdj ?? 0) + L.flows > 0 ? r4(Math.max(0, (L.peakAdj - (bank - L.flows)) / (L.peakAdj + L.flows))) : 0, dayPnl: L.dayAdj0 == null ? 0 : r4(bank - L.flows - L.dayAdj0),
    limits: { gateTrades: CFG.LIVE_GATE_TRADES, gateT: CFG.LIVE_GATE_T, maxAgents: CFG.LIVE_MAX_AGENTS, maxTradePct: CFG.LIVE_MAX_TRADE_PCT, maxTradeSol: CFG.LIVE_MAX_TRADE_SOL, maxExposure: CFG.LIVE_MAX_EXPOSURE, agentKill: CFG.LIVE_AGENT_KILL, dayLoss: CFG.LIVE_DAY_LOSS, maxDD: CFG.LIVE_MAX_DD, allocFrac: CFG.LIVE_ALLOC_FRAC },
    agents: liveAgents.map(a => summary(a, true, 25)), candidates: cands, graveyard: L.graveyard.slice(-30), trades: L.trades.slice(-120), hist: L.hist.slice(-600),
  };
}

// ---------------------------------------------------------------- housekeeping
function prune() {
  const held = new Set();
  for (const a of allAgents()) { for (const m of a.positions.keys()) held.add(m); for (const o of a.pending) held.add(o.mint); for (const r of a.book || []) if (r.watchUntil) held.add(r.mint); }
  const drop = (t, why) => { archTok(t, why); tokens.delete(t.mint); dropped.set(t.mint, { at: now(), ath: t.ath, venue: t.venue }); dropStats[why] = (dropStats[why] || 0) + 1; };
  for (const t of [...tokens.values()]) {
    if (held.has(t.mint)) continue;
    const age = now() - t.createdAt, quiet = now() - t.lastChange;
    if (t.dead) drop(t, 'dead');
    else if (t.migrating) { if (now() - (t.gradAt || 0) > 6 * 60e3) drop(t, 'migration'); }
    else if (t.venue === 'curve') {
      if (quiet > 240e3) drop(t, 'quiet');
      else if (age > 25 * 60e3 && t.progress < 0.5) drop(t, 'old');
      else if (age > 4 * 60e3 && t.mcap > 0 && t.mcap < 30) drop(t, 'no traction');
    }
    else if (t.venue === 'amm' && (quiet > 300e3 || now() - (t.migratedAt || t.firstSeen) > 100 * 60e3)) drop(t, 'amm stale');
  }
  const cost = t => (t.venue === 'amm' ? 3 : 1); // curve: 1 account; PumpSwap: 2 vaults + the pool
  let total = 0; for (const t of tokens.values()) total += cost(t);
  if (total > CFG.MAX_TRACKED) {
    const victims = [...tokens.values()].filter(t => !held.has(t.mint))
      .map(t => [t, Math.abs(feat(t, 60).inflow) + (t.venue === 'curve' ? t.progress * 5 : 3)]).sort((x, y) => x[1] - y[1]);
    for (const [t] of victims) { if (total <= CFG.MAX_TRACKED) break; total -= cost(t); drop(t, 'capacity'); }
  }
  for (const [m, d] of dropped) if (now() - (d.at ?? d) > 3 * 3600e3) dropped.delete(m);
  for (const a of allAgents()) for (const [m, ts] of a.cooldown) if (now() - ts > 15 * 60e3 && !held.has(m)) a.cooldown.delete(m); // expired: nothing left to remember
}
function sampleHistories() {
  for (const a of agents) { a.eqHist.push([now(), r4(a.eq)]); if (a.eqHist.length > 720) a.eqHist.shift(); }
  const tot = agents.reduce((s, a) => s + a.eq, 0), cap = agents.reduce((s, a) => s + a.capital, 0), bk = agents.reduce((s, a) => s + (a.banked || 0), 0);
  totalHist.push([now(), r4(tot - cap + bk + graveyardPnl())]);
  if (totalHist.length > 2000) { const keep = (_, i) => i % 2 === 1 || i >= 1000; totalHist = totalHist.filter(keep); squadHist = squadHist.filter(keep); } // thin the older half: the charts keep their whole span
  squadHist.push([now(), ...Object.keys(SQUADS).map(k => r4(agents.filter(a => a.squad === k).reduce((s, a) => s + a.eq - a.capital + (a.banked || 0), 0) + (deadAgg.bySquad[k]?.pnl || 0)))]);
  if (squadHist.length > 2000) squadHist = squadHist.filter((_, i) => i % 2 === 1 || i >= 1000);
}
const graveyardPnl = () => deadAgg.pnl;

function summary(a, withHist = true, journalN = 25, withBook = false) {
  ensureLearn(a);
  const L = a.learn;
  return {
    id: a.id, name: a.name, squad: a.squad, gen: a.gen, parents: a.parents, style: a.style, alive: a.alive, genes: a.genes,
    capital: r4(a.capital), cash: r4(a.cash), equity: r4(a.eq), pnl: r4(a.eq - a.capital), roi: r4(roi(a)), score: r4(score(a)), maxDD: r4(a.maxDD),
    closed: a.closed, wins: a.wins, losses: a.losses, realized: r4(a.realized), fees: r4(a.fees), crowns: a.crowns, idleEvals: a.idleEvals, tradesWindow: a.tradesWindow,
    bornAt: a.bornAt, diedAt: a.diedAt, cause: a.cause,
    // best single closed trade (SOL), only when the book (last 60 trades) covers every closed trade: realized minus this = P&L without its luckiest trade
    bestTrade: tierClosed(a) >= 2 && bestOf(a) !== null ? r4(bestOf(a)) : null, robust: robustScore(a) === null ? null : r4(robustScore(a)), crownOk: crownOk(a), untested: untested(a), tier: tierOf(a), tierClosed: tierClosed(a), tierRealized: r4(tierRealized(a)), tierWins: a.wins - (a.base?.wins || 0), examNeed: examNeed(a), judging: examDue(a), banked: r4(a.banked || 0), lifePnl: r4(lifePnl(a)),
    earnedTier: r4(a.eq - a.capital), bankedEarlier: r4(a.banked || 0), tierTStat: tierTStat(a) === null ? null : r4(tierTStat(a)), // honest P&L: earned at the current tier (since the last promotion) vs profit banked at earlier exams; tierClosed = trades since promotion
    career: a.career || [], tierAt: a.tierAt || null, testedAt: a.testedAt || null,
    positions: [...a.positions.values()].map(p => { const t = tokens.get(p.mint); return { sym: p.sym, mint: p.mint, solIn: r4(p.solIn), value: r4(p.lastValue ?? p.solIn), ret: r4(p.ret || 0), heldS: Math.round((now() - p.openedAt) / 1000), mcap: t ? Math.round(t.mcap) : 0, venue: t?.venue, progress: t ? r4(t.progress) : 0, migrating: !!t?.migrating, mayhem: !!t?.mayhem }; }),
    lessons: a.lessons,
    cost: Object.fromEntries(Object.entries(ensureCost(a)).map(([k, v]) => [k, r4(v * 1e4) / 1e4])), txNow: Object.fromEntries(Object.entries(txFees(a, 'curve')).map(([k, v]) => [k, r4(v * 1e4) / 1e4])),
    learn: { reviews: L.reviews, changes: L.changes, kept: L.kept, reverted: L.reverted, nextReviewIn: Math.max(0, LEARN.REVIEW_EVERY - (a.closed - L.reviewAt)),
      test: L.test ? { label: L.test.label, since: a.book.filter(r => (r.opened ?? r.t) > L.test.t && r.reason !== 'terminated').length, need: LEARN.MEASURE } : null },
    ...(journalN ? { journal: a.journal.slice(-journalN) } : {}),
    ...(withBook ? { book: a.book } : {}),
    ...(withHist ? { eqHist: a.eqHist } : {}),
  };
}
// Dashboard token board: tokens agents hold or are buying first, then the most active (same activity measure as prune()).
function tokenBoard(n = 24) {
  const held = new Map(), buying = new Map();
  const add = (m, mint, name) => { if (!m.has(mint)) m.set(mint, []); m.get(mint).push(name); };
  for (const a of allAgents()) {
    if (!a.alive) continue;
    for (const mint of a.positions.keys()) add(held, mint, a.name);
    for (const o of a.pending) if (o.side === 'BUY') add(buying, o.mint, a.name);
  }
  const rows = [...tokens.values()].filter(t => !t.dead && t.updatedAt > 0).map(t => {
    const f = feat(t, 60);
    return [t, f, (held.has(t.mint) ? 1e6 : 0) + (buying.has(t.mint) ? 5e5 : 0) + Math.abs(f.inflow) + (t.venue === 'curve' ? t.progress * 5 : 3)];
  }).sort((x, y) => y[2] - x[2]).slice(0, n);
  return rows.map(([t, f]) => {
    // price over the last 5 minutes, 24 points, relative to the current price
    const h = t.hist, px = [];
    for (let i = 0, j = 0; i < 24; i++) {
      const at = now() - (23 - i) * 12.5e3;
      while (j + 1 < h.length && h[j + 1][0] <= at) j++;
      px.push(h.length && h[j][0] <= at && t.price ? r4(h[j][1] / t.price) : null);
    }
    return { sym: t.sym, mint: t.mint, venue: t.venue, progress: r4(t.progress || 0), mcap: Math.round(t.mcap * 10) / 10, ageS: Math.round((now() - t.createdAt) / 1000),
      mom60: r4(f.chg), inflow60: r4(f.inflow), fromAth: r4(t.ath ? 1 - t.price / t.ath : 0), migrating: !!t.migrating, held: held.get(t.mint) || [], buying: buying.get(t.mint) || [], px };
  });
}
function snapshot(full = false) {
  const live = agents.filter(a => a.alive);
  const capital = live.reduce((s, a) => s + a.capital, 0), eq = live.reduce((s, a) => s + a.eq, 0), banked = live.reduce((s, a) => s + (a.banked || 0), 0);
  const curves = [...tokens.values()].filter(t => t.venue === 'curve');
  return {
    startedAt, now: now(), evalCount, lastEvalAt, nextEvalAt: lastEvalAt + CFG.EVAL_MIN * 60e3, solUsd,
    cfg: { START_SOL: CFG.START_SOL, AGENTS_PER_SQUAD: CFG.AGENTS_PER_SQUAD, TICK_MS: CFG.TICK_MS, EVAL_MIN: CFG.EVAL_MIN, KILL_DRAWDOWN: CFG.KILL_DRAWDOWN, REWARD_SOL: CFG.REWARD_SOL, MIN_TRADES_TO_JUDGE: CFG.MIN_TRADES_TO_JUDGE, UNTESTED_TARGET: CFG.UNTESTED_TARGET, SQUAD_MAX: CFG.SQUAD_MAX, SLOTS: Object.fromEntries(Object.keys(SQUADS).map(k => [k, slotsOf(k)])), SQUAD_CAP: Object.fromEntries(Object.keys(SQUADS).map(k => [k, capOf(k)])),
      EXAM1_WITHOUT_BEST: CFG.EXAM1_WITHOUT_BEST, EXAM2_WITHOUT_BEST: CFG.EXAM2_WITHOUT_BEST, EXAM2_MIN_T: CFG.EXAM2_MIN_T, EARLY_KILL_DD: CFG.EARLY_KILL_DD, EARLY_KILL_T: CFG.EARLY_KILL_T, EARLY_KILL_MIN_TRADES: CFG.EARLY_KILL_MIN_TRADES, VERSION: ENGINE_VERSION, IDLE_EVALS: CFG.IDLE_EVALS, CURVE_FEE: CFG.CURVE_FEE, AMM_FEE: CFG.AMM_FEE, AMM_TIERS, ACCT_RENT: CFG.ACCT_RENT, RPC_BUDGET_HOUR: CFG.RPC_BUDGET_HOUR, BASE_FEE_LAMPORTS: CFG.BASE_FEE_LAMPORTS, CU_CURVE: CFG.CU_CURVE, CU_AMM: CFG.CU_AMM, JITO: CFG.JITO, PLATFORM_FEE: CFG.PLATFORM_FEE, ATA_RENT: CFG.ATA_RENT, LAND_MIN, LAND_MAX, LEARN , TIER2_TRADES: CFG.TIER2_TRADES},
    market: { tracked: tokens.size, mayhemTracked: [...tokens.values()].filter(t => t.mayhem && !t.dead).length, curves: curves.length, finalStretch: curves.filter(t => t.progress >= 0.5).length, migrated: tokens.size - curves.length, ...stats, rpcMs: Math.round(stats.rpcMs), rpcEndpoints: RPCS.map(e => ({ host: e.host, chunk: e.chunk, resting: e.until > now() })) },
    fees: { ...feeMkt, cost: costTotals(), rpcUsage: rpcUsage() },
    totals: { equity: r4(eq), capital: r4(capital), livePnl: r4(eq - capital + banked), banked: r4(banked), deadPnl: r4(graveyardPnl()), pnl: r4(eq - capital + banked + graveyardPnl()), born: seq.id, dead: deadAgg.count, trades: trades.length },
    squads: SQUADS, genes: GENES,
    agents: live.map(a => summary(a, true, full ? 150 : 25, full)), dead: deadAgg, graveyard: full ? graveyard : graveyard.slice(-120), trades: full ? trades : trades.slice(-300), events: events.slice(-250), totalHist, browser: IN_BROWSER,
    squadHist, board: tokenBoard(),
    live: liveSnapshot(), // the live tier is reported on its own: nothing above includes it
  };
}

// ---------------------------------------------------------------- persistence
// Browsers keep about 5 million characters per origin in localStorage. The save is built at the lightest level that fits
// SAVE_MAX_CHARS; a failed write (quota) pushes it one level lower. Only display history shrinks: agents, cash, positions,
// genes, costs and the dead-agent totals are always saved whole.
let SAVE_MAX = num('SAVE_MAX_CHARS', 3.0e6);
const SAVE_LEVELS = [ // [trades, events, graveyard, journal, book, eqHist, totalHist and squadHist]
  [3000, 400, 300, 150, 60, 720, 2000], [1000, 150, 150, 60, 40, 360, 1000], [300, 50, 60, 25, 25, 120, 400], [0, 0, 20, 8, 20, 40, 100]];
let saveLevel = 0;
function buildSave(level) {
  const [nT, nE, nG, nJ, nB, nH, nTH] = SAVE_LEVELS[level], last = (xs, n) => (n ? xs.slice(-n) : []);
  const watched = new Set(); // a token being followed after an exit is saved too, so the watch can finish after a reload
  for (const a of allAgents()) { for (const o of a.pending) watched.add(o.mint); for (const r of a.book || []) if (r.watchUntil) watched.add(r.mint); }
  return {
    v: 1, savedAt: now(), startedAt, seq, evalCount, lastEvalAt, graveyard: last(graveyard, nG), deadAgg, trades: last(trades, nT), events: last(events, nE), totalHist: last(totalHist, nTH), squadHist: last(squadHist, nTH),
    agents: agents.map(a => ({ ...a, journal: last(a.journal, nJ), book: last(a.book, nB), eqHist: last(a.eqHist, nH), positions: [...a.positions.values()], cooldown: [...a.cooldown.entries()] })),
    live: liveSave(level),
    tokens: [...tokens.values()].filter(t => watched.has(t.mint) || allAgents().some(a => a.positions.has(t.mint))).map(t => ({ ...t, hist: t.hist.slice(-50), _f: undefined })),
  };
}
// ---- research features per token (for finding an edge): who holds it, who launched it, how the price moved, and how it ended.
// Probed within a budget (FEATURE_PROBES_HOUR tokens an hour, 2 RPC calls each) for tokens that look tradable (market cap >= 40 SOL) plus a 1-in-8 sample of the rest, so
// the base rate can be measured too. Never used to decide a trade: it is recorded (token fields, BUY rows, and one 'tok' outcome row per dropped token in the archive).
const probeLog = []; let probing = false;
const FX_KEYS = ['hTop1', 'hTop5', 'hTop10', 'hN', 'cSigs', 'cOldS', 'cSigs1h', 'cErr', 'fxOk', 'fxAt', 'fxAge'];
async function probeCall(method, params) { // the user's own RPC first; free endpoints often block or rate-limit these two methods, so fall through to the others
  const first = pickRpc(); let last;
  for (const ep of [first, ...RPCS.filter(e => e !== first)].slice(0, 3)) { try { return await rpc(ep, method, params); } catch (e) { last = e; } }
  throw last;
}
const fxOf = t => (t && t.fxAt ? Object.fromEntries(FX_KEYS.map(k => [k, t[k]])) : null);
const CHECKPOINTS = [30, 60, 120, 300, 600]; // seconds after launch
function checkpoints() { // market cap at fixed ages, only when we were watching at that moment (a token first seen late gets null, not a made-up value)
  const n = now();
  for (const t of tokens.values()) {
    if (t.mcap0 === undefined && t.mcap > 0) t.mcap0 = Math.round(t.mcap * 10) / 10;
    const age = (n - (t.createdAt || t.firstSeen)) / 1000, cp = t.cp || (t.cp = {});
    for (const sec of CHECKPOINTS) if (!(sec in cp) && age >= sec) cp[sec] = t.mcap > 0 && age - sec < 8 ? Math.round(t.mcap * 10) / 10 : null;
  }
}
async function probeFeatures() {
  if (probing || !(CFG.FEATURE_PROBES_HOUR > 0)) return;
  const n = now(); while (probeLog.length && probeLog[0] < n - 3600e3) probeLog.shift();
  if (probeLog.length >= CFG.FEATURE_PROBES_HOUR) return;
  let best = null;
  for (const t of tokens.values()) {
    if (t.fxTry || t.mayhem || t.venue !== 'curve' || !t.creator || !(t.mcap > 0)) continue;
    const age = (n - t.firstSeen) / 1000; if (age < 30 || age > 900) continue;
    const sampled = [...t.mint].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 8 === 0;
    if (t.mcap < 40 && !sampled) continue;
    if (!best || t.mcap > best.mcap) best = t;
  }
  if (!best) return;
  const t = best; t.fxTry = true; probing = true; probeLog.push(n); stats.probes = (stats.probes || 0) + 1;
  try {
    const [lg, sg] = await Promise.allSettled([probeCall('getTokenLargestAccounts', [t.mint]), probeCall('getSignaturesForAddress', [t.creator, { limit: 100 }])]);
    let ok = '';
    if (lg.status === 'fulfilled') { // holder concentration
      const supply = t.supply || 1e9, accs = (lg.value?.value || []).map(x => Number(x.uiAmountString ?? x.uiAmount ?? 0)).filter(Number.isFinite).sort((a, b) => b - a);
      const ci = accs.findIndex(v => t.rTok > 0 && Math.abs(v - t.rTok) / t.rTok < 0.03); if (ci >= 0) accs.splice(ci, 1); // the bonding curve's own account is not a holder
      const share = k => Math.round(accs.slice(0, k).reduce((a, v) => a + v, 0) / supply * 1e4) / 1e4;
      t.hTop1 = share(1); t.hTop5 = share(5); t.hTop10 = share(10); t.hN = accs.length; ok += 'h';
    }
    if (sg.status === 'fulfilled' && Array.isArray(sg.value)) { // creator wallet activity
      const sigs = sg.value, times = sigs.map(x => x.blockTime).filter(Boolean);
      t.cSigs = sigs.length; t.cOldS = times.length ? Math.round(n / 1000 - Math.min(...times)) : 0; t.cSigs1h = times.filter(x => x > n / 1000 - 3600).length; t.cErr = sigs.filter(x => x.err).length; ok += 'c';
    }
    if (!ok) throw new Error(String((lg.reason || sg.reason)?.message || 'no data'));
    t.fxOk = ok; t.fxAt = n; t.fxAge = Math.round((n - t.firstSeen) / 1000); // fxOk: h = holders answered, c = creator history answered
  } catch (e) { t.fxErr = String(e.message || e).slice(0, 60); stats.probeErrs = (stats.probeErrs || 0) + 1; }
  finally { probing = false; }
}
function archTok(t, why) { // one labelled row per token that leaves the market: features at probe time, price checkpoints, how far it went and where it ended
  try {
    archQ.push(JSON.stringify({ k: 'tok', mint: t.mint, sym: t.sym, venue: t.venue, why, createdAt: t.createdAt, firstSeen: t.firstSeen, droppedAt: now(), creator: t.creator || '', devBuy: t.devBuy || 0, mayhem: !!t.mayhem,
      mcap0: t.mcap0, cp: t.cp || {}, athMcap: Math.round((t.ath || 0) * (t.supply || 1e9) * 10) / 10, last: Math.round((t.mcap || 0) * 10) / 10, progress: Math.round((t.progress || 0) * 1e3) / 1e3, fx: fxOf(t), fxErr: t.fxErr }));
    if (archQ.length > 50000) archQ.splice(0, archQ.length - 50000);
  } catch {}
}
// ---- permanent history (see store.archive). The engine keeps only the newest rows in its state file; this records everything as it happens.
const archQ = [], archCur = { t: null, g: null, e: null, lt: null, lg: null }; let archSkipFirst = false;
function archNew(list, key, kind) {
  if (!Array.isArray(list) || !list.length) return;
  const i = archCur[key] ? list.lastIndexOf(archCur[key]) : -1, fresh = list.slice(i + 1); archCur[key] = list[list.length - 1];
  for (const o of fresh) { try { archQ.push(JSON.stringify({ k: kind, ...o })); } catch {} }
}
function flushArchive() {
  try {
    if (archSkipFirst) { archSkipFirst = false; archCur.t = trades[trades.length - 1] || null; archCur.g = graveyard[graveyard.length - 1] || null; archCur.e = events[events.length - 1] || null; archCur.lt = L.trades?.[L.trades.length - 1] || null; archCur.lg = L.graveyard?.[L.graveyard.length - 1] || null; return; } // what a reload brings back was archived by the run that made it
    archNew(trades, 't', 'trade'); archNew(graveyard, 'g', 'dead'); archNew(events, 'e', 'event'); archNew(L.trades, 'lt', 'liveTrade'); archNew(L.graveyard, 'lg', 'liveDead');
    if (archQ.length > 50000) archQ.splice(0, archQ.length - 50000); // a sink that never answers must not grow memory
    if (!archQ.length || !store.archive) return;
    const rows = archQ.splice(0); stats.archived = (stats.archived || 0) + rows.length;
    try { store.archive(rows); } catch { archQ.unshift(...rows.slice(-5000)); }
  } catch (e) { stats.lastError = 'archive: ' + e.message; }
}
function save() {
  try {
    let json = '';
    for (let lv = saveLevel; lv < SAVE_LEVELS.length; lv++) { json = JSON.stringify(buildSave(lv)); if (json.length <= SAVE_MAX || lv === SAVE_LEVELS.length - 1) { stats.saveLevel = lv; break; } }
    stats.saveChars = json.length; store.save(json); flushArchive();
  } catch (e) { stats.lastError = 'save: ' + e.message; }
}
// The page reports that its storage refused the write: save again, lighter, and keep to that level.
function saveFailed() {
  stats.saveFails = (stats.saveFails || 0) + 1;
  const next = Math.min(SAVE_LEVELS.length - 1, Math.max(saveLevel, stats.saveLevel || 0) + 1);
  if (next === saveLevel && saveLevel === SAVE_LEVELS.length - 1) return; // already the lightest copy: do not loop
  saveLevel = next; save();
}
function load() {
  if (CFG.FRESH) return false;
  let raw = null; try { raw = store.load(); } catch {}
  if (!raw) return false;
  try {
    const d = JSON.parse(raw);
    ({ startedAt, seq, evalCount, graveyard, trades, events, totalHist } = d); archSkipFirst = true;
    squadHist = Array.isArray(d.squadHist) ? d.squadHist : [];
    if (d.deadAgg) deadAgg = d.deadAgg; else { deadAgg = emptyAgg(); for (const g of graveyard) addDead(deadAgg, g); }
    lastEvalAt = d.savedAt ? d.lastEvalAt : Math.max(d.lastEvalAt || 0, now() - CFG.EVAL_MIN * 60e3); // saves with a timestamp: the time the page was closed does not count toward the next evaluation (see pauseFor)
    agents = d.agents.map(a => ({ ...a, positions: new Map(a.positions.map(p => [p.mint, p])), cooldown: new Map(a.cooldown), pending: [] }));
    for (const a of agents) { // a damaged save (null where a number was) must not put NaN into equity, scores or genes
      a.capital = Number.isFinite(a.capital) && a.capital > 0 ? a.capital : CFG.START_SOL;
      for (const k of ['cash', 'realized', 'fees', 'eq', 'peakEq', 'maxDD']) if (!Number.isFinite(a[k])) a[k] = k === 'eq' || k === 'peakEq' || k === 'cash' ? a.capital : 0;
      a.tier ??= a.exam2 ? 2 : a.exam1 ? 1 : 0; a.base ||= { closed: 0, wins: 0, losses: 0, realized: 0, fees: 0 }; a.banked = Number.isFinite(a.banked) ? a.banked : 0; a.career ||= [];
      // Running sums for the t-statistic (an older save has none): exact when the book covers every trade at the tier, else left out and tierTStat falls back to the book.
      if (!(a.rs && Number.isFinite(a.rs.n) && Number.isFinite(a.rs.s) && Number.isFinite(a.rs.ss))) {
        const n = a.closed - (a.base.closed || 0), bk = Array.isArray(a.book) ? a.book : [];
        if (n <= 0) a.rs = { n: 0, s: 0, ss: 0 };
        else if (bk.length >= n && bk.slice(-n).every(r => Number.isFinite(r.ret))) { let q = 0, q2 = 0; for (const r of bk.slice(-n)) { q += r.ret; q2 += r.ret * r.ret; } a.rs = { n, s: q, ss: q2 }; }
        else a.rs = null;
      }
      for (const [m, p] of [...a.positions]) if (!(p.solIn > 0 && p.tokens > 0)) a.positions.delete(m);
      fixGenes(a.genes, a.squad);
    }
    seq.j ||= 0;
    liveLoad(d.live);
    for (const a of agents) { a.genes.speed ??= 0.5; a.genes.slip ??= 0.15; ensureCost(a); ensureLearn(a); if (!a.journal.length) jot(a, 'note', `Journal started (this agent was already trading: ${a.closed} trades so far). Reviews begin after ${LEARN.REVIEW_EVERY} more.`); }
    for (const t of d.tokens) { tokens.set(t.mint, { ...t, updatedAt: 0, migrating: t.migrating, firstSeen: now() - 60e3 }); if (t.migrating) migrationQueue.set(t.mint, { since: now(), nextTry: 0 }); }
    if (d.savedAt && now() - d.savedAt > GAP_MS) pauseFor(now() - d.savedAt);
    log('info', null, null, `resumed ${agents.length} agents, ${graveyard.length} in the graveyard`);
    return true;
  } catch (e) { console.error('could not load state, starting fresh:', e.message); return false; }
}

// ---------------------------------------------------------------- main loop
const sleep = ms => new Promise(r => setTimeout(r, ms));
let running = true;
let lastSample = 0, lastSave = 0, lastTickAt = 0;
// A laptop that slept, or a background tab whose timers ran once a minute, leaves a hole in time. Nothing happened in it as far as
// the engine knows, so the hole is a pause: every clock that measures "how long" moves forward by the gap, so max-hold exits,
// the evaluation timer, cooldowns, learning-window ages and migration timeouts do not fire all at once. Price history is cleared
// (momentum across the hole is not momentum) and orders queued before it are dropped (their quotes are stale).
const GAP_MS = num('GAP_MS', 90e3);
function pauseFor(gap) {
  lastEvalAt += gap; lastSample += gap; stats.pauses = (stats.pauses || 0) + 1; stats.pausedMs = (stats.pausedMs || 0) + gap;
  for (const a of allAgents()) {
    a.bornAt += gap; a.pending = [];
    for (const p of a.positions.values()) p.openedAt += gap;
    for (const [m, ts] of a.cooldown) a.cooldown.set(m, ts + gap);
    for (const r of a.book || []) if (r.watchUntil) { // a follow-up across the hole would measure the hole, not the exit
      r.watchUntil = 0; const e = a.journal.find(x => x.ref === r.id); if (e) { e.after = 'Follow-up skipped: the arena was paused (computer asleep or tab suspended).'; e.watching = false; }
    }
  }
  for (const t of tokens.values()) { t.hist = []; t._f = null; t.lastChange = now(); t.firstSeen = now(); if (t.gradAt) t.gradAt += gap; }
  for (const m of migrationQueue.values()) { m.since += gap; m.nextTry = 0; }
  for (const d of dropped.values()) if (d && typeof d === 'object') d.at += gap;
  log('info', null, null, `paused ${Math.round(gap / 60e3)} min (asleep or throttled): timers shifted, orders from before dropped`);
}
async function tick() {
  const t0 = now();
  if (lastTickAt && t0 - lastTickAt > GAP_MS + CFG.TICK_MS) pauseFor(t0 - lastTickAt - CFG.TICK_MS);
  lastTickAt = t0;
  for (const t of tokens.values()) t._f = null;
  let err = null;
  try { await refreshMarket(); } catch (e) { err = e; }
  engineHooks.refreshed?.(t0, err); // RECORD: writes what the market looked like this tick
  if (err) throw err;
  executePending(); // orders decided last tick fill at this tick's reserves
  riskCheck();
  learnTick();
  decide();
  try { liveTick(); } catch (e) { stats.lastError = 'live: ' + e.message; try { liveHalt('internal error in the live tier: ' + String(e.message).slice(0, 80), true); } catch {} } // a fault in the live tier stops the live tier (entries off, positions sold), never the paper arena
  ladder();
  topUpUntested();
  if (now() - lastEvalAt >= CFG.EVAL_MIN * 60e3) evaluate();
  checkpoints();
  if (stats.ticks % 5 === 0) prune();
  if (now() - lastSample >= 15e3) { sampleHistories(); lastSample = now(); }
  if (now() - lastSave >= CFG.SAVE_MS) { save(); lastSave = now(); }
  stats.ticks++; stats.lastTickMs = now() - t0;
}
async function mainLoop() {
  while (running) {
    const t0 = now();
    try { await tick(); } catch (e) { stats.lastError = e.message; console.error('tick error:', e.message); }
    probeFeatures().catch(() => {}); // live loop only (tests and replays call tick() directly and never touch the network)
    if (CFG.RUN_MIN && now() - startedAt >= CFG.RUN_MIN * 60e3) { stop('run time reached'); break; }
    await sleep(Math.max(200, CFG.TICK_MS - (now() - t0)));
  }
}
function stop(why) {
  if (!running) return;
  running = false;
  for (const a of agents) a.eq = equity(a);
  for (const t of tokens.values()) archTok(t, 'stop'); // tokens still on the market when the run ends keep their outcome row
  sampleHistories(); save();
  log('info', null, null, `stopped: ${why}`);
  store.final(snapshot(true));
  store.exit();
}

// @node-tail-begin
const dashboardPath = path.join(DIR, 'dashboard.html');
const EMBEDDED_DASHBOARD = null; // filled in by build-single.mjs
const server = http.createServer((req, res) => {
  // Only this computer's own dashboard may talk to the engine: a web page on another site can POST to 127.0.0.1 without a preflight (a text/plain body), and DNS rebinding sends a foreign Host.
  const isLocal = h => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(h || '');
  let fromLocal = true; if (req.headers.origin) { try { fromLocal = isLocal(new URL(req.headers.origin).host); } catch { fromLocal = false; } }
  if (!isLocal(req.headers.host) || (req.method === 'POST' && !fromLocal)) { res.writeHead(403); return res.end('forbidden'); }
  if (req.url.startsWith('/debug')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ dropStats, tokens: [...tokens.values()].map(t => ({ sym: t.sym, venue: t.venue, ageS: Math.round((now() - t.createdAt) / 1000), seenS: Math.round((now() - t.firstSeen) / 1000), mcap: Math.round(t.mcap), progress: t.progress, dead: t.dead, migrating: t.migrating, mayhem: !!t.mayhem, quietS: Math.round((now() - t.lastChange) / 1000), updated: t.updatedAt > 0, src: t.src })) }));
  }
  if (req.method === 'POST' && req.url === '/live') { // live-tier controls; the server only listens on 127.0.0.1
    let body = ''; req.on('data', c => { body += c; if (body.length > 2000) req.destroy(); });
    req.on('end', () => { let r; try { r = liveConfig(JSON.parse(body || '{}')); } catch { r = { ok: false, error: 'bad request' }; } res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r)); });
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/live/orders')) { // read by the optional executor on this computer; the Host/Origin guard above keeps other sites out
    const after = Number((req.url.match(/[?&]after=(\d+)/) || [])[1] || 0);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, seq: L.oseq || 0, mode: L.mode, halted: !!L.halt, orders: L.outbox.filter(o => o.seq > after).slice(-100) }));
  }
  if (req.method === 'GET' && req.url.startsWith('/export')) { // full state as a restorable backup
    res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="jarvis-arena-state.json"', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(buildSave(0)));
  }
  if (req.method === 'GET' && req.url.startsWith('/archive.ndjson')) { // every trade, dead agent and event since the archive began
    flushArchive(); const f = archivePath();
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'content-disposition': 'attachment; filename="jarvis-arena-archive.ndjson"', 'cache-control': 'no-store' });
    if (!f || !fs.existsSync(f)) return res.end('');
    return fs.createReadStream(f).pipe(res);
  }
  if (req.url.startsWith('/state')) {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(snapshot()));
  }
  fs.readFile(dashboardPath, (err, html) => {
    if (err && !EMBEDDED_DASHBOARD) { res.writeHead(404); return res.end('dashboard.html not found next to arena.mjs'); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(err ? EMBEDDED_DASHBOARD : html);
  });
});

// @node-tail-end
if (!load()) {
  startedAt = now(); lastEvalAt = now();
  for (const squad of Object.keys(SQUADS)) {
    for (let i = 0; i < CFG.AGENTS_PER_SQUAD; i++) {
      const arch = ARCHETYPES[squad][i];
      if (arch) { const { style, ...g } = arch; jot(newAgent(squad, fixGenes({ ...g }, squad), [], 1, style), 'note', `Started as the ${style} archetype with ${CFG.START_SOL} SOL.`); }
      else jot(newAgent(squad, randomGenes(squad), [], 1, 'Random'), 'note', `Started with a random genome and ${CFG.START_SOL} SOL.`);
    }
  }
  log('info', null, null, `arena started: ${agents.length} agents x ${CFG.START_SOL} SOL paper capital`);
}
// @node-tail-begin
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
server.listen(CFG.PORT, '127.0.0.1', () => console.log(`dashboard: http://127.0.0.1:${CFG.PORT}`));
server.on('error', e => console.error('dashboard server:', e.message));
// RECORD=path.ndjson.gz: record the live market every tick for replay.mjs (see record.mjs)
if (ENV.RECORD) await (await import('./record.mjs')).startRecorder({
  hooks: engineHooks, ENV, CFG, LEARN, LAND_MIN, LAND_MAX, GENES, ARCHETYPES, stats, refreshMarket, snapshot,
  get tokens() { return tokens; }, get agents() { return agents; }, get feeMkt() { return feeMkt; }, get solUsd() { return solUsd; },
  get state() { return { startedAt, lastEvalAt, evalCount, seq, deadAgg, graveyard }; },
  agentsJson: () => agents.map(a => ({ ...a, positions: [...a.positions.values()], cooldown: [...a.cooldown.entries()] })),
});
// @node-tail-end
// ---------------------------------------------------------------- fast discovery (WebSocket feed)
// Streams new pump.fun tokens a second or two after they land on chain, and their migrations to
// PumpSwap, instead of waiting minutes for GeckoTerminal / DexScreener. Paste below gtLoop() in
// arena.mjs and start it next to the other loops:  feedLoop(feedOnNewToken, feedOnMigration);
//
// How: ONE WebSocket to a Solana RPC, two narrow logsSubscribe filters (standard RPC methods, no key):
//   mentions pump.fun mint-authority PDA  TSLvdd1p...  -> only create / create_v2 txs  (~25/min, ~4 KB/s)
//   mentions pump.fun withdraw authority  39azUYFW...  -> only migrate / migrate_v2 txs (~1/min)
// Never subscribe to `mentions: [pump program]`: that is every pump.fun trade (~350 msg/s, ~475 KB/s).
// Events are decoded from the Anchor "Program data:" log lines (layouts: pump-fun/pump-public-docs,
// idl/pump.json CreateEvent + TradeEvent, idl/pump_amm.json CreatePoolEvent).
// Endpoints, in order: ENV.FEED_WSS (comma list, optional), the free publicnode and mainnet-beta
// sockets, then the wss:// form of each CFG.RPC_URLS entry (a metered RPC such as Helius comes last).
// Same code for Node 22 (global WebSocket) and a Web Worker: no imports, only fetch/atob/TextDecoder.
// Uses engine helpers: fromB64, b58, now, sleep, running, stats, log, CFG, ENV, and in the two
// handlers at the bottom: tokens, dropped, switchToAmm, WSOL, PUMPSWAP_PROGRAM.
const FEED = {
  MINT_AUTH: 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM',
  MIGRATOR: '39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg',
  PUMP: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
  AMM: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',
  // base64 of the first 6 bytes of each Anchor event discriminator = first 8 chars of the log payload
  P_CREATE: 'G3KpTd7r', // pump CreateEvent             [27,114,169,77,222,235,99,118]
  P_TRADE: 'vdt/007m', // pump TradeEvent              [189,219,127,211,78,230,97,238]
  P_MIGR: 'velduVyU', // pump CompletePumpAmmMigrationEvent [189,233,93,185,92,148,234,148] (often cut off)
  P_POOL: 'sTEM0qB2', // pump_amm CreatePoolEvent      [177,49,12,210,160,118,167,116]
  COMMITMENT: 'confirmed', // 'processed' is ~0.5 s sooner but repeats notifications and can report dropped forks
  SILENCE_MS: 60e3, // no create for this long => the socket is dead or the server is not delivering: reconnect
  ACK_MS: 15e3, // subscriptions not acknowledged in time => next endpoint
  FREE: ['wss://solana-rpc.publicnode.com', 'wss://api.mainnet-beta.solana.com'],
};
const feedText = new TextDecoder();
const feedSyms = new Map(); // mint -> symbol, so a migration of a coin seen at creation gets its name

function feedUrls() {
  const env = typeof ENV !== 'undefined' && ENV ? ENV : {};
  const own = String(env.FEED_WSS || '').split(',').map(x => x.trim()).filter(Boolean);
  const fromRpc = (CFG.RPC_URLS || []).map(u => u.replace(/^http(s?):\/\//, 'ws$1://'));
  return [...own, ...FEED.FREE, ...fromRpc].filter((x, i, a) => x && a.indexOf(x) === i);
}
const feedHost = u => u.replace(/^wss?:\/\//, '').split(/[/?]/)[0];

// Little-endian borsh reader. Throws RangeError past the end, so truncated payloads are caught.
function feedReader(b, start) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = start;
  const need = n => { if (o + n > b.length) throw new RangeError('short event'); };
  return {
    pk() { need(32); const s = b58(b.subarray(o, o + 32)); o += 32; return s; },
    u64() { need(8); const v = Number(dv.getBigUint64(o, true)); o += 8; return v; },
    i64() { need(8); const v = Number(dv.getBigInt64(o, true)); o += 8; return v; },
    u8() { need(1); return b[o++]; },
    bool() { need(1); return b[o++] === 1; },
    str() { need(4); const n = dv.getUint32(o, true); o += 4; need(n); const s = feedText.decode(b.subarray(o, o + n)); o += n; return s; },
  };
}
function feedDecodeCreate(b) {
  const r = feedReader(b, 8);
  const e = { name: r.str(), sym: r.str(), uri: r.str(), mint: r.pk(), curve: r.pk(), user: r.pk(), creator: r.pk(), ts: r.i64(),
    vTok: r.u64() / 1e6, vSol: r.u64() / 1e9, rTok: r.u64() / 1e6, supply: r.u64() / 1e6 };
  try { // fields added over time; older events stop earlier
    e.tokenProgram = r.pk(); e.mayhem = r.bool(); e.cashback = r.bool(); e.quoteMint = r.pk(); r.u64(); e.creatorFeeBps = r.u64();
  } catch {}
  if (!e.quoteMint || e.quoteMint === '11111111111111111111111111111111') e.quoteMint = WSOL; // default key = SOL curve
  return e;
}
function feedDecodeTrade(b) {
  const r = feedReader(b, 8);
  return { mint: r.pk(), sol: r.u64() / 1e9, tok: r.u64() / 1e6, isBuy: r.bool(), user: r.pk(), ts: r.i64(),
    vSol: r.u64() / 1e9, vTok: r.u64() / 1e6, rSol: r.u64() / 1e9, rTok: r.u64() / 1e6 };
}
function feedDecodePool(b) { // pump_amm CreatePoolEvent, fixed offsets
  if (b.length < 205) throw new RangeError('short pool event');
  const r = feedReader(b, 8);
  const ts = r.i64();
  return { ts, mint: b58(b.subarray(50, 82)), quoteMint: b58(b.subarray(82, 114)), pool: b58(b.subarray(173, 205)),
    quoteLiq: Number(new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(140, true)) / 1e9, mayhem: b.length > 333 && b[333] === 1 };
}
function feedDecodeMigr(b) { // pump CompletePumpAmmMigrationEvent
  const r = feedReader(b, 8);
  const e = { user: r.pk(), mint: r.pk() }; r.u64(); r.u64(); r.u64(); e.curve = r.pk(); e.ts = r.i64(); e.pool = r.pk();
  try { e.quoteMint = r.pk(); } catch {}
  return e;
}

// logs of one create tx -> [{mint, sym, name, curve, creator, ...}] (normally one)
function feedParseCreate(logs) {
  const out = [];
  for (const l of logs) {
    if (!l.startsWith('Program data: ')) continue;
    const d = l.slice(14), p = d.slice(0, 8);
    try {
      if (p === FEED.P_CREATE) out.push(feedDecodeCreate(fromB64(d)));
      else if (p === FEED.P_TRADE && out.length) {
        const t = feedDecodeTrade(fromB64(d));
        const c = out.find(x => x.mint === t.mint);
        if (c && t.isBuy && !c.buy) c.buy = t; // the creator's first buy in the same tx
      }
    } catch { stats.wsBad = (stats.wsBad || 0) + 1; }
  }
  return out;
}
// logs of one withdraw-authority tx -> {mint, pool, quoteMint, ts} | 'noop' | null (needs a lookup)
function feedParseMigration(logs) {
  let m = null;
  for (const l of logs) {
    if (!l.startsWith('Program data: ')) continue;
    const d = l.slice(14), p = d.slice(0, 8);
    try {
      if (p === FEED.P_POOL) { const e = feedDecodePool(fromB64(d)); m = { ...e, ...(m || {}) }; }
      else if (p === FEED.P_MIGR) { const e = feedDecodeMigr(fromB64(d)); m = { ...(m || {}), ...e }; }
    } catch { stats.wsBad = (stats.wsBad || 0) + 1; }
  }
  if (m) return m;
  if (logs.some(l => l.includes('already migrated'))) return 'noop'; // the migrator retries; nothing new
  if (logs.some(l => /Instruction: Migrate/.test(l))) return null;
  return 'noop';
}
// Rare: a real migration whose logs lost both events. Read the instruction accounts instead
// (migrate: mint #2, pool right after the PumpSwap program id). Free endpoint first.
async function feedLookupMigration(sig) {
  const urls = ['https://solana-rpc.publicnode.com', ...(CFG.RPC_URLS || [])].filter((x, i, a) => a.indexOf(x) === i);
  for (const url of urls) {
    try {
      rpcCount(rpcFor(url)); // a raw fetch to an RPC endpoint, not through rpc(): counted here, once per request sent
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }] }) });
      const j = await r.json();
      for (const ix of j.result?.transaction?.message?.instructions || []) {
        const acc = ix.accounts || [], k = acc.indexOf(FEED.AMM);
        // migrate: PumpSwap program at #8, quote is SOL; migrate_v2: at #9, quote mint at #3
        if (ix.programId === FEED.PUMP && k > 2 && acc[k + 1]) return { mint: acc[2], pool: acc[k + 1], quoteMint: k === 9 ? acc[3] : WSOL, ts: j.result.blockTime || 0 };
      }
      if (j.result) return null;
    } catch {}
  }
  return null;
}

// One connection's life. Resolves true if it delivered creates for a while (a healthy endpoint).
function feedSession(url, onNewToken, onMigration, seen) {
  return new Promise(resolve => {
    const host = feedHost(url), t0 = now();
    let ws, subs = {}, acked = 0, lastCreate = now(), creates = 0, done = false, timer = null;
    const finish = why => {
      if (done) return; done = true; clearInterval(timer);
      try { ws.close(); } catch {}
      if (why) { stats.wsErrors++; stats.wsLastError = `${host}: ${why}`; } // one count per failed session
      resolve(creates > 0 && now() - t0 > 60e3);
    };
    try { ws = new WebSocket(url); } catch (e) { return finish('connect: ' + e.message); }
    ws.onopen = () => {
      const sub = (id, who) => { rpcCount(rpcFor(url)); ws.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'logsSubscribe', params: [{ mentions: [who] }, { commitment: FEED.COMMITMENT }] })); }; // each logsSubscribe is an RPC request: counted once
      sub(1, FEED.MINT_AUTH); sub(2, FEED.MIGRATOR);
    };
    ws.onmessage = ev => { try { onFeedMsg(ev); } catch (err) { stats.wsErrors++; stats.wsLastError = 'feed message: ' + err.message; } };
    const onFeedMsg = ev => {
      const raw = typeof ev.data === 'string' ? ev.data : '';
      stats.wsMsgs++; stats.wsBytes += raw.length; stats.wsLastMsgAt = now();
      let j; try { j = JSON.parse(raw); } catch { return; }
      if ((j.id === 1 || j.id === 2) && !j.method) {
        if (acked >= 2) { stats.wsBad = (stats.wsBad || 0) + 1; return; } // a stray reply after both subscriptions are up
        if (j.error || typeof j.result !== 'number') { return finish('subscribe refused: ' + String(JSON.stringify(j.error ?? j.result ?? null)).slice(0, 120)); }
        subs[j.result] = j.id === 1 ? 'create' : 'migr';
        if (++acked === 2) { stats.wsHost = host; log('info', null, null, `discovery feed connected (${host})`); }
        return;
      }
      const kind = subs[j.params?.subscription], v = j.params?.result?.value;
      if (!kind || !v || v.err || !Array.isArray(v.logs)) return; // failed txs are not launches
      if (seen.has(v.signature)) return;
      seen.set(v.signature, now());
      if (seen.size > 4000) { let n = 0; for (const k of seen.keys()) { seen.delete(k); if (++n >= 1000) break; } }
      if (kind === 'create') {
        lastCreate = now();
        const list = feedParseCreate(v.logs);
        if (!list.length) { if (v.logs.some(l => /Instruction: Create(V2)?$/.test(l))) stats.wsTrunc = (stats.wsTrunc || 0) + 1; return; } // else e.g. a PumpSwap CreatePool
        for (const e of list) {
          creates++; stats.wsNew++;
          const tok = { ...e, createdAt: e.ts * 1000, seenAt: now(), sig: v.signature, slot: j.params.result.context?.slot || 0,
            buySol: e.buy ? e.buy.sol : 0, buyTok: e.buy ? e.buy.tok : 0 };
          delete tok.ts; delete tok.buy;
          if (e.buy) { tok.vSol = e.buy.vSol; tok.vTok = e.buy.vTok; tok.rTok = e.buy.rTok; } // reserves after the creator's buy
          stats.wsLagMs = Math.round(stats.wsLagMs ? stats.wsLagMs * 0.9 + (tok.seenAt - tok.createdAt) * 0.1 : tok.seenAt - tok.createdAt);
          feedSyms.set(tok.mint, tok.sym); if (feedSyms.size > 5000) feedSyms.delete(feedSyms.keys().next().value);
          try { onNewToken(tok); } catch (err) { stats.wsErrors++; stats.wsLastError = 'onNewToken: ' + err.message; }
        }
      } else {
        const m = feedParseMigration(v.logs);
        if (m === 'noop') return;
        const emit = mm => {
          if (!mm || !mm.mint || !mm.pool) return;
          stats.wsMigr = (stats.wsMigr || 0) + 1;
          const ev2 = { mint: mm.mint, pool: mm.pool, quoteMint: mm.quoteMint || WSOL, migratedAt: mm.ts ? mm.ts * 1000 : now(), seenAt: now(),
            sig: v.signature, sym: feedSyms.get(mm.mint) || '', quoteLiq: mm.quoteLiq || 0, mayhem: !!mm.mayhem };
          try { onMigration(ev2); } catch (err) { stats.wsErrors++; stats.wsLastError = 'onMigration: ' + err.message; }
        };
        if (m) emit(m); else { stats.wsLookups = (stats.wsLookups || 0) + 1; feedLookupMigration(v.signature).then(emit, () => {}); }
      }
    };
    ws.onerror = () => finish('socket error');
    ws.onclose = e => finish(done ? '' : `closed ${e.code}${e.reason ? ' ' + e.reason : ''}`);
    timer = setInterval(() => {
      if (!running) return finish('');
      if (acked < 2 && now() - t0 > FEED.ACK_MS) return finish('no subscription ack');
      if (now() - lastCreate > FEED.SILENCE_MS) return finish(`no launches for ${Math.round(FEED.SILENCE_MS / 1000)} s`);
    }, 2000);
  });
}

// Runs until `running` is false. Never throws. Rotates endpoints and backs off on failure.
async function feedLoop(onNewToken, onMigration) {
  Object.assign(stats, { wsMsgs: 0, wsBytes: 0, wsNew: 0, wsMigr: 0, wsErrors: 0, wsReconnects: 0, wsHost: '', wsLagMs: 0 });
  if (typeof WebSocket === 'undefined') { log('info', null, null, 'discovery feed off: no WebSocket here'); return; }
  const urls = feedUrls(), seen = new Map();
  let i = 0, fails = 0;
  while (running) {
    let healthy = false;
    try { healthy = await feedSession(urls[i % urls.length], onNewToken, onMigration, seen); }
    catch (e) { stats.wsErrors++; stats.wsLastError = String(e.message).replace(/api-key=[^&\s]+/gi, 'api-key=***'); }
    if (!running) break;
    stats.wsReconnects++; stats.wsHost = '';
    if (healthy) fails = 0;
    else { fails++; i++; if (fails % urls.length === 0) log('info', null, null, `discovery feed: every endpoint failing (${stats.wsLastError || '?'})`); }
    try { await sleep(healthy ? 500 : Math.min(60e3, 1000 * 2 ** Math.min(fails, 6)) + Math.random() * 500); } catch {}
  }
}

// ---- wiring into the engine (mirrors ingestPool / switchToAmm). Start with:
//      feedLoop(feedOnNewToken, feedOnMigration);
function feedOnNewToken(e) {
  if (e.quoteMint !== WSOL) { stats.wsSkipQuote = (stats.wsSkipQuote || 0) + 1; return; } // curve math here is SOL-only
  if (e.mayhem) { stats.wsMayhem = (stats.wsMayhem || 0) + 1; if (CFG.SKIP_MAYHEM) return; } // mayhem-mode launches are counted but not tracked or traded (SKIP_MAYHEM=0 trades them)
  if (tokens.has(e.mint) || skipMints.has(e.mint)) return;
  const d = dropped.get(e.mint), dAt = typeof d === 'number' ? d : (d && d.at) || 0; // dropped holds a time or {at, venue, ath}
  if (dAt && now() - dAt < 10 * 60e3) return;
  tokens.set(e.mint, {
    mint: e.mint, sym: String(e.sym || '').slice(0, 16) || e.mint.slice(0, 4), venue: 'curve', addr: e.curve, vaults: null,
    createdAt: e.createdAt || now(), firstSeen: now(), migratedAt: 0, supply: e.supply || 1e9, src: 'ws',
    price: 0, mcap: 0, progress: 0, q: 0, hist: [], ath: d && d.venue === 'curve' ? d.ath || 0 : 0, lastChange: now(), updatedAt: 0,
    complete: false, migrating: false, dead: false, mayhem: !!e.mayhem, cashback: !!e.cashback,
    creator: e.creator || '', devBuy: e.buySol || 0, // who launched it and how much SOL the creator bought in the launch tx (recorded for research)
  });
  stats.discovered++;
}
function feedOnMigration(m) {
  if (m.quoteMint !== WSOL) return;
  const t = tokens.get(m.mint);
  if (!t && m.mayhem && CFG.SKIP_MAYHEM) return; // a mayhem-mode pool is not tracked or traded
  if (t) { if (m.mayhem) t.mayhem = true; if (t.venue === 'curve') switchToAmm(t, m.pool, m.migratedAt); return; }
  // Mayhem-mode pools graduate with ~0.05-6 SOL in the vault; refreshMarket prices them on vault + Pool.virtual_quote_reserves.
  if (skipMints.has(m.mint)) return;
  const d = dropped.get(m.mint), dAt = typeof d === 'number' ? d : (d && d.at) || 0;
  if (dAt && now() - dAt < 10 * 60e3) return;
  tokens.set(m.mint, {
    mint: m.mint, sym: String(m.sym || '').slice(0, 16) || m.mint.slice(0, 4), venue: 'amm', addr: m.pool, vaults: null,
    createdAt: m.migratedAt, firstSeen: now(), migratedAt: m.migratedAt, supply: 1e9, src: 'ws',
    price: 0, mcap: 0, progress: 1, q: 0, hist: [], ath: 0, lastChange: now(), updatedAt: 0,
    complete: true, migrating: false, dead: false, mayhem: !!m.mayhem,
  });
  stats.discovered++;
}

if (CFG.FEED) feedLoop(feedOnNewToken, feedOnMigration);
gtLoop(); migrationLoop(); solPriceLoop(); feeLoop(); mainLoop();
