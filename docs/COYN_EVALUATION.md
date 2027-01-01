# COYN POWER 1.0 evaluation

This is not a declaration that the robot is successful. Live trading stays off. The account in use is a demo.

## Data window

The attached backtest report asked for data from January 2025. Broker M5 history on the Tickwire account only starts on **11 July 2026**. H1 history goes back to December 2024, but the five tools execute on M5, so earlier M5 bars do not exist. This evaluation uses that report's period: **11 July 2026 to 1 January 2027 SAST**.

A fresh pull of M5 candles was not possible in this environment: Tickwire API keys are not set here, so no new historical download was made. The numbers below are the report's single-order results, not a new optimisation.

## What the report already showed

Current live configuration before this change: A+ and A only, 3 or 4 orders per setup. All 20 shared-account tests from $5 to $100 were blown or wiped.

Single order, $100, 1% auto lot, realistic spread, slippage, and swap from the report:

| Strategy | FX Vol 20 | FX Vol 60 | FlipX 4 | FlipX 5 |
|---|---|---|---|---|
| Trendline Break | -99.96 wiped, DD 100%, 854 trades, win 29.9%, PF 0.85 | +21.54, DD 28.3%, 747 trades, win 34.7%, PF 1.04 | -19.60, DD 41.3%, 953 trades, win 32.8%, PF 0.96 | -45.49, DD 55.2%, 865 trades, win 32.4%, PF 0.91 |
| Alchemist MSNR | +79.74, DD 36.4% | wiped | -88.16 | -52.33 |
| Failure Wave | about flat / wiped depending on lot mode | wiped | wiped | wiped |
| Candle Range | wiped | wiped | -56.82 | +18.16, DD 65.3% |
| Liquidity Sweep | wiped | wiped | wiped | -54.60 |

Trendline Break was the only strategy profitable overall across seven pairs, but on the four preferred pairs it lost on three of them. It is not treated as safe.

Liquidity Sweep lost on all seven tested pairs and is disabled.

A+ did not win more often than other grades. Multi-order sizing is off.

## Changes made for the next demo evaluation

- One order per setup.
- Four pairs only: FX Vol 20, FX Vol 60, FlipX 4, FlipX 5.
- H1 structure gate: buy only on higher high and higher low; sell only on lower high and lower low.
- MSNR is checked first. Liquidity Sweep is off.
- Broker minimum lot is not silently raised.
- Daily loss default 5% (0 = off). Max open lots configurable (0 = off). Emergency shutdown remains available.
- Strategy entry, SL, and TP rules are unchanged. Risk limits sit in `accountRisk.ts`.

## Not done

No independent out-of-sample rerun was executed here, because the M5 files are not in this workspace and the broker API is not configured. Do not treat the revised robot as proven.
