# Combined scalping plan

The robot is a scalper. It executes on M1 / M5. Higher timeframes only decide direction. It does not need an AI API. Every rule below is coded from price and candles.

## How a trade is allowed

All of these must be true. If any fails, no trade.

1. Higher-timeframe bias agrees. 1h EMAs and higher-highs / lower-lows set buy or sell. A signal against that bias is dropped.
2. Primary setup is Eagle Way. A zone touched 2+ times. Respect (bounce and close away) or disrespect (close through + second confirming candle). This is the same idea as break-and-retest and the supply/demand flip.
3. If Eagle Way is not present, a secondary setup is allowed only when:
   - the higher-timeframe bias agrees, and
   - price is in the right half of the range (buy in discount, sell in premium), or
   - price just swept the recent high or low and closed back inside (liquidity grab / AMD manipulation).
4. Stop sits beyond the zone, never further than 3 x ATR.
5. Take-profit is 1.5 x the stop.
6. After entry the five-order basket trails together. Break-even at R10. After that the stop is the safer of the money ladder or 1 x ATR behind price.

## What each document contributes

| Document | Used as |
|---|---|
| Eagle Way (Bacardi Fx) | Primary entry. Zones, respect / disrespect, top-down. |
| Break and Retest | Same as Eagle Way disrespect. Do not enter on the break. Wait for the retest and a close. |
| Supply and Demand (FREE SD) | Flip zones. A broken demand becomes supply. Entry is the retest of the flip. |
| Understanding Liquidity | Sweep filter. Prefer trades after equal highs/lows or a swing is run and price closes back. |
| AMD | Accumulation = range. Manipulation = the sweep. Distribution = the move we ride. Enter on the sweep, not in the middle of the range. |
| SMART MONEY CONCEPT | Premium / discount filter. Buy below the midpoint of the recent range, sell above it. Order block idea is already covered by the zone stop. |
| Market Structure | Bias. Higher highs + higher lows = buy. Lower highs + lower lows = sell. |
| Momentum | Weak secondary only. Never opens a trade by itself. |
| Tradable Order Blocks / ICT / Fibo + AMD | Supporting ideas. The useful part is already in the zone + sweep + premium/discount filters. |

## Not used as an entry

- Nasdaq open failure, trendline pockets, measured-move systems. Wrong instrument or weak edge for this scalper.
- SMT divergence. Needs a second correlated symbol the robot does not trade.
- Anything that can open a trade on its own. That is what caused random buys and sells.

## What the AI sees

When an API key is present the AI only confirms or vetoes the coded signal. It does not invent a direction. If there is no key, or the AI is slow, the robot trades on the rules above and nothing changes.
