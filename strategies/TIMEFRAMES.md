# Timeframes (Eagle Way scalper)

Supersedes the retired vote/FVG timeframes. Authoritative detail in `docs/TRADING_RULES.md`.

- **D1 / H4 / H1:** sensitivity rectangle map and directional bias (`computeHtfBias`). Analysis starts from bigger timeframes down to H1 as in the PDF and videos.
- **M15:** bridge rectangle timeframe explicitly taught in both walkthrough videos for scalping after H1 ("after H1 go to 15 minutes, then 5 minutes"). M15 zones with H1/H4 confluence merge into stronger zones.
- **M5:** execution rectangle context and ATR(M5) for zone width, structural stop cap (2.8 ATR) and target room.
- **M1:** confirmation trigger — closed bars only. Respect requires the latest closed M1 bar to close beyond the reaction bar's high/low; disrespect requires a held close beyond the break close. M1 is never used for unconfirmed momentum guessing.

Lot size is risk-budget sized and capped at **0.01 lot** per order, max **1** open position per symbol.
