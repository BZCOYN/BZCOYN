# BZCOYN stop-flip tick backtest results

Generated: 2026-12-30T21:20:37.409Z

> Historical tick simulation only — **not** live results and **not** a promise of profit. Every variant tested below lost money after costs on this dataset. Read the numbers plainly.

## Data and cost model
- Source: Dukascopy Bank SA public tick feed (decoded by Touhid-HZ/xauusd-tick-data-2026, weekly CSV.gz, MIT packaging). Real bid and ask quotes, millisecond UTC timestamps.
- Train (used to tune parameters): w49 + w50 — 2026-12-03T00:00 UTC to 2026-12-16T23:59 UTC (5,484,730 unique bid/ask ticks; mean raw spread $0.48 and $0.49 per oz).
- Out-of-sample validation (never used for tuning): w51 — 2026-12-17T00:00 UTC to 2026-12-23T23:59 UTC (2,001,473 unique ticks).
- Costs and latency: real bid/ask spread (or ECN-scaled spread = raw spread × 0.3 with $0.06 floor), $7/lot round-turn commission ($0.70 per 0.10 lot round trip), adverse slippage mean ~$0.03/oz per fill, and **550 ms mean bot order delay** (measured Tickwire sandbox REST calls took 504–609 ms) with ±100 ms jitter on every placement, modify, cancel and bot close. SL and pending stops already on the broker server execute **instantly** on tick touch. A client token bucket enforces Tickwire's trade-rate budget. No take-profit: the trailing stop IS the exit/flip level. SL is always attached from pending placement.
- Tuned live multipliers in `LIVE_FLIP_TUNE`: `{"minKerMult": 1.5, "trailStepMult": 3}` — i.e. minimum Kaufman efficiency ratio ~0.39 (HFT) / ~0.45 (Scalping), minimum SL trail improvement step $0.15 on gold, with base pair gap ~$0.65–1.20, initial flip stop ~$0.30–0.45, trailing distance ~$0.26–0.38 and max arming spread $0.30–$0.35 per oz.
- Two account setups:
  1. **$250,000 reference balance, 0.10 lot, ORDERS=1** for filter A/B tables — chosen so losing unfiltered runs never hit margin stop-out and the FULL period is compared. (Net $, commission $ and average win/loss scale linearly with lot: divide by 10 for 0.01 lot.)
  2. **$1,000 account with real broker margin stop-out** (1:500 leverage, stop-out when equity < 50% of used margin) — shows what actually happens to a small account.

## 1. Filter A/B test — OUT-OF-SAMPLE week w51 (ECN-like spread, 0.10 lot, reference balance)
| Variant | Trades | Wins | Losses | Win rate | Avg win | Avg loss | Net ($) | Max DD ($ / %) | Commission ($) | Profit factor |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| No filter (always armed, any spread) | 18820 | 4426 | 14394 | 23.52% | $6.76 | $5.14 | $-44070.53 | $44071.71 / 17.63% | $13174.00 | 0.404 |
| Momentum/chop filter only (no spread filter) | 5114 | 1189 | 3925 | 23.25% | $6.98 | $5.14 | $-11878.03 | $11879.88 / 4.75% | $3579.80 | 0.411 |
| Full live filter (momentum + chop + spread) | 5114 | 1189 | 3925 | 23.25% | $6.98 | $5.14 | $-11878.03 | $11879.88 / 4.75% | $3579.80 | 0.411 |
| Full live filter in Scalping mode | 3956 | 920 | 3036 | 23.26% | $6.69 | $5.14 | $-9453.99 | $9455.85 / 3.78% | $2769.20 | 0.394 |
| Untuned 1x defaults (reference) | 7587 | 1741 | 5846 | 22.95% | $6.83 | $5.07 | $-17752.82 | $17763.97 / 7.11% | $5310.90 | 0.401 |

## 2. Filter A/B test — TRAIN weeks (ECN-like spread, 0.10 lot, reference balance)
| Variant | Trades | Wins | Losses | Win rate | Avg win | Avg loss | Net ($) | Max DD ($ / %) | Commission ($) | Profit factor |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| No filter (always armed, any spread) | 62899 | 15422 | 47477 | 24.52% | $7.74 | $5.41 | $-137399.47 | $137410.18 / 54.96% | $44029.30 | 0.465 |
| Momentum/chop filter only (no spread filter) | 14418 | 3515 | 10903 | 24.38% | $7.16 | $5.31 | $-32705.78 | $32734.77 / 13.09% | $10092.60 | 0.435 |
| Full live filter (momentum + chop + spread) | 14420 | 3517 | 10903 | 24.39% | $7.23 | $5.31 | $-32477.88 | $32506.64 / 13% | $10094.00 | 0.439 |
| Full live filter in Scalping mode | 10396 | 2484 | 7912 | 23.89% | $7.24 | $5.26 | $-23635.94 | $23653.89 / 9.46% | $7277.20 | 0.432 |
| Untuned 1x defaults (reference) | 21420 | 5220 | 16200 | 24.37% | $7.17 | $5.27 | $-47912.04 | $47929.99 / 19.17% | $14994.00 | 0.439 |

