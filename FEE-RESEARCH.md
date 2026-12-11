# Solana / pump.fun trading-cost research (checked 2026-12-10/11 UTC)

| Parameter | Value used or found |
|---|---|
| Bonding-curve fee | 1.25% of the SOL leg (0.95% protocol, 0.30% creator). Same on buys and sells; does not vary with market cap |
| Block0 fee | +1.00%, only for trades that land in the coin's creation slot (not reachable for these agents) |
| PumpSwap canonical pool | Tiered by market cap in SOL (price × 1B): 1.25% under 420 SOL, down to 0.30% at 98,240 SOL and above (full table in `AMM_TIERS` in arena.mjs) |
| PumpSwap non-canonical pool | 0.30% |
| pump.fun web/app platform fee | +0.45% (0.40% with a referral), only for trades made through the pump.fun site |
| Base fee | 5,000 lamports per signature |
| Compute units used | Curve buy ~70k, curve sell ~55k, PumpSwap buy ~110k, PumpSwap sell ~92k |
| Compute-unit limit | 200,000. The priority fee is charged on the requested limit, failed transactions included |
| Jito tip | 1,000 lamports minimum. Tip floor API at bundles.jito.wtf, in SOL. Its CORS policy blocks browser pages. A bundle that fails or doesn't land pays nothing; a transaction also sent outside a bundle pays base + priority when it fails |
| Token-account (ATA) rent | 0.00076735 SOL (Token-2022, 170 bytes) since the 2026-12-09 rent change. Refunded when the account is closed. Further cuts possible from Dec 14 (393,956, then 207,408 lamports) |
| pump.fun volume-tracker account (`user_volume_accumulator`) | 0.000682375 SOL, once per wallet per program, closable |
| Trading-terminal fees | Axiom 1% (0.95% net at the entry tier, down to 0.75% at the top tier); Photon, GMGN and Trojan 1%; Bloom 1% (0.9% with a referral) |
| Slippage presets | GMGN 30–35% (50%+ for new coins); Trojan 10–15%; PumpPortal examples 10% |
| Helius free plan | 1M credits a month, 10 requests/s. `getMultipleAccounts` and `getPriorityFeeEstimate` cost 1 credit each. WebSocket data costs 2 credits per 0.1 MB |

## Priority-fee sources
- Helius `getPriorityFeeEstimate`: pass `accountKeys` that include a writable account. The pump program ID alone is read-only, so it says little about fees.
- `getRecentPrioritizationFees`: values only reflect accounts the transactions write to. The protocol fee recipient `2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp` gives a useful signal: in one sample, 91 of 150 slots were nonzero, with p50 7,380 and p75 65,000 µ-lamports per CU.
