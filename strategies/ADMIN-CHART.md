# Admin live chart

Added so the owner can see a real live chart. It is not part of the robot.

## Where

- Route: `/admin`
- Tab: Live chart
- File: `src/pages/Admin.tsx` (`AdminChart`)
- The main desk (`TickwirePanel`) does not show this chart.

## What it shows

- Gold: `OANDA:XAUUSD`
- Bitcoin: `BINANCE:BTCUSDT`
- Timeframes: 1m, 5m, 15m, 1h
- Source: TradingView widget embed. It is a picture for the admin. The robot does not read it.

## What was not changed

- Eagle Way is still the only entry.
- Other strategies are still confluences.
- No new API was added for the robot.
- No chart was added to the public desk.