## 3. Filter A/B test — OUT-OF-SAMPLE week w51 (raw Dukascopy spread ~$0.48, 0.10 lot, reference balance)
| Variant | Trades | Wins | Losses | Win rate | Avg win | Avg loss | Net ($) | Max DD ($ / %) | Commission ($) | Profit factor |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| No filter (always armed, any spread) | 12626 | 1991 | 10635 | 15.77% | $7.40 | $8.12 | $-71666.42 | $71669.31 / 28.67% | $8838.20 | 0.171 |
| Momentum/chop filter only (no spread filter) | 1081 | 164 | 917 | 15.17% | $8.82 | $7.58 | $-5505.47 | $5515.82 / 2.21% | $756.70 | 0.208 |
| Full live filter (momentum + chop + spread) | 203 | 32 | 171 | 15.76% | $9.46 | $7.24 | $-935.80 | $946.47 / 0.38% | $142.10 | 0.244 |
| Full live filter in Scalping mode | 104 | 14 | 90 | 13.46% | $5.69 | $7.10 | $-559.32 | $573.41 / 0.23% | $72.80 | 0.125 |
| Untuned 1x defaults (reference) | 352 | 49 | 303 | 13.92% | $9.43 | $6.91 | $-1631.89 | $1642.56 / 0.66% | $246.40 | 0.221 |

## 4. Filter A/B test — TRAIN weeks (raw Dukascopy spread, 0.10 lot, reference balance)
| Variant | Trades | Wins | Losses | Win rate | Avg win | Avg loss | Net ($) | Max DD ($ / %) | Commission ($) | Profit factor |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| No filter (always armed, any spread) | 43605 | 7424 | 36181 | 17.03% | $8.73 | $8.70 | $-249967.54 | $249967.20 / 99.98% | $30523.50 | 0.206 |
| Momentum/chop filter only (no spread filter) | 4466 | 690 | 3776 | 15.45% | $7.48 | $7.86 | $-24517.46 | $24522.92 / 9.81% | $3126.20 | 0.174 |
| Full live filter (momentum + chop + spread) | 1136 | 183 | 953 | 16.11% | $7.77 | $7.76 | $-5975.78 | $5985.65 / 2.39% | $795.20 | 0.192 |
| Full live filter in Scalping mode | 797 | 132 | 665 | 16.56% | $7.69 | $7.56 | $-4010.96 | $4032.58 / 1.61% | $557.90 | 0.202 |
| Untuned 1x defaults (reference) | 1840 | 279 | 1561 | 15.16% | $8.06 | $7.62 | $-9642.98 | $9643.91 / 3.86% | $1288.00 | 0.189 |

## 5. Small $1,000 real account with margin stop-out (ECN-like spread)
### Validation week (out-of-sample, Dec 17–23)
| Scenario ($1,000 start, margin stop-out on) | Closed trades | Win rate | End balance ($) | Net ($) | Max DD (%) | Days loss-locked | Margin stop-outs | Halted at (UTC) |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 0.10 lot · no daily lock | 376 | 23.67% | $34.64 | $-965.36 | 96.18% | 0 | 1 | 2026-12-17T05:33 |
| 0.10 lot · 3% daily loss lock | 47 | 17.02% | $796.43 | $-203.57 | 20.5% | 6 | 0 | not halted |
| 0.01 lot · no daily lock | 4256 | 23.14% | $3.49 | $-996.51 | 99.63% | 0 | 1 | 2026-12-23T02:28 |
| 0.01 lot · 3% daily loss lock | 521 | 19.39% | $842.24 | $-157.76 | 15.79% | 5 | 0 | not halted |
| ORDERS=3 · 0.10 lot · 3% daily loss lock | 52 | 17.31% | $774.92 | $-225.08 | 22.98% | 6 | 0 | not halted |
| NO FILTER · 0.01 lot · no daily lock | 4037 | 23.11% | $7.18 | $-992.82 | 99.25% | 0 | 1 | 2026-12-17T17:52 |

### Train weeks (Dec 3–16)
| Scenario ($1,000 start, margin stop-out on) | Closed trades | Win rate | End balance ($) | Net ($) | Max DD (%) | Days loss-locked | Margin stop-outs | Halted at (UTC) |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 0.10 lot · no daily lock | 413 | 24.21% | $60.19 | $-939.81 | 93.87% | 0 | 1 | 2026-12-03T08:03 |
| 0.10 lot · 3% daily loss lock | 139 | 30.22% | $671.48 | $-328.52 | 36.94% | 11 | 0 | not halted |
| 0.01 lot · no daily lock | 4758 | 25.05% | $6.02 | $-993.98 | 99.42% | 0 | 1 | 2026-12-08T05:31 |
| 0.01 lot · 3% daily loss lock | 1026 | 23.39% | $720.88 | $-279.12 | 28.15% | 10 | 0 | not halted |
| ORDERS=3 · 0.10 lot · 3% daily loss lock | 237 | 24.47% | $599.87 | $-400.13 | 52.49% | 11 | 0 | not halted |
| NO FILTER · 0.01 lot · no daily lock | 5317 | 25.75% | $6.55 | $-993.45 | 99.31% | 0 | 1 | 2026-12-03T14:33 |

