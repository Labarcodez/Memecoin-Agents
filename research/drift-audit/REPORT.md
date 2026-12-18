# Drift audit: why the paper arena fills look better than reality (Final Stretch)

Replays: 2 recordings (market-60m, market-wallet-45m), 3 seeds, 6 archetypes (NEW=NP, FINAL=FS, MIGRATED=MG). Engine = current /home/claude/arena/arena.mjs (untouched; all work in this folder).

## Verdict
**Mixed. No bug, mostly a modelling choice, plus a small recorded-market effect that is not statistically distinguishable from zero.** For FS the engine is 2 to 4 points per round trip (RT) too optimistic; central estimate about 2.6 points. Current FS return is -1.8% per trade; honest variants give -3.7% (re-pricing), -4.4% (next-tick landing), -5.4% (zero-drift fill), -7.6% (worse-of bound). Your "about -5%" is inside that range. The current model's -1.8% (old backtest engine: -2.6%) is the engine's own number; I could not reproduce -0.4%. All FS 95% intervals are about +-9 points wide and include zero, so I cannot prove FS loses, only that no honest model shows a positive point estimate and costs alone are about -4% per RT. Source split of the 3.6-point FS gap (current vs zero-latency fill): about 2.6 points from the landing model (random extra waiting ticks, see below), about 1.0 point from one-tick moves in the recording (paired interval spans zero). For NP the extra waiting is slightly harmful (+1.3 points when removed); MG is too small (63 trades, 12 tokens) to say more.

## 1. Where the favourable drift comes from (FS, current engine, 3 seeds x 2 recordings)
Reproduced: buys -1.89% of volume (-5.01 SOL on 265 SOL), sells -2.55% (-6.22 SOL on 244 SOL). The old backtest engine gives -1.15% / -2.39%.
Ruled out (measured):
- Sign/measurement bugs: none. Buy drift = tokens*(landing - snapshot price), sell drift = tokens*(snapshot - landing adjPx); both positive = adverse.
- Snapshot vs landing price differ from the recorded path in 0 of 1,738 fills. Orders fill on tick k+1 or later, never the same tick: no look-ahead.
- Stale snapshots: the median gap between price updates is 1.0 tick (p90 1.1 / 2.3); FS decision-time and landing-time price age is 0 for all fills.
- adjPx vs spot mismatch: sells -6.22 SOL (adjPx) vs -6.12 SOL (spot). Negligible.
- Drift is a diagnostic only. Fills are priced at landing reserves; P&L is not computed from px0.
What explains the number (all FS):
- Convex buy metric: drift = amount*(p_land - p_snap) = size*(1 - p_snap/p_land), so a -77% one-tick price crash (progress 0.74 to 0.08, looks like a rug) scores -333% of its size: -1.68 SOL, a third of the buy total. Linear restatement size*(p_land/p_snap-1): buys -2.86 SOL (-1.08%), so 43% of the buy figure is metric asymmetry.
- Outliers: top-5 buys carry 69% of the buy drift, top-5 sells 42%. Excluding the 10 best and 10 worst events: -0.80% buys, -1.59% sells.
- Retry censoring (works against the stat): 15 sells fail on slippage and are re-fired with a fresh snapshot, so their adverse move is not counted. 14 such exits fell 24% from first decision to final landing but recorded only +0.5% drift. Adding back the first-to-final move is worth +3.1 SOL (half the sell figure). P&L itself is honest here.
- Extra waiting ticks: by ticks from decision to landing, reported drift SOL: buys n<=1 -2.34 (149 fills), n>=2 -2.67 (73); sells n<=1 -3.33 (137), n>=2 -2.90 (69). Half comes from the Bernoulli `lands()` waits (`LAND_MIN`..`LAND_MAX`, "a modelling assumption, not measured" in the code).
- Where: venue curve>curve only (9 AMM sells = 0.00%). Buys with progress 0.70-0.80 -4% to -6%, progress >= 0.80 about +0.2%; Bond runner -2.9% vs Through migration +0.3%. Sells: stop-loss -2.0%, take-profit -2.8%, trailing -3.75% (n=128/35/36).
- By recording: market-60m -2.5% buys / -3.3% sells; wallet-45m -1.2% / -1.5%.

## 2. Honest measurement on raw recorded paths (no engine fills)
Method: for each distinct engine decision, recorded price at the snapshot tick vs linearly interpolated price at tau = landing U[0.4,1.2]s + price age U[0,1.5]s (mean 1.55 s = 1.03 ticks). Intervals: 95%, bootstrap over tokens. Positive RT = favourable to the agent.

| squad | side (decisions) | move to honest landing (tau=L+a) | tau=L only | engine's realised fills |
|---|---|---|---|---|
| FS | buy (90) | -0.37% [-2.4, +1.1] | -0.25% | -0.97% |
| FS | sell (113) | +0.98% [-0.9, +3.3] | +0.67% | +1.92% |
| NP | buy (227) | -0.42% [-1.5, +0.8] | -0.23% | -1.43% |
| NP | sell (248) | -1.51% [-2.4, -0.7] | -0.82% | -1.17% |
| MG | buy (23) | -0.37% [-2.0, +0.9] | -0.28% | -1.00% |
| MG | sell (32) | -9.42% [-20.8, +0.2] | -5.45% | -0.52% |

