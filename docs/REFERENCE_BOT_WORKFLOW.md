# Reference Bot Workflow (Observed Videos)

Source folder inspected 2026-12-28: `https://drive.google.com/drive/folders/1bEnxDKoLJA0FbLyHJ3wd6Qsekce-HN-l` (publicly accessible). All 4 MP4 files were downloaded and reviewed via evenly spaced timeline contact sheets.

## Videos reviewed
1. `VID_20261228_093331_488.mp4` (~52.4s) — MT mobile Trade/History on a ZAR account; overlay mentions “R500 flip with the PB Pro Gold Scalper Trading EA”.
2. `VID_20261228_093516_619.mp4` (~60.0s) — ZAR account positions, chart and history, plus initial balance/withdrawal screens; overlay labels “Full Automation Trading Bot” and references MT4/Exness.
3. `VID_20261228_093648_689.mp4` (~60.0s) — ZAR account with dense XAUUSDm positions, chart and History Profit/Deposit/Withdrawal pages; includes promotional return claims (not evidence of repeatable profit).
4. `VID_20261228_093951_683.mp4` (~15.0s) — low-resolution split-screen messaging app and MT positions/chart; small details are not reliably readable.

## Observed facts (separated from interpretation)
- Monetary balance, equity, margin and position P&L are displayed in **ZAR**, while positions are mostly **`XAUUSDm`** (gold price levels in USD).
- Many simultaneous individual positions are visible (roughly 8–12+ rows), mostly `0.01` lots with some `0.02` lots; separate entry/current prices and per-order profit/loss are shown. Position counts change over time as orders open and close.
- Account floating P&L visibly alternates between red negative totals and blue positive totals. The videos therefore do **not** demonstrate a profit-only add-on rule; BZCOYN's profit-only pyramiding is the owner's safer explicit requirement.
- Individual trades disappear from Positions over time and History shows Profit, Deposit, Withdrawal, Commission and Swap summaries plus position/deal rows. Bottom tabs are Quotes, Chart, Trade/Positions, History and Settings.

## Unknowns (not guessed)
Hidden EA signal logic, market vs pending order initiation, exact SL/TP rules (SL/TP columns are not clearly shown), partial-close vs full-close rules, break-even/trailing logic, and exact close reasons. Profit screenshots and overlay claims do not prove strategy edge or reveal source code.

## Platform mismatch and security finding
- Two overlays explicitly state **MT4**. `fxapis` supports **MT5 only**, so an MT4 EA runtime cannot be reproduced through fxapis. The transferable lessons are multi-order visibility, currency labelling and broker-verified history.
- Two videos show account login/password/server in public overlay text. Values are intentionally **not** reproduced here. **Rotate those exposed passwords.** BZCOYN keeps credentials server-only and never stores passwords in DB/browser storage/logs/Git.

## Safe workflow mapping
BZCOYN displays individual broker positions with symbol, BUY/SELL, volume, entry/current price, SL/TP and real P&L in detected account currency. Add-ons are capped and allowed only on profitable-after-cost baskets with fresh signals. Daily target locks use realized net deal results after costs, never floating claims, with persistent Johannesburg-day locks.
