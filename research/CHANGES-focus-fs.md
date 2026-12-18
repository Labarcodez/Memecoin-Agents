# Changes: squad focus, tougher exams, honest P&L display (17 Dec 2026)

Engine version string: `2026-12-17 focus-fs` (`ENGINE_VERSION` in `arena.mjs`; in the page state as `cfg.VERSION`; shown in the dashboard status line).
Paper only. No network call, key, wallet or signing code was added. The live tier is still shadow-only and its gate and breakers are untouched (t20 asserts the values and that `armed` is still refused).

Working copy: `/home/claude/work/arena-fs` (copied from `/home/claude/arena`). Untouched backup of the original files: `/home/claude/work/arena-fs-orig-backup`.

## Exact thresholds (defaults)

| Setting | Value | Was |
|---|---|---|
| Untested (tier 0) slots, `CFG.SLOTS` | Final Stretch 15, New Pairs 4, Migrated 4 | 15 each |
| Cap on living agents per squad, `CFG.SQUAD_CAP` | Final Stretch 60, New Pairs 12, Migrated 12 | 60 each |
| First exam (tier 0 to 1), `MIN_TRADES_TO_JUDGE` | >= 15 closed trades; realized > 0 AND equity > capital AND realized minus best trade > 0 | 3 trades; realized > 0 and equity > capital |
| Second exam (tier 1 to 2), `TIER2_TRADES` | >= 60 closed trades at tier 1; the same three conditions AND t-statistic >= 1.0 (`EXAM2_MIN_T`) | 12 trades; the three conditions without the t-test (it used the robust score, which also subtracts half the max drawdown) |
| Early kill, tiers 0 and 1 only | equity <= capital x (1 - 0.25) (`EARLY_KILL_DD`, every tick), or after >= 30 trades at the tier a t-statistic <= -1.5 (`EARLY_KILL_T`, `EARLY_KILL_MIN_TRADES`) | none |
| Kill line, all tiers | 40% of capital (`KILL_DRAWDOWN`) | unchanged |
| Live gate | >= 30 trades at tier 2, realized > 0, robustScore > 0, t >= 1.28 over the last <= 60 trades | unchanged |

t-statistic = mean / (sd / sqrt(n)) of per-trade returns, where return = trade P&L / SOL put in. The P&L is already net of DEX fee, network fee, priority fee, tip, rent and failed-sell cost, so "net of costs" holds. It uses the trades since the agent's last promotion.

All of these are `CFG` entries, set by environment variable (Node) or address-bar parameter (browser): `SLOTS_FINAL`, `SLOTS_NEW`, `SLOTS_MIGRATED`, `SQUAD_MAX_FINAL`, `SQUAD_MAX_NEW`, `SQUAD_MAX_MIGRATED`, `MIN_TRADES_TO_JUDGE`, `TIER2_TRADES`, `EXAM1_WITHOUT_BEST`, `EXAM2_WITHOUT_BEST`, `EXAM2_MIN_T`, `EARLY_KILL_DD`, `EARLY_KILL_T`, `EARLY_KILL_MIN_TRADES`. `UNTESTED_TARGET=n` is kept as a legacy switch: every squad gets `n` slots and the per-squad caps are lifted.

## What changed

**`arena.mjs`**
- `CFG.SLOTS` and `CFG.SQUAD_CAP` replace the single `UNTESTED_TARGET` / `SQUAD_MAX` in `topUpUntested()` and in the spawn messages (`slotsOf`, `capOf`). The refill rule is the old one ("replace the missing agent": a death before the first exam or a promotion leaves a seat) with a per-squad count. A squad that is above its slot count or its cap (an old save) is not refilled until it falls under; nothing is removed on load.
- New `examVerdict()` (both exams), `tierTStat()` and `earlyKillWhy()`. `ladder()` uses them; failing an exam still calls `kill()` with the old cause text format, updated to the new numbers (`failed the 15-trade exam: not ahead of its capital (...)`, `... ahead only because of its best trade (...)`, `failed the 60-trade exam: t-statistic 0.70 below 1 (...)`). Early kills read `early kill: t-statistic -3.59 over 30 trades at tier 1, at or below -1.5` and `early kill: lost 25% of capital before passing the second exam`. `riskCheck()` gained the -25% rule after the unchanged 40% rule.
- Each agent keeps running sums of its per-trade returns (`a.rs = {n, s, ss}`), restarted at every promotion, so the t-statistic is exact even when the saved book is trimmed. On load, an agent without them gets them rebuilt from its book when the book covers all its trades at the tier, otherwise `rs = null` and the t-statistic falls back to the book of the last 60 trades (the same function the live gate uses).
- Page state: per agent `earnedTier`, `bankedEarlier`, `tierTStat` (plus the existing `banked`, `tierClosed`, `pnl`, `lifePnl`); `cfg` gained `SLOTS`, `SQUAD_CAP`, the exam and early-kill settings and `VERSION`. `dead.bySquad` (already there) feeds the new table.
- Newcomers' journal note and the "finished testing" note describe the new rules.

**`dashboard.html`**
- Every agent row: "earned at this tier +x (n trades)" and, for tier 1 and above, "banked from earlier exams +y" (smaller text). Agent drawer: "Earned at this tier ... over n trades since promotion", "Banked from earlier exams", t-statistic.
- Tier panels (Tier 2, Tier 1, Tier 0 headlines) and the Money-by-tier cells: the headline is earned at this tier, with trades since promotion; banked from earlier exams, worth now, career total follow in smaller rows.
- Overview: the note "Profit banked at promotion comes from a small exam sample and is mostly luck; judge agents by earned at this tier over 100+ trades." and a table "Retired agents per squad, all agents ever" (agents, closed trades, win rate, P&L, P&L per trade, per squad and in total, from `dead.bySquad`). Note: this table covers retired agents only, as requested, although its label says "all agents ever".
- Ladder text, fate texts, tier notes and the untested note state the new thresholds and the per-squad slots and caps. The "n/15 trades" tag now shows only on tier-0 agents.

