# CP Structure strategy (v1 spec) — SNR + Trendline + SMC + QML + Head & Shoulders

Owner improvement (2 Jan 2027) is recorded in `docs/COYN_IMPROVEMENT_PLAN.md`. Where this file and that plan differ, the plan and the server code win.

Visible name on the board is CP Structure. The order comment stays COYN POWER 1.0.

One combined strategy. Signals on CLOSED M5 bars; context from M15 and H1. Mirror everything for buys.
ATR = M5 Wilder ATR(14). Swing = fractal, 3 bars each side, confirmed 3 bars later (same as existing code).

## 1. Building blocks (SELL version; BUY is the mirror)
- H1 bias: bearish if latest two confirmed H1 swings show lower high + lower low, OR the latest H1 close broke below the last H1 higher low (CHoCH). Neutral otherwise. Never sell when H1 is clearly bullish (HH+HL and no CHoCH).
- Classic SNR levels (MSNR style): confirmed M5/M15 swing highs/lows from the last 288 M5 bars (~24h); a level is a zone of ±0.15 ATR around the swing's candle body close extreme (wick allowed). Flipped level: a support that price has CLOSED below at least once becomes resistance (and vice versa).
- Trendline: rising line through the two latest confirmed M5 swing lows (second higher than first). Trendline break = an M5 close below the extended line after it was respected.
- CHoCH (bearish): a close below the most recent higher low. A liquidity sweep is a separate event and adds confluence; it is not required for the CHoCH itself. Supply zone / order block = the last bullish candle before the displacement leg down (its high-low range). FVG is the three-candle gap where the first candle's low stays above the third candle's high on a sell.
- BOS (bearish): a close below the most recent lower low, the continuation break. Entry is the retest of the order block left by that break, within 60 M5 bars.
- QML (Quasimodo, bearish): swing sequence High H1 -> Low L1 -> Higher High H2 -> Lower Low L2 (L2 closes below L1). QML level = H1 (the left shoulder high). Valid for 60 M5 bars after L2.
- Head & Shoulders (bearish): Left shoulder high LS, head high H > LS, right shoulder high RS < H and RS within 0.35*(H - neckline) of LS; neckline = line through the two lows between LS/H and H/RS. Confirmed when an M5 bar closes below the neckline. Inverse H&S is the bullish mirror.

## 2. Setup (trigger) — at least ONE required
A. QML retest: price returns into the QML zone (QML level ± 0.25 ATR) after L2, and the signal bar closes bearish.
B. H&S retest: after neckline break, price pulls back into the right-shoulder zone or the neckline (± 0.25 ATR) and the signal bar closes bearish. (Direct neckline-break entry is NOT a trigger.)
C. SMC retest: after a bearish CHoCH, price returns into the order block/supply zone and the signal bar closes bearish.

## 3. Confluence points (need trigger + at least 2 points)
- +1 H1 bias bearish (or neutral counts 0; bullish = veto)
- +1 rising trendline broken within last 60 M5 bars
- +1 entry zone overlaps a classic SNR resistance or a flipped support->resistance level
- +1 a second trigger type also valid at the same time (e.g. QML + H&S)
- +1 liquidity sweep of a swing high in the last 12 bars before the signal
Score = points. Take the trade when score >= 2. Higher score wins when several pairs/directions signal.

## 4. Entry / SL / TP (strategy rules — do not change with risk settings)
- Entry: market at next M5 open.
- SL: above the highest of (right-shoulder high / QML zone top / order-block high / signal-bar high) + 0.25 ATR. Must be >= max(2.5*spread, 0.6 ATR) and <= 4.5 ATR, else skip.
- TP: nearest classic SNR support below entry that is at least 2R away; if none within 4R, use 2R.
- Break even: only after +1R (existing rule).
- Cooldown: 6 M5 bars per pair after a signal.

## 5. Reference example (user's chart, FX Vol 20, 1 Jan 2027, SAST)
Uptrend from ~06:45 with rising trendline; highs ~11:15 (LS/H1), ~14:45 (head / H2), ~18:30 (RS ~115,050); break of trendline and of the ~114,500 lows; price returned to ~114,877 resistance (flipped/QML zone) around 20:10-20:20 and the user sees a SELL there. The strategy should flag a bearish setup there (QML/H&S retest + trendline break + SNR flip). This is one example for sanity, NOT something to tune parameters to.

## 6. Owner update v1.1 (overrides sections 3-4 where they conflict)
Owner's live example (FX Vol 20, 1 Jan 2027): SELL 2 at ~114,700, SL 114,908.73, TP 113,759.11.
- TP1 = the second qualifying trendline touch (body/close touch, not a wick-only tap). If that area is too close, use a nearby identified liquidity swing. TP2 = the origin of the broken trendline. Broker TP on the order is TP2. The robot partial-closes at TP1 when the lot can split; a minimum lot stays open toward TP2. If TP2 is closer than 1.5R, skip the trade (do not shrink SL).
- SL = just beyond the nearest zone above the entry that price retested: right-shoulder / QML zone / supply zone / order block, whichever is NEAREST above entry, + 0.15 ATR buffer (here the small supply box ~114,880 -> SL 114,908). Still must be >= max(2.5*spread, 0.6 ATR); if wider than 4.5 ATR skip.
- Entry zone: supply/demand zone or order block, preferring an OB that overlaps a fair value gap (OB+FVG mix). Entry on the retest of that zone after a break of structure (BOS/CHoCH), bearish close in the zone.
- Multi-timeframe confluence: compute supply/demand zones and liquidity sweeps on M30 and M15 as well. +1 point if an M15 supply zone is respected after a liquidity sweep, +1 if an M30 supply zone is respected after a liquidity sweep (zones respected on two timeframes = strong).
- Grades: independent confirmations, not a raw label count. Score >= 5 = A+, >= 3 = A, 2 = B. Trade A and A+ only. Grade B is logged with the missing conditions and does not open an order.
- Late scanning: the robot also catches setups where the break of structure already happened and price is now retesting the OB/FVG/supply zone (valid for up to 60 M5 bars after the BOS), not only fresh patterns.
- Re-entry: after an entry, if price pulls back into the same entry zone again (zone still valid, SL not hit, TP not hit) and prints another bearish rejection close, open ONE more order with the SAME lot size, same SL and TP. Maximum 1 re-entry per setup (2 orders total). Re-entry also allowed once if the first trade hit break-even and the zone still holds.
- Other pairs: when no trade is open, the best valid setup still opens automatically. When a trade is already open and an A+ or A setup appears on another pair, the board asks Allow or Deny. Allow opens it only if price is still inside the entry zone. The ask expires after 15 minutes, or sooner if price leaves the zone or the setup is gone.

## 7. Owner structure references (1 Jan 2027)
Checked against Market Structure, Smart Money Concept, Understanding Liquidity, Smart Money Entry Types, and MAPS price delivery.
- Unchanged and already matching: uptrend is HH+HL, downtrend is LH+LL; BOS is the continuation break (close beyond the latest lower low or higher high); CHoCH is the trend-change break (close through the latest higher low or lower high) and does not require a sweep; a sweep is a wick through a swing that closes back inside; FVG is the three-candle gap; bearish order block is the last up-close candle before the down move, bullish order block is the last down-close candle before the up move.
- Fixed: the order-block search started on the break candle. It now starts on the candle before the break, so the block is the last opposite candle before the displacement.
- Not adopted: MAPS asks for at least 1:3. Owner v1.1 keeps the 1.5R minimum and the trendline-origin target. Entry, SL, and TP rules stay as in section 6.
