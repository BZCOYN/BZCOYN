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
6. Zones are looked for top-down: D1, H4, H1 first, then M15 and M5 intraday rectangles merged by confluence (`buildZoneMap`). Touches must be separated in time so one flat bar cluster is one touch, not many.

One touch is not a zone. A wick through a level with no second touch is not a zone.

## What price can do at the zone

| What happens | Name | Trade |
|---|---|---|
| Price reaches the zone and closes back away | Respect | Reversal. Buy if it closes above the zone. Sell if it closes below. |
| Price closes through the zone from inside and the next close holds beyond it (or a retest holds) | Disrespect / retest | Continuation in direction of HTF bias (or HTF-confluence zone in range). |

The close is what counts. A wick into the zone is not an entry.

## Filter

The higher-timeframe bias (`computeHtfBias` from H1/H4 structure + H1 EMA20/50 + D1 structure) filters directional trades. In a `range` bias, respect trades at clean zones and HTF-confluence breakouts are allowed only when the next opposing rectangle leaves ≥1.2R room.

## Stop and target

Stop sits beyond the zone and touch wick. Buy: under the bottom of the rectangle. Sell: above the top. If the structural stop is wider than 2.8 x ATR(M5), the trade is skipped (SL is never pulled inside the zone). Take-profit is 1.5 x stop distance, capped before the next opposing rectangle so we hop out at the next zone.

## Top-down alignment with the videos

As in the walkthrough videos, the robot now reads D1 → H4 → H1 zones first and merges M15 and M5 rectangles by confluence, with recency weighting so ancient stale zones do not dominate. Confirmation is a second closed M1 candle breaking the reaction candle high/low (close above for buy, close below for sell).