**`README.md`**: new sections "Focus on Final Stretch" and "Exam thresholds", the ladder paragraph and settings table updated, version line, test commands.

**Tests**: new `tests/t20.js` (75 checks: defaults and untouched live gate, slot config incl. cap and legacy mode, both exams at 14/15 and 59/60 trades, best-trade and t-statistic failures, early kill in both forms and tier 2 exempt, old-save loading incl. agents mid-exam under the old thresholds, running-sum rebuild, display fields and `dead.bySquad` in the page state). `tests/run-tests.sh` is a copy of `/tmp/run-tests.sh` whose loop also runs t20 (the /tmp script stops at t19). `tests/pw-page.mjs` and `tests/make-pw-state.js` are the browser test (below). `t8`, `t9`, `t11` and `t13` now pin the pre-17-Dec ladder (3 / 12 trades, no t-test, no early kill) with one added line, because they test mechanics with hand-made agents; t20 tests the new defaults.

**Built files**: `dist/arena-live.html` (built with `OUT=... node build-browser.mjs`, no RPC key anywhere in the command or the output) and `dist/jarvis-arena.mjs` (`node build-single.mjs`).

## Results (all run in this workspace)

- `sh tests/run-tests.sh ./arena.mjs ./tests`: exit 0; 560 `ok` lines, no `FAIL` except the two known benign rows (t3 "FAIL row on the tape", t17 "FAIL rows are not orders"), which are `ok` lines. t20: 75 of 75. Run against the original engine, t20 fails its default-value checks (as it should).
- Soak: `SOAK_OUT=/tmp/x.json node soak.mjs 24`: exit 0, "soak: all invariants held", `violations: {}` (24 simulated hours, 20,179 ticks, 14,129 injected faults, peak heap 25 MB, tick p50 32 ms, max 184 ms). The same soak on the original engine also held all invariants. The soak's synthetic market is far more generous than the real one (paper P&L in the hundreds of thousands of SOL), so it shows that the accounting, saving and loading invariants hold, not that the strategies are profitable. It does exercise the new paths (promotions, "ahead only because of its best trade" failures, early kills at -25%).
- Browser test, `node tests/pw-page.mjs dist/arena-live.html <state>` (Playwright, Chrome; all external requests blocked by the test, so no network was used): 29 of 29 checks, no page errors, no console errors apart from the expected refused RPC calls. It loads a saved arena built by `tests/make-pw-state.js` (27 agents, tier 0 / 1 / 2, banked profit, 3 retired agents) and checks: all five tabs open; the Overview note text; the retired-agents table (rows per squad plus total, labelled "all agents ever"); "earned at this tier", "trades since promotion" and "banked from earlier exams" in the Money-by-tier cells, the three tier panels, the agent rows and the agent drawer; the per-squad slots in the untested note; the version in the status line; the storage panel (Back up now downloads a restorable file whose agents carry the running sums, the status line reads "Saved ...", Download full history gives valid rows); a fresh page with no saved state starts with 23 agents (15 + 4 + 4) and no page errors. I also looked at screenshots of the Overview and Agents tabs.

## Things to know, and what I could not verify

- **These changes cannot by themselves create a profit.** They stop spending untested seats on the two squads that lost the most per trade, make promotion much harder, and cut losers earlier. The measured per-trade edge of the Final Stretch veterans was about -0.4%; if a squad has no edge, no exam finds one. With a per-trade SD of about 36%, a t-statistic >= 1.0 over 60 trades is passed by roughly one in six agents with zero edge (one-sided normal approximation), so some zero-edge agents will still reach tier 2; the live-tier gate (t >= 1.28 over >= 30 tier-2 trades) is the next filter. I did not measure the pass rate on real data.
- Not verified on real market data: I have no new live run. Whether Final Stretch agents survive the 60-trade exam, and how many ever reach tier 2, is untested outside the synthetic soak.
- Choices I made where the request left room: (1) the per-squad cap (12 for NP and MG, 60 for FS) is my reading of "cap total capital allocated"; (2) "without the best trade" is the pure test realized P&L at the tier minus the single best trade > 0, which replaces the old tier-1 check (robust score, with the half-drawdown penalty); the t-test is far stricter than the dropped drawdown term, but the drawdown term is no longer in the exams (it is still in the score, the champion rule, breeding and the live gate); an agent whose best trade cannot be found (empty book) fails the exam; (3) the early kill applies to tiers 0 and 1; tier 2 keeps the 40% line, the rank cut and the live gate; (4) `MIN_TRADES_TO_JUDGE` is shared with two other rules, so the champion top-up now needs 15 trades at the tier (was 3) and the rank cut of a tier-1/2 agent that is behind its capital needs 15 trades at the tier; (5) saves have no format version change (`v: 1`); the new `rs` field is optional on load.
- `node tests/replay-smoke.mjs` fails with "replay: cannot patch the engine (sell slippage check not found)". It fails identically on the original engine, so it is not caused by these changes; I did not fix `replay.mjs`.
- The agents already alive in a user's saved state keep their current tier and banked profit; the banked profit of existing veterans is not touched.
