# J.A.R.V.I.S. memecoin arena

Evolutionary **paper** trading of Solana memecoins. No wallet, no keys, no real orders.

## Run it

Three ways, same engine and dashboard:

1. **In a browser, nothing to install:** open `dist/arena-live.html` (built by `node build-browser.mjs`) in Chrome, Edge or Firefox.
   The engine runs in a Web Worker in that tab, so it keeps trading in a background tab, and saves to the browser's
   localStorage every 10 s. Settings go in the address bar, e.g. `arena-live.html?eval_min=5&start_sol=20`;
   `?fresh=1` ignores the saved state once. Only one tab per browser runs the engine.
2. **One Node file:** `node jarvis-arena.mjs` (built by `node build-single.mjs`, dashboard embedded), then open http://127.0.0.1:8787.
3. **From source:** `node arena.mjs` with `dashboard.html` next to it, then open http://127.0.0.1:8787.

Node 20 or newer, no npm packages. Node runs 24/7 without a browser tab and saves to `arena-state.json` every 30 s,
so a restart resumes the same population (`FRESH=1` starts over).

Useful settings (environment variables for Node, address-bar parameters for the browser page):

| Variable | Default | What it does |
|---|---|---|
| `START_SOL` | 10 | Paper capital per new agent |
| `AGENTS_PER_SQUAD` | 4 | Agents in each of the three squads |
| `EVAL_MIN` | 10 | Minutes between evaluations (rewards, terminations, births) |
| `KILL_DRAWDOWN` | 0.4 | An agent that loses this share of its capital dies at once |
| `REWARD_SOL` | 2 | Extra capital for each squad champion at every evaluation |
| `TICK_MS` | 1500 | How often reserves are read and decisions made |
| `RPC_URL` | free public RPCs | Comma-separated list, tried in order with automatic fallback. A private RPC (Helius, Triton, QuickNode) is faster. In the browser page, set it under **Settings** |
| `MAX_TRACKED` | 190 (browser 100) | Most accounts read per tick |
| `RUN_MIN` | 0 | Stop after this many minutes (0 = run until Ctrl+C) |
| `PLATFORM_FEE` | 0 | Trading-terminal fee per trade, e.g. `0.01` for 1%. 0 means your own bot. In the browser page, set it under **Settings** |
| `JITO` | 1 | `0` sends without a Jito tip |
| `FEED` | 1 | `0` turns the WebSocket launch feed off (GeckoTerminal only) |
| `FEED_WSS` | | WebSocket endpoints to try first for the feed, comma-separated |
| `RPC_BUDGET_HOUR` | 0 | Max calls per hour to your own RPC before calls spill over to the free one. 0 = no cap |
| `AMM_FEE` | 0 | 0 = pump.fun's market-cap tiers for PumpSwap; a number forces one rate |
| `CU_CURVE`, `CU_AMM` | 200000, 200000 | Compute-unit limit requested for a bonding-curve trade and a PumpSwap swap. The priority fee is charged on the limit |
| `LAND_MIN`, `LAND_MAX` | 0.4, 0.95 | Chance per tick that a transaction lands, for the cheapest and the most aggressive fee level |
| `ORDER_TTL` | 4 | Ticks a buy keeps trying to land before it is dropped |
| `REVIEW_EVERY` | 4 | Closed trades between an agent's self-reviews |
| `LEARN_MIN_TRADES` | 8 | Closed trades an agent needs before it changes a setting; until then it only notes patterns |
| `LEARN_MEASURE` | 6 | Trades opened after a change that it is judged on before it is kept or undone |
| `LEARN_WINDOW` | 20 | Trades a review looks back over |
| `WATCH_S` | 120 | Seconds a token is followed after an exit |

In the browser page, add any of these to the address as a query, e.g. `...JARVIS-arena-live.html?learn_min_trades=30`.

