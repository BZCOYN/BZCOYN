# Votes are live

Every vote reads closed candles from the broker through Tickwire. Nothing is simulated.

The log starts with the candle time, for example `candle 14:38`. That is the last closed 1-minute candle.

## Each strategy has its own rule

- Eagle Way: a horizontal zone from two or more swings, then a close that respects or breaks it.
- Break and retest: a close through a swing, then a return that holds.
- Liquidity and AMD: a candle that ran a prior high or low and closed back inside.
- Premium and discount: where price sits in the higher-timeframe range.
- Market structure: higher highs and higher lows, or the opposite, on its own timeframe.
- Momentum: the last six candles covered more ground than the six before them.
- Order block and fair value gap: their own candle patterns.
- OTE and fib: price sitting in that retrace band.
- Measured move: the last leg matches the one before it.

A strategy with no pattern on this candle says no read. It does not copy another strategy.

## Weight

Eagle Way 3. Market structure, ICT structure, liquidity, AMD, break and retest, premium/discount 2. The rest 1.

The higher-timeframe trend is a gate. It agrees or it blocks. It does not break a tie.
