# Sniper entry

The vote picks the direction. The sniper is the only thing that opens the trade.

## Direction

One side needs more votes than the other, at least 8, and it must agree with the higher-timeframe trend.

## Trigger

All of these on the last closed M1 candle:

- Price swept the opposite high or low, or pulled back to the 21 EMA.
- The candle rejects that level: a pin or an engulfing candle in the agreed direction.
- The close is not extended. It is still within 0.8 ATR of the wick, so it is not chasing.

Stop sits just beyond the rejection wick.

## Monitor

- Scanning: no side has the lead.
- Searching: a side is leaning.
- Sniper detector: the side is decided, waiting for the candle.
- Buying or Selling: the sniper fired and the basket is being sent.