RT effect (points, tau=L+a): FS +1.35 (engine realised +2.9), NP -1.1 (engine +0.3), MG -9.0 (engine +0.5). So the expected adverse selection is about zero for FS (even slightly favourable but not significant), clearly adverse for NP sells and, on 12 tokens, for MG sells.
- Event study at +1/+2/+3 ticks (FS): buys -0.38/-0.85/-1.07%, sells +1.29/+0.82/+0.43%, every interval spans zero. Placebo, every tick of FS-band tokens (progress .70-.99): -0.15/-0.30/-0.46%, i.e. tokens in that band drift down on average; that alone pays a waiting buyer.
- First-order re-pricing of the engine's own closed round trips (entries/exits fixed, first sell decision kept): FS -2.8% to -3.7% (-0.9 pts), NP +0.2 pts, MG +0.7 pts. Smaller than the re-run below because exits then do not change.
- Longer delay is the wrong direction for a conservative test: slower landing (J) makes FS better (-1.0%).

## 3. Re-runs (avg return per trade = pnl/size per closed trade; n counts 3 seeds x 2 recordings, ~1/3 distinct)
| model | FS n / avg / win | NP n / avg / win | MG n / avg / win |
|---|---|---|---|
| A current (default today) | 212 / -1.8% / 41% | 589 / -19.0% / 19% | 63 / -11.0% / 32% |
| C conservative = worse of snapshot and landing (proposed default) | 218 / -7.6% / 35% | 637 / -22.5% / 15% | 63 / -14.3% / 27% |
| D conservative + 0.5% slip/side | 218 / -8.4% / 33% | 641 / -23.2% / 14% | 63 / -15.1% / 27% |
| E conservative + 1.0% slip/side | 218 / -9.2% / 32% | 641 / -23.8% / 13% | 63 / -15.6% / 27% |
| H landing always on the next tick (LAND=1), current fills | 219 / -4.4% / 37% | 603 / -17.7% / 20% | 63 / -9.8% / 33% |
| B fill at snapshot quote (zero latency, reference only) | 218 / -5.4% / 36% | 631 / -19.8% / 16% | 63 / -12.2% / 27% |
| F current + flat 1% slip/side | 213 / -5.1% / 37% | 588 / -20.2% / 18% | 63 / -11.7% / 32% |
| J slower landing (LAND 0.2-0.5) | 205 / -1.0% / 43% | 527 / -18.3% / 19% | 63 / -10.2% / 30% |
FS 95% intervals (token-cluster bootstrap): A [-10.8, +8.0], B [-14.3, +3.3], C [-16.1, +2.1], H [-13.9, +4.8]. Paired total P&L differences on FS (SOL, tokens=46): A-B +9.0 [2.5, 16.4]; A-H +7.1 [0.3, 14.4]; H-B +1.9 [-6.2, 11.2]; A-C +13.1 [6.1, 20.5].
Per archetype (A to C): Bond runner -1.4% to -8.5%, Through migration -2.4% to -6.0%, Sniper -18.1% to -20.5%, Momentum -20.8% to -26.2%, Fresh momentum -16.4% to -16.0%, Dip buyer -6.1% to -12.7%.
Reading it: C is a lower bound (it removes every favourable move but keeps every adverse one, about 2 points more than zero drift). A is an upper bound. H (about the real 1-tick landing) is the central case. Use C as the promotion test: a strategy that is profitable under C survives every concern in this audit; failing C does not prove it has no edge.

## 4. Patch proposal (NOT applied)
`/home/claude/work/drift-audit/fill-model.patch` (`patch -p1` from the arena directory; verified on a fresh copy). Contents:
- `CFG.FILL_MODEL`: `'current' | 'conservative'` (env `FILL_MODEL`, default `'conservative'`) and `CFG.FILL_SLIP` (env, default 0).
- `fillCap(land, seen)`: tokens/proceeds = min(landing quote, decision-snapshot quote) * (1 - FILL_SLIP). Applied only when the order has a snapshot on the same venue (migrated orders have none and keep the landing quote). Slippage-fail rule still uses the landing quote. No extra random draws, so seeded replays stay deterministic (two identical conservative replays give identical digests).
- Drift/impact telemetry use the as-filled price, so the cost panel no longer shows a favourable credit that was not paid. Side effect: the learning rule at arena.mjs:874 (drift/buyNet >= 4% raises `speed`) now sees only adverse drift, so agents will raise `speed` more often.
- `tests/t20.js` (15 checks), README rows. The runner `/tmp/run-tests.sh` loops 1..19: add 20 (I used /home/claude/work/drift-audit/run-tests20.sh).
Tests on the patched copy: 500/500 ok with default (conservative) and with `FILL_MODEL=current`; original 485 still pass. `FILL_MODEL=current` reproduces today's engine (equity within 1e-9 and closed-trade counts equal for every agent in all 6 replays).
Before relying on it also: re-set `LAND_MIN/LAND_MAX` from measured landing times (FS moves 3.4 points between J and H).

## 5. Caveats
- Two recordings (about 52 and 40 min), 46 FS tokens, about 100 distinct decisions per side; seeds repeat the same decisions, so raw n overstates evidence. Intervals above account for tokens, not for market regime.
- Replays on the current engine need the exam ladder off (`MIN_TRADES_TO_JUDGE`, `TIER2_TRADES` huge, `UNTESTED_TARGET` 0); otherwise archetypes are shut down after 3 trades.
- Linear interpolation assumes no structure inside a 1.5 s tick; a dump inside a tick either precedes or follows our landing. The audit cannot tell recording noise from true microstructure.
- I could not check the live arena's -3,607 SOL / 81k trades: the local snapshots hold 109 trades. Everything above is replay only.
- First-order re-pricing ignores that different fills change later exits.

## Files (all under /home/claude/work/drift-audit)
fill-model.patch, arena-patched.mjs (tested engine), arena-test/ (patched copy + t20), mkpatch.mjs, mkinstr2.mjs, exp2.mjs/exp3.mjs (model table), an5/an7/an8/an9.mjs (raw event study, honest tau, re-pricing, decomposition), fills.json, exp2.json, exp3-trades.json, tests-*.log.
