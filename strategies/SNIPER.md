# Sniper entry

The vote picks the direction. The sniper is the only thing that opens the trade. No EMAs. None of the PDFs use them.

## Trigger

The last closed M1 candle must have already done the work:

- Buy: it ran below the recent low (sell-side liquidity filled) and closed back above that low.
- Sell: it ran above the recent high (buy-side liquidity filled) and closed back below that high.
- The candle closes in the trade direction.

Once that liquidity is taken, the market has no reason to come back to that wick.

## Stop

Just beyond the swept wick, with a small buffer. Not a wide stop. That wick already collected the stops, so the chance of price returning through it is low.
