# Site notes

For the next AI. Do not rebuild the desk or the robot from this file. These are notes only.

## Admin chart

- `/admin` → Live chart tab.
- Gold and Bitcoin are both on screen, one above the other.
- Timeframes cycle on their own every 20 seconds: Daily, 4H, 1H, 15m, 5m, 1m.
- Daily is included because Eagle Way starts from the daily.
- The desk does not show this chart.
- The robot does not read this picture. It still decides from broker candles.

## Problems the owner is seeing

- Render deploy lags. After a refresh the old UI flashes, then the current UI loads.
- That flash is the previous build being served before the new one. It is a deploy/cache issue, not a robot logic issue.
- Do not rebuild the site to fix the flash. Note it only.

## Do not change unless asked

- Eagle Way is the main entry.
- Other strategies are confluences.
- Desk layout, pairs, target, reset, and basket rules stay as they are.