## 6. Exploratory parameter candidates on TRAIN (ECN-like spread, 0.10 lot, reference balance)
Note: rows that pass an explicit `tuning` object use that object's multipliers and 1× for unspecified multipliers (except the two rows labelled `LIVE_FLIP_TUNE` which pass no override). This table records the training runs already executed; `LIVE_FLIP_TUNE` is fixed in code as `{"minKerMult": 1.5, "trailStepMult": 3}`.
| Variant | Trades | Wins | Losses | Win rate | Avg win | Avg loss | Net ($) | Max DD ($ / %) | Commission ($) | Profit factor |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Live tuned defaults (LIVE_FLIP_TUNE) — HFT | 14420 | 3517 | 10903 | 24.39% | $7.23 | $5.31 | $-32477.88 | $32506.64 / 13% | $10094.00 | 0.439 |
| Live tuned defaults (LIVE_FLIP_TUNE) — Scalping | 10396 | 2484 | 7912 | 23.89% | $7.24 | $5.26 | $-23635.94 | $23653.89 / 9.46% | $7277.20 | 0.432 |
| trailStep 3x (fewer SL edits) | 21754 | 5312 | 16442 | 24.42% | $7.22 | $5.30 | $-48840.26 | $48858.22 / 19.54% | $15227.80 | 0.440 |
| trailStep 5x (fewer SL edits) | 22568 | 5390 | 17178 | 23.88% | $7.50 | $5.30 | $-50621.46 | $50640.79 / 20.25% | $15797.60 | 0.444 |
| wider trail 1.4x + trailStep 3x | 20997 | 5162 | 15835 | 24.58% | $8.84 | $5.83 | $-46690.65 | $46749.29 / 18.7% | $14697.90 | 0.494 |
| wider pair gap 1.5x | 17400 | 4246 | 13154 | 24.4% | $7.17 | $5.30 | $-39280.95 | $39295.99 / 15.72% | $12180.00 | 0.437 |
| stricter momentum KER 1.4x | 15368 | 3663 | 11705 | 23.84% | $7.10 | $5.31 | $-36130.92 | $36148.88 / 14.46% | $10757.60 | 0.418 |
| stricter KER 1.4 + trailStep 3x | 15701 | 3779 | 11922 | 24.07% | $7.17 | $5.30 | $-36086.41 | $36104.36 / 14.44% | $10990.70 | 0.429 |
| combo: trail 1.4, init 0.9, KER 1.3, step 3x | 16287 | 3803 | 12484 | 23.35% | $8.92 | $5.67 | $-36899.34 | $36917.30 / 14.77% | $11400.90 | 0.479 |
| combo: pair 1.3, trail 1.4, KER 1.3, step 3x, rearm 3x | 15450 | 3762 | 11688 | 24.35% | $8.71 | $5.84 | $-35523.77 | $35544.26 / 14.22% | $10815.00 | 0.480 |

## What the results say
- **Filters reduce churn and slow the bleeding, but do not create a positive edge here.** Out-of-sample at ECN-like spread, no filter produced 18,820 trades; the live momentum + spread filter cut that to 5,114 (Scalping 3,956) and reduced net loss from $-44,070.53 to $-11,878.03 (Scalping $-9,453.99). Win rate did **not** improve meaningfully (23.25% vs 23.52% with no filter) — losses per trade and trade count drive the result. Average win stayed around $6.98 while average loss was around $5.14, so **win rate was not improved by these filters on this sample**.
- **3% daily loss lock prevented account wipe-out on $1,000** (0 margin stop-outs vs stop-out in every unlocked run), at the cost of locking trading on most days (5–11 days locked). It caps daily damage; it does not make the strategy profitable.
- **More orders multiplied exposure and losses** (ORDERS=3 had worse drawdown than ORDERS=1).

## What was NOT tested here
- Historical high-impact news timestamps (free weekly calendar feed only covers the current week). News avoidance is unit-tested and live-verified against the calendar feed, not backtested over Dec 3–23. The spike-bar (range > 3.2 ATR) and spread guards ARE included in the backtest.
- Live RoboForex ECN demo execution (owner credentials not supplied). Pending place/modify/cancel, SL modify, hedge cleanup, preflight rejections and Stop-cancels-pending were verified on Tickwire's sandbox instead.
- Grok background AI filter (requires paid/owner AI key and real-time inference; deterministic strategy backtested with Grok off/fail-open, which is also its offline behaviour).

## Reproduce
```bash
npm run backtest:flip -- --download /tmp/xau_ticks --dir /tmp/xau_ticks
```
