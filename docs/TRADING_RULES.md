# Trading Rules

## Deterministic signal (placeholder, not proven)
Default symbols are `XAUUSD` and `BTCUSD`; enter exact broker suffix names (e.g. `XAUUSDm`) in Admin. Signal code (`indicators.ts`) uses M5 EMA50/EMA200 trend and M1 EMA20 pullback. SL distance = `slAtrMult × ATR` (default 1.5), TP distance = `tpStopMult × stop distance` (default 1.5), robot-managed time exit default 15 minutes.

Entries require closed candles, fresh non-stale broker quote, fresh-quote slippage check, one processing per signal candle, mandatory SL and an idempotency key. Code — never AI — authorizes size, direction and order submission.

## Exits
Broker SL/TP is attached to opening orders. Robot-managed positions can close on SL/TP, configured time exit, Close position, Close all, emergency-stop policy, or (when `lockClosePositions=true`) on daily lock. Otherwise target locks block new entries while existing positions follow normal exit rules.

## Prohibited
No martingale, averaging down, grid recovery, loss chasing, automatic lot escalation to chase targets, or literal full-margin trading.
