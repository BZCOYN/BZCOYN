# BZCOYN Command Center

Strategy-agnostic trading desk. No EMA, RSI, Eagle Way, or stop-flip rules are hardcoded.

## What is in place

- Data metadata and bar schema for 1-minute history (2010–2026 shape).
- Fee-aware backtester (commission, maker/taker, regulatory, spread, slippage).
- Train/test split lock: build 2010–2020, hidden 2020–2026 until unlocked.
- Coin-flip baseline on the same fee model. Live promotion is blocked unless out-of-sample net beats it.
- Kill switch: arm, kill, rearm. Kill blocks new entries until a manual rearm.
- Discord webhook helper for #trades embeds.
- Paper mode is the default. Live execution stays gated.

## What is not in place yet

- No 16-year Databento file is loaded. Drop CSV/Parquet bars into the data pipeline to backtest.
- No strategy is marked profitable. A strategy is only promotable after it beats the coin-flip baseline on the locked out-of-sample window.
- Live Tickwire orders are paused for new strategy entries until a module passes that gate.

## How to plug a strategy

Implement `StrategyModule.onBar` and return side, stop, take-profit, and a reason. The engine handles fees, the split, and the baseline.
