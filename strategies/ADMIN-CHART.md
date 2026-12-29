# Admin live chart

Owner-only. Not on the desk. Not used by the robot.

## Where

- Route: `/admin`
- Tab: Live chart
- File: `src/pages/Admin.tsx`

## What it shows

- Gold on top: `OANDA:XAUUSD`
- Bitcoin below: `BINANCE:BTCUSDT`
- Both are visible at once. No switching.
- Timeframes cycle automatically every 20 seconds: Daily, 4H, 1H, 15m, 5m, 1m.
- Daily is first because Eagle Way starts from the daily.

## What was not changed

- Robot logic.
- Desk layout.
- Strategy stack.
