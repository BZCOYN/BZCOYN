# Trading Rules — Eagle Way Scalper (authoritative)

The home desk (`/`) runs the **Tickwire Eagle Way scalper** (`api/bzcoyn/tickwireBot.ts` + pure strategy module `api/bzcoyn/eagleScalp.ts`). Entries are 100% deterministic code on **closed broker candles**. Live trading is disabled: orders can only go to a verified `ACCOUNT_TRADE_MODE_DEMO` account matching `TICKWIRE_EXPECTED_LOGIN` and `TICKWIRE_EXPECTED_SERVER`.

## Strategy sources reviewed
- `Eagle way by Bacardi Fx` PDF (zones, 2–3+ touches, respect vs disrespect, close above/below, timeframes, Gold/Bitcoin/USDJPY specialization, news awareness).
- Three Bacardi Fx Eagle Way walkthrough videos (D1 → H4 → H1 → M15/M5 rectangle workflow, recent zones over ancient chart history, second-candle confirmation, hopping out at the next respected rectangle, break → retest continuation).
- Four PB Gold Scalper / EA reference videos were reviewed for risk behaviour only — their multi-position basket averaging without hard news protection is **explicitly not copied**. See `docs/VIDEO_STRATEGY_REVIEW.md`.

## Pair universe
- Robot auto-trading: **XAUUSD, BTCUSD, USDJPY** (`EAGLE_ROBOT_BASES`). Broker suffixes resolve automatically (`XAUUSD.m`, `XAUUSDm`, `USDJPY.m`, …). Adding USDJPY works even if `TICKWIRE_SYMBOLS` only lists older pairs (`resolveAllowed` always permits the three Eagle bases when listed by the broker).
- US100/US30/US500 are **never auto-traded** by the robot. Any legacy robot positions in them remain closeable from the desk, but `protectAndManage` only manages positions whose comment is `BZCOYN 1.0` or legacy `bzcoyn-bot`.

## Top-down rectangles (`eagleScalp.ts`)
1. **Timeframes (closed bars only):** D1, H4, H1 rectangles + H1/H4 structure/EMA bias; M15 bridge rectangles (videos: after H1 analyze M15, then M5); M5 execution zones; M1 close confirmation. PDF M30 option is not required for a signal; M15/M5/M1 scalping path follows both walkthrough videos.
2. **Horizontal rectangles:** confirmed swing pivots (wing = 2 bars). Touches closer than `minSeparationBars` merge into **one plateau touch** so a flat cluster never counts as multiple touches. Minimum **2 separated touches**; band width ≤ 1.1–1.2 ATR of that timeframe. Separate high-pivot and low-pivot clusters; non-max suppression deduplicates overlapping bands.
3. **Confluence zone map:** strongest recent zones across D1/H4/H1/M15/M5 merge where overlapping (union width capped at 1.6× tighter band) with higher weight on D1/H4/H1. Ancient stale zones lose weight via recency penalty.
4. **Bias:** H1 structure (×2) + H4 structure (×2) + D1 structure + H1 EMA20/50 alignment (+3/−3). Score ≥5 bullish (`buy`), ≤−5 bearish (`sell`), otherwise `range` — `range` is **not** an unconditional permission to trade.

## Entry triggers (latest closed M1 bar must be the confirming candle)
- **Respect BUY:** previous bar closed above the rectangle, reaction bar dipped into the band and closed back **above the rectangle top** (not deep below it), and the latest closed M1 bar closes **above the reaction candle's high** with a bullish body. Allowed when bias is `buy` or `range`.
- **Respect SELL:** mirror — previous close below rectangle, reaction wick/body into zone closes back **below the rectangle bottom**, latest closed M1 closes **below the reaction candle's low** with a bearish body. Allowed when bias is `sell` or `range`.
- **Disrespect / Breakout:** previous close was at/inside the zone, break bar closes **decisively beyond the rectangle** (break buffer ≥ `max(0.1 ATR, 0.5 spread)`, close in outer 55% of bar body/range), and the next M1 close **holds beyond the zone and past the break close** (`disrespect`) or confirms after a **held retest** of the broken rectangle (`retest`). In `range` bias, breakouts require H1/H4/D1 rectangle confluence so mid-range chop is filtered.
- **Freshness & spike guard:** signal ignored if M1 bar range > 4× ATR (news spike), if signal candle is >2.5 min old, or if price has already run >2.2 ATR(M5) from the rectangle edge. Once per M1 candle; one-position-per-symbol cap; 5-minute re-entry cooldown after a fill.

