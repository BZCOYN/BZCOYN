# Strategy stack

Eagle Way is the only entry. The other documents add points. They cannot open a trade on their own.

| Vote | Points | Role |
|---|---|---|
| Eagle Way zone (respect or break + retest) | 40 | Required |
| Higher-timeframe structure agrees | 20 | Confluence |
| Liquidity sweep just happened | 15 | Confluence |
| Buy in discount / sell in premium | 10 | Confluence |
| Fair value gap in the same direction | 10 | Confluence |
| Impulse was faster than the pullback | 10 | Confluence |
| Against the higher-timeframe bias | -40 | Veto |

Score must be 50 or more. Eagle Way alone is 40, so at least one confluence must agree.

## Timeframes

The robot reads candle numbers from the broker, not a picture of the chart.

- 1h and 15m set the direction (higher highs / higher lows, or the opposite).
- 5m finds the Eagle Way zone.
- 1m confirms the close and is where the scalp is taken.

The terminal chart on the desk shows the same candles the robot is reading, so you can see the timeframe it is on.
