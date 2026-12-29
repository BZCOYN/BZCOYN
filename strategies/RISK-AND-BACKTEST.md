# Risk and backtest — Eagle Way scalper

Authoritative code: `api/bzcoyn/eagleScalp.ts` and `api/bzcoyn/tickwireTrading.ts`.

## Position sizing and hard caps
- One order per signal candle (`ew-<base>-<candleTimeMs>` idempotency key), sent sequentially — never five parallel legs.
- Lot = risk-budget size (`1%` of equity SL risk) rounded down to broker step, hard-capped at `0.01` (`DEMO_BOT_LIMITS.maxLotSize`). Broker minimum lot is allowed only if its SL risk ≤ `1.5%` of equity.
- Max 1 position per symbol, max 2 open positions total, max 16 new trades/day.
- Mandatory SL and TP on every order. SL sits beyond the rectangle (never inside it); TP = 1.5R capped before the next opposing rectangle (≥1.2R room required).
- Spread cap, stale-quote block, market-open check, chase guard (>0.8 ATR move from signal close skips), and high-impact news blackout (30m before – 15m after; fail-safe block if calendar unavailable).
- Daily loss stop 3% latches OFF until next Johannesburg midnight (survives refresh and server restart). Daily profit target closes bot positions and stops.

## Position management
Bot-comment positions only (manual trades are never modified or closed): missing SL/TP repair, break-even at +0.75R, ATR trail above +1R that never loosens SL, stalled time exit and 40-minute hard max hold.

## Backtest
Desk backtest (`POST /api/desk/backtest`) uses `runEagleScalpBacktest` on **real closed broker candles** with spread costs and SL-first bar ordering, never marketing/simulated numbers. Unit tests in `tests/eagle-scalp.test.ts` verify respect/disrespect/retest geometry, wick-only rejection, bias filtering, next-zone room cap, risk sizing, trailing invariants, daily lock persistence and deterministic simulation.
