# Eagle Way only — implemented scalping set (29 Dec 2026)

Authoritative code: `api/bzcoyn/eagleScalp.ts` + `api/bzcoyn/tickwireBot.ts`. Full specification: `docs/TRADING_RULES.md`, video source notes: `docs/VIDEO_STRATEGY_REVIEW.md`.

1. **Top-down rectangle map:** D1, H4, H1 zones weighted highest; M15 bridge zones; M5 execution zones. Recent zones weighted above ancient chart history.
2. **2+ separated touches** on a horizontal rectangle. Touches closer than the timeframe separation window merge into one touch (never count one flat bar cluster as many touches).
3. **Respect:** price approaches into the zone and closes back outside (close above for buy, close below for sell). **Confirmation:** the next closed M1 bar closes beyond the reaction bar's high (buy) or low (sell). Allowed with HTF bias (`buy` for buys, `sell` for sells; both sides at clean zones in `range` bias with ≥1.2R room).
4. **Disrespect / retest:** close decisively through the rectangle from inside/below (buy) or inside/above (sell), confirmed by the next close holding beyond it or by a held retest close. In `range` bias, breakouts require H1/H4/D1 zone confluence.
5. **Stop:** beyond the rectangle and reaction wick, padded. Skipped if wider than 2.8× ATR(M5) — SL is never pulled inside the zone.
6. **Take profit:** 1.5R, capped before the next opposing rectangle so we exit ahead of the next zone (minimum 1.2R room, otherwise skip).
7. **Lot and count:** 0.01 lot ceiling, risk-budget sized, 1 position per symbol, max 2 total. **No 5-order baskets.**
8. **Scalp exits:** break-even from +0.75R, ATR trail above +1R, time exit for stalled trades, hard max hold 40 minutes. Only bot-comment positions are managed; manual trades are untouched.
9. **News & daily locks:** high-impact economic news blackout; latched 3% daily loss lock until Johannesburg midnight. AI never approves, vetoes or sizes orders.