Free RPCs and their limits, as tested in December 2026: `api.mainnet-beta.solana.com` allows 100 accounts per call but
refuses browser pages; `solana-rpc.publicnode.com` works from browsers, 10 accounts per call (the engine splits calls
automatically); Tatum's public gateway allows only 5 calls a minute, too few for this.

`node export-report.mjs arena-snapshot.json report` turns a finished run into CSV files.

## How it works

**Squads.** New Pairs trade fresh pump.fun launches on the bonding curve. Final Stretch trade curves that are close to graduating. Migrated trade tokens that just moved to PumpSwap.

**The ladder (11 Dec 2026).** Every squad always holds 15 untested agents (tier 0). After 3 closed trades an agent takes the first exam: ahead of its capital moves it up to tier 1, anything else shuts it down. After 12 closed trades at tier 1 it takes the second exam: ahead of its capital and still ahead without its best trade makes tier 2, anything else shuts it down. An agent whose exam is due opens no new trades, closes what it holds, then sits the exam. **Every promotion is a fresh start**: the profit is banked, the account goes back to 10 SOL, and the trade count, best trade, peak and drawdown restart, so each exam and the 40% kill line judge only what the agent does at its current tier (genome, journal and lessons stay). Banked profit counts in the career and arena totals. Tier 2 is the top *paper* tier; the tier table (`examNeed`) is built so a future live tier could sit above it, but nothing here trades real money. Every promotion and every shutdown before the first exam is followed by a newcomer in the same squad, so the bottom rung stays full (up to 60 living agents per squad). An agent that is ahead of its capital is never cut for rank, a drawdown penalty or idleness. Losing 40% of the fresh account ends an agent at once. Position size shrinks as an agent nears that line or gives back its peak, and growing size needs 20 trades and a t-statistic of 2. Newcomers are told the ladder rules and how their squad-mates died.