## Stop loss and take profit (`planEagleLevels`)
- **SL beyond the rectangle** (and beyond the reaction wick extreme), padded by `max(0.12 ATR, spread)`. If broker minimum stop distance (`stopsLevel × 1.25`, 12 points, 3.5× spread, 0.55 ATR) requires a wider stop, SL widens **outward** only.
- **Never drag SL inside the zone:** if required stop distance > **2.8× ATR(M5)**, the setup is skipped — SL is never pulled inside the rectangle to force a trade.
- **TP = 1.5R, capped before the next opposing rectangle:** target sits ahead of the nearest disjoint opposing zone's edge (minus buffer). If that rectangle is too close (or overlaps entry) to leave **≥ 1.2R** reward-to-risk, **no trade** ("hop out at the next zone" rule). TP is never randomly dragged closer by a money-ladder trail.

## Lot sizing & order limits (code-enforced)
- **Hard lot ceiling 0.01 lot** (`DEMO_BOT_LIMITS.maxLotSize`), never 0.05 and never 5 simultaneous legs. `sizeScalpPosition` computes risk-budget size (`1%` equity budget) rounded down to broker volume step, capped at 0.01. Broker minimum lot (0.01) is allowed only when its SL risk ≤ **1.5%** of equity; otherwise skipped with a clear reason.
- **Max 1 position per symbol, max 2 open positions total**, **max 16 new trades/day**. Robot orders are sent **sequentially**, never `Promise.all` order bursts. Position list is re-checked before scanning a symbol so manual trades on the same symbol also prevent stacking.
- Every order passes `evaluateRiskGate` in `placeTickwireOrder` with mandatory SL **and** TP, spread cap, margin/free-margin buffers (25% max margin use / 50% free margin min), aggregate SL risk ≤ 3% equity, fresh quote, market open, and an `Idempotency-Key` (`ew-<base>-<candleTimeMs>`). Outcome `unknown` is **never retried**; `RISK_BLOCKED` waits for a fresh signal candle.
- **No LLM in the order path:** `bot.useAi` is always false; `startBot` ignores `useAi=true`. AI neither approves nor vetoes entries and cannot size lots or move stops.

## Scalp management (bot positions only, runs even after Stop)
Stopping the robot halts **new entries only**. Already-open **bot** positions keep SL/TP protection and trailing management; **manual positions are never modified or closed** by `protectAndManage` or daily locks.
- **Missing SL/TP repair:** bot positions missing SL or TP get them restored from ATR on a 60s throttle. SL can never be removed.
- **R-multiple exits:** original R reconstructed from initial TP distance (`|TP − open| / 1.5`).
  - Break-even + cost buffer lock from `+0.75R`.
  - Above `+1R`: tighter of `1.2 × ATR(M1)` trail and 50%-of-open-profit lock.
  - SL only ever moves in the profit direction (never loosened), and stays ≥ broker minimum stop distance from executable close price.
  - **Time exit:** closed after `min(settings.timeExitMinutes, 30)` minutes if trade is stalled below `0.35R`.
  - **Hard max hold 40 minutes:** no scalp drifts into a multi-hour swing.
- `planTrade` chase guard skips if live entry price has moved >0.8 ATR away from the signal close.

## News guard, daily loss lock and target lock
- **High-impact economic calendar** (`scalpRisk.ts`): public ForexFactory weekly JSON (`ECONOMIC_CALENDAR_URL` override, default `https://nfs.faireconomy.media/ff_calendar_thisweek.json`), cached 30 min in memory + `bzcoyn_kv` (`tw_news_events`). Reused only if fetched within 24h when live fetch fails. `skipNews` is **always true** for robot orders; if no calendar can be obtained the risk gate fails safe and logs the reason. Window: high-impact matching currency (USD for XAU/BTC/USDJPY via `currenciesForSymbol`, plus JPY for USDJPY) **30 min before to 15 min after**.
- **Daily loss lock:** 3% drop from day-start equity (`balance − today's realized deal net`) latches `lossLocked` in memory + `bzcoyn_kv` (`tw_day_lock`) for the **Johannesburg trading day**. Closing bot positions follows and `stopBot` runs. Equity bouncing back does **not** unlock mid-day; refresh/restart does not clear it. Resets only on a new Johannesburg date (`Africa/Johannesburg` midnight).
- **Daily profit target:** when today's net reaches custom target, bot-owned positions close and robot stops; lock persists until next day (owner can raise target to restart explicitly). `Reset` on desk resets display statistics only — **never** a loss safety lock.

## Historical backtest on the desk
`POST /api/desk/backtest {symbol}` runs `runEagleScalpBacktest` on real closed Tickwire candles (up to 1000 M1 + M5/M15/H1/H4/D1 history), no lookahead (HTF zones only from candles closed at that timestamp), SL-first on ambiguous bars, spread deducted, single-position-per-symbol, 40m max hold. Disabled in broker-less preview mode rather than returning synthetic marketing numbers.

Legacy fxapis admin `indicators.ts` `detectSetup`/`runStrategyBacktest` remain only for the old `/admin` fxapis code path; they do not trade from the home desk and are not the Eagle Way rules.
