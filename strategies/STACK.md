# Strategy stack

Each strategy votes on its own. They also work together.

## Vote

Every check counts how many say up and how many say down:

- Eagle Way
- Higher-timeframe trend
- Sniper pullback
- Structure
- Fair value gap
- Scalp
- Momentum
- Liquidity sweep

## When a trade is taken

1. One side must have more votes, at least 2.
2. That side must agree with the higher-timeframe trend when the trend is known.
3. A sniper entry in that direction must be ready. Strongest first: Eagle Way, then sniper pullback, then structure, then FVG, then scalp.
4. If the votes agree but no entry is ready, it waits. The activity log shows the count.

## Log

- Waiting: `4 up, 2 down · Eagle Way buy, trend buy, ...`
- Trade: the strategy that took it, then the vote, then who agreed.