**Genome.** Each agent has its own entry filters (token age, market-cap window, bonding progress, momentum window and threshold, SOL inflow, distance from the high) and exits (take profit, stop loss, trailing stop, max hold, Final Stretch's sell-before-graduation level), plus position size and max open positions.

**Risk and reward.**
- An agent that loses `KILL_DRAWDOWN` of its capital is terminated on the spot and its positions are sold.
- Every `EVAL_MIN` minutes each squad is ranked by ROI minus half its max drawdown.
- The leader, if it has a positive score and at least one closed trade, gets `REWARD_SOL` more capital and becomes the parent of new agents.
- The last-placed agent with a negative score and at least 3 closed trades is terminated. So is any agent that stayed idle for 2 evaluations while its squad-mates traded.
- Each termination is replaced at once. 80% of replacements are mutated crossovers of the squad's two best agents; the other 20% are random genomes, to keep exploring.

**Journals and self-improvement.**
- Every closed trade gets a post-mortem in the agent's journal: the setup it bought on (momentum, inflow, market cap, token age, bonding progress, distance from the high), how far it went up and down while held, why it exited, and a verdict that separates the decision from the outcome (good decision / bad outcome is variance; bad decision / good outcome is luck to fix).
- The token is followed for 2 minutes after each exit, so the journal records whether the agent sold too early, got shaken out by its stop, or got out in time.
- Every `REVIEW_EVERY` trades the agent reviews its last `LEARN_WINDOW` trades (win rate, return per trade, profit factor, losing streak, exits) and looks for leaks: winners and losers bought on different momentum or inflow, losers that never went green, winners given back, stops that are too tight or too loose, selling too early, trades that go nowhere.
- It changes **one** setting for the biggest leak. It then judges the change on the next `LEARN_MEASURE` trades (default 6), counting only trades opened after the change.
- The change is kept only if return per trade improved by more than the noise (one standard error). Otherwise it is undone, and that setting is left alone for a while. Either way the result becomes a lesson.
- In a test where settings had no effect at all, this rule kept 12% of changes and the genes didn't drift. The earlier rule kept 55%.
- Position size follows results, judged only on trades since the last size change and never while a test is running. It goes up 15% while the edge holds and down 15% while results are negative. It also drops 30% once an agent is 25% below its starting capital.
- An agent that finds no trades while its squad-mates do loosens its entry rules a little, rather than wait to be culled.
- Learned settings live in the genome, so offspring inherit them, together with their parents' lessons.
- The sample sizes are small by design (this is fast trading and agents are culled every few rounds), so a kept change is "not worse yet", not proof. Raise `LEARN_MIN_TRADES` and `LEARN_MEASURE` for stricter evidence.

**Data.**
- A WebSocket launch feed sees new pump.fun coins and migrations about 1.2 s after they land on chain.
  - It uses two narrow `logsSubscribe` filters, on pump.fun's mint authority and on its migration authority, over a free public endpoint (publicnode, then mainnet-beta). Your own RPC is used only if both fail.
  - About 17 MB an hour.
  - Turn it off with `FEED=0`.
- GeckoTerminal finds new and active pump.fun and PumpSwap pools.
  - It stays on as a backup. In a 4-minute test it listed launches 86 s after the feed (median) and never listed 61% of them.
- Solana RPC (`getMultipleAccounts`) reads every tracked bonding curve and PumpSwap pool each tick.
- The feed, or else DexScreener, finds the PumpSwap pool after a token graduates.
- Jupiter supplies the SOL/USD price.

**Costs.** Every paper transaction pays what a real one would.
- DEX fees, inside the swap math (pump.fun's schedule as of 7 Dec 2026):
  - Bonding curve: 1.25%.
  - PumpSwap: tiered by market cap, from 1.25% under 420 SOL down to 0.30% above 98,240 SOL. A fresh migration pays about 1.2%.
  - `AMM_FEE` forces one rate.
- Network base fee: 5,000 lamports per signature.
- Priority fee: compute-unit price × the requested compute-unit limit (200k).
  - A real trade uses about 55–80k compute units on the curve and 90–130k on PumpSwap, but the fee is charged on the limit, failed transactions included.
  - The price is live. On Helius it comes from `getPriorityFeeEstimate` for the pump.fun program and a pump.fun fee account. Otherwise it comes from recent prioritization fees on that account, and failing that from built-in typical values.
- Jito tip: from Jito's live landed-tip floor (25th to 99th percentile), never below the 1,000-lamport minimum.
  - Jito's API refuses browser pages, so the browser page uses typical recent values.
- Token-account rent: 0.00076735 SOL (Token-2022 account at the rent rate that went live 9 Dec 2026). It is locked on each buy and refunded when the sell closes the account.
- pump.fun's volume-tracker account: 0.000682 SOL, once per agent for the curve and once for PumpSwap.
- Optional trading-terminal fee (`PLATFORM_FEE`):
  - pump.fun's own site charges 0.45%.
  - Axiom, Photon, GMGN, Trojan and Bloom charge about 1%.
  - Your own bot pays none.
- Each agent has two more genes. *Fee level* (`speed`) picks its place in the fee market, from the cheapest to the top level. A higher level costs more and lands sooner. *Slippage tolerance* (`slip`) sets how far the price may move from the quote the agent saw before the transaction fails.
- A transaction that has not landed waits for the next tick. A buy that hasn't landed after `ORDER_TTL` ticks is dropped at no cost.
- A transaction that lands past the tolerance fails on chain. It pays the base fee and the full priority fee but no tip, and a failed sell is retried with a fresh quote.
  - This assumes it was also sent outside a Jito bundle, as most terminals do. A bundle-only send would cost nothing when it fails.
- The dashboard's **Where the money goes** panel adds all of this up, plus slippage split into price impact and the move before landing.
- Self-reviews look at execution too. Frequent slippage failures raise the tolerance, landing late raises the fee level, and fees eating the edge lower it.

**Fills.**
- A decision made on one tick fills when its transaction lands (the next tick or later), at the reserves seen then. That models latency and gaps.
- Fills use exact constant-product math, including your own price impact.
- A paper buy never reaches the chain, so before selling, the engine adds the position's own SOL back into the reserves. That way price impact is charged once, not twice.

**Coins it won't trade.**
- pump.fun's "mayhem mode" coins (about 60% of launches) are **not traded** (11 Dec 2026; set `SKIP_MAYHEM=0` to trade them again): the launch feed counts them and drops them, and no agent can open a position in one. The pricing code for them stays in the engine for positions opened with the switch off. Old notes: pump.fun's "mayhem mode" coins (about 60% of launches) are traded like any other coin, with their own pricing rules (details in the mayhem notes): their curve holds almost no real SOL, so a sell can never pay out more than the real SOL in the curve, and the mayhem agent's own trades reset the virtual reserves (price jumps); their PumpSwap pools are priced on vault quote + Pool.virtual_quote_reserves, as are all pools now.
- Coins quoted in anything other than SOL are skipped.
- The dashboard counts both.

**RPC budget.**
- The engine makes about 2,000 RPC calls an hour. That is about 1.5M a month if it runs nonstop, and Helius's free plan has 1M credits a month.
- `RPC_BUDGET_HOUR` caps calls per hour to your own RPC (the first one in `RPC_URL`); the rest go to the free endpoint.
- The browser page sets a 1,300/h cap (about 0.94M a month) for a pasted or built-in RPC. Change it under **Settings** if you have a paid plan.

**Limits.**
- The simulator does not model MEV/sandwich attacks (a wide slippage tolerance invites them in real trading) or token-2022 transfer taxes.
- Landing odds per tick are an assumption, not measured; real landing depends on leader, congestion and route.
- Polling sees only one state per tick, so moves inside a tick are invisible.
- Paper results overstate what a live bot would earn.

## Live tier (tier 3): shadow mode only

The live tier is a separate section with its own agents, ledger, balance, trade tape and graveyard. Nothing in it is added to the paper totals, and paper money is never called "live".

**It never sends a real order.** There is no signing code, no key handling and no "armed" mode (the engine refuses it). The only thing it can do with a wallet is read the balance of a PUBLIC address (`getBalance`). Anything that is not a 32 to 44 character base58 address is refused, not stored and not logged. Never paste a private key or seed phrase anywhere.

- **Balance.** Live balance = pool + live agents' equity. The balance comes from the wallet address (read-only) or from a manual shadow number. Deposits and withdrawals are detected and counted as flows, not profit; sizes follow the balance up and down.
- **Who gets in.** A frozen copy of a tier-2 paper agent passes the gate only with at least 30 trades at tier 2, positive realized profit, a positive robust score and a t-statistic of at least 1.28 on its per-trade returns. A retired twin is not redeployed for 24 hours.
- **Sizing.** Each slot gets (balance - reserve) x 80% / 3 agents. An order is at most 4% of the balance and 0.5 SOL; everything open is at most 60% of the balance.
- **Breakers.** 20% down from peak: sell everything and halt (manual resume). 8% down in 24 h: no new entries for 24 h. 50% of the last orders failed: 15-minute halt. A live agent that loses 25% of its allocation, or has 10 live trades with a loss, is retired. All percentages follow the balance, including deposits and withdrawals.
- **Settings** are in the Live tier box on the dashboard (Off or Shadow, public address, manual balance, stop and sell everything, resume, reset). Switching between wallet and manual needs a ledger reset.
- Reading a wallet balance counts against the RPC budget (`RPC_BUDGET_HOUR`).
- Honest note: on paper data the strategies had no reliable edge (profit factor about 0.47), so the gate may rarely or never open. That is the gate working.

## Record, replay and research (Node only)
Recording the live market lets the real engine code (entries, fills, fees, self-learning, evolution) run over the same hour as often as you like, in seconds. Paper only; nothing here sends a transaction.
- **Record:** `RECORD=rec/run.ndjson.gz RUN_MIN=60 FRESH=1 node arena.mjs` writes what the engine's token map held at every tick, plus the fee market and the engine's own random draws, as gzipped NDJSON (about 2 MB an hour). It adds a few shadow polls of recently dropped coins, about 15% more RPC calls. `record-next.sh` starts a second recording after the first finishes.
- **Replay:** `node replay.mjs mirror|determinism|fixed|evolve rec/run.ndjson.gz`. `mirror` reproduces the live run exactly, `fixed` runs a population without evolution, `evolve` runs the full engine.
- **Check fidelity:** `node fidelity.mjs rec/run.ndjson.gz` (mirror exactness, determinism, spread from landing randomness).
- **Research:** `node research.mjs --rec rec/run.ndjson.gz --stage all` (train on the first two thirds, test on the last third, with a trial ledger). `lab.mjs` is the worker pool it uses.
- **Tests:** `sh tests/run-all.sh` runs t1 to t5.

## Where the bots' data is kept (and how to back it up)

Three layers, so one failure never costs the whole run.

| Layer | What it holds | Survives |
|---|---|---|
| State (`arena-state.json`, or the browser's localStorage + an IndexedDB copy) | agents, open positions, the newest 3,000 trades, 300 dead agents, journals | restarts; in Node also a damaged file (3 rotating backups `.bak1`-`.bak3`, 30+ min apart); in the browser also a wiped localStorage |
| **History archive** (`arena-archive.ndjson`, or IndexedDB `archive`) | **every** closed trade, dead agent and event, one JSON object per line, never trimmed | restarts, Reset, trimming of the state file. Node rotates at 64 MB (5 files kept) |
| Backup file | a restorable copy of the state you keep outside the program | anything |

Node: `GET http://127.0.0.1:8787/export` downloads the state; `GET /archive.ndjson` downloads the history. Deleting `arena-state.json` is still how you start over (a backup does not bring it back).

Browser page: **Data & backup** in the top bar. *Back up now* downloads the state; *Download full history* downloads the archive; *Restore from a backup...* replaces the arena with a file; *Auto-save to a file...* (Chrome/Edge) keeps a file on disk current every minute. The page also asks the browser to mark its storage persistent. A browser can still lose site data (clearing cookies, low disk), so keep a file backup. *Reset arena* wipes the agents but keeps the history.

Row kinds in the archive: `trade` (BUY/SELL/FAIL with reason, pnl, ret, slip), `dead` (agent summary with genes and journal tail), `event`, `liveTrade`, `liveDead`.

## Diagnosis scripts (`research/diagnosis/`)

Read-only analyses on recorded market data (`record.mjs` output, not included in the repo): `recon.mjs` rebuilds token price paths; `base.mjs` random-entry baseline; `decomp.mjs` fees vs gross edge vs exits per squad; `stats2.mjs` stop-loss gap and how many trades it takes to see an edge; `gap.mjs` stop overshoot vs how often price is observed; `sizetest.mjs` account-size sensitivity; `cadence.mjs` recorded price update rate. Paths point at a local `work/backtest` checkout; edit the imports to your own.

## Research features (finding an edge)

The arena records what could separate good tokens from bad ones, without using it to trade:
- Holder concentration (`hTop1/hTop5/hTop10` as a share of supply, curve account excluded) and creator wallet activity (`cSigs`, `cOldS` wallet age in seconds, `cSigs1h` signatures in the last hour, `cErr`), probed for tokens at 40+ SOL market cap plus a 1-in-8 sample of the rest, `FEATURE_PROBES_HOUR` (default 240) tokens an hour, 2 RPC calls each. `fxOk` says which half answered (`h`, `c`). Holder lookups need your own RPC (free public endpoints block them); creator history works on free ones.
- Market-cap checkpoints at 30/60/120/300/600 s after launch (null when the token was not being watched at that moment).
- One `tok` row per token that leaves the market, in the history archive: features, checkpoints, all-time-high and last market cap, why it was dropped. BUY trades carry the features known at purchase (`fx`).
