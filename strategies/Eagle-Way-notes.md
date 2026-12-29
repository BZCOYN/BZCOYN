# Eagle Way — Bacardi Fx

Source: Eagle way by Bacardi Fx (3).docx + the three Gold videos.

## Rules used

1. Higher timeframe gives the bias and the main map. D1, H4 and H1 rectangles are all built (`buildZoneMap`), and H1/H4 structure + H1 EMA20/50 gives bias (`computeHtfBias`).
2. Zones are rectangles where price touched the same area 2+ times. That is a line of sensitivity.
3. Respect: price approaches into the zone, closes back outside (above for buy, below for sell), then a second closed M1 candle breaks the reaction bar high/low. Directional bias must agree (range bias allowed with next-zone room).
4. Disrespect: price closes through the zone with a second confirming candle. Trade the continuation.
5. Zones map D1/H4/H1/M15/M5; trigger is closed M1 two-candle confirmation (or M1 confirmation of M5 rectangle reaction). Never a wick alone.
6. Stop sits beyond the zone and reaction wick; skipped if >2.8 x ATR(M5) so SL is never moved inside the zone.
7. Take-profit is 1.5 x stop distance, capped before the next opposing rectangle (needs ≥1.2R room).
8. After entry each position is managed individually on R multiples: break-even lock from +0.75R, ATR trail above +1R (never loosens), stalled time exit and 40-minute hard max hold. No multi-leg baskets.

## Not used

Anything that conflicts with the above is ignored until you say otherwise.
