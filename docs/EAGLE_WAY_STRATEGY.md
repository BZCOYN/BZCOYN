# Eagle Way Scalping Strategy

The robot now uses **only Eagle Way** for scalping (stop-flip HFT is no longer the main path).

## Rules

1. **Higher timeframe (H1)** decides direction only.
   - Higher highs + higher lows = buy continuation.
   - Lower highs + lower lows = sell continuation.
   - No clear structure = sit out.

2. **M15 and M5** mark the zones (swing lows = demand, swing highs = supply) where price has touched.

3. **Entry**
   - When price is approaching or touching a zone in the H1 direction, place a **limit order** at the zone.
   - Buy trend: **BUY LIMIT** at/near the demand zone (below current price).
   - Sell trend: **SELL LIMIT** at/near the supply zone (above current price).
   - This lets the robot wait for the retest instead of chasing.

4. **Stop loss** goes beyond the zone (outside the swing that created it), with a small buffer.

5. **Target** is a short scalp (about 1.5R or the next opposite swing). No HFT. No pending stop-flip pair.

## Chart levels

The desk chart draws horizontal lines, not rectangles, where higher-timeframe price touched and turned. Weekly, daily and H4 levels count repeated wick touches and repeated body closes in the same area. One touch is not a level. These lines show where price is coming from and the next area it can travel toward. They are chart context. CP Structure still decides entries.

## Code

- `api/bzcoyn/eagleWay.ts` — pure functions: `higherTimeframeTrend`, `findZones`, `eagleWaySignal`.
- The live bot should call `eagleWaySignal` with H1 + M15 + M5 candles and place the returned limit (with its stop) when a signal is present.

## What changed

- Removed mixed multi-strategy logic from the decision path.
- Focus is now one clean scalping idea: trend on H1, zone on M5/M15, limit at the zone for the retest.
- Pairs still start unselected. User chooses gold or Bitcoin.
- Basket / overall take-profit behaviour is unchanged.
