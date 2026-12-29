# Why it was not trading

The vote was real. The entry was not. A trade needed a weight of 8 and a sweep of a 14-bar extreme on the last candle. That combination almost never prints, so the log kept updating and no order was sent.

## What sends an order now

- One side leads by more than 1 and has a weight of 4 or more.
- The higher-timeframe trend agrees or is unknown.
- Then any of these: a sweep in the last three candles, an Eagle Way zone, or the last candle closing in the voted direction.

## Risk rules that still apply

These did not change. They are what stops a bad fill, not what stops every fill.

- Lot is 0.02. Five orders at the same price, same stop, same target.
- Stop sits beyond the sweep wick or the recent swing, at least 1.5 on gold and 40 on bitcoin, and at least 4 times the spread.
- Max 5 open orders.
- Daily target closes everything and stops the robot.
- A stale quote or a closed market sends nothing.

## Backtest note

A full backtest needs the broker candle history. The live log is the check: if it says Buying or Selling, the order is being sent. If it says side ready and then nothing, the plan was rejected and the reason is in that line.
