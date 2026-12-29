# Eagle Way zones

This file is only about the zone. Entry rules are in `Eagle-Way-notes.md`. Votes are in `STACK.md`.

## It is a rectangle, not a trendline

The zone is a horizontal band. Flat top, flat bottom. It does not slope. A trendline is a diagonal. This robot does not draw trendlines.

## How a zone is found

1. Mark swing highs and swing lows.
2. Group the ones that sit close together, inside a small band of recent volatility.
3. Two or more touches in that band become one zone.
4. The bottom of the zone is the lowest touch. The top is the highest touch.
5. The strongest zones are kept, the ones with the most touches.
6. Zones are looked for on the higher timeframe first (1h), then on the 5m where the trade is taken.

One touch is not a zone. A wick through a level with no second touch is not a zone.

## What price can do at the zone

| What happens | Name | Trade |
|---|---|---|
| Price reaches the zone and closes back away | Respect | Reversal. Buy if it closes above the zone. Sell if it closes below. |
| Price closes through the zone and the next candle confirms | Disrespect | Continuation. Buy the break up. Sell the break down. |

The close is what counts. A wick into the zone is not an entry.

## Filter

The higher timeframe must agree. If the 1h is bullish, only buy zones are allowed. If it is bearish, only sell zones. If the zone fights the higher timeframe, there is no trade.

## Stop and target

Stop sits just beyond the zone. Buy: under the bottom of the rectangle. Sell: above the top. Capped at 3 x ATR so a wide zone cannot place a huge stop. Take-profit is 1.5 x that distance.

## What the videos do that this does not

In the Eagle Way videos the zone is drawn from the daily down. The robot draws it from the 1h and the 5m. Same rectangle rule, smaller window. Daily is not read by the robot yet.
