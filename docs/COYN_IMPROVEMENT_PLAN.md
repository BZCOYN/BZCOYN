# CP Structure improvement — inspection and staged plan

Owner brief implemented on the current Tickwire / TypeScript desk. Names stay **COYN POWER 1.0** and **CP Structure**. There is no MQL5 in this repository.

## 1. Current system

- Desk: React board at `/` (`src/pages/UserApp.tsx`, `src/sections/TickwirePanel.tsx`). Access-code session, Start/Stop, lot, Auto lot, dollar daily loss and profit target, four pairs (FX Vol 20, FX Vol 60, FlipX 4, FlipX 5), live trades, multi-timeframe bias, logs, Refresh.
- Broker: Tickwire demo MT5 bridge. Historical candles `1m` / `5m` / `15m` / `1h`. Concurrent historical reads are capped at 4 because Tickwire allows 5.
- Robot: `runCoynTick` in `api/bzcoyn/coynEngine.ts` every 2 seconds. Default mode is CP Structure (`api/bzcoyn/coynStructure.ts`).
- Signals today: closed M5 only. Context from M15, M30 (resampled) and H1. Entry is a market order on the closed M5 rejection. One re-entry, same lot, max two positions per setup.
- Targets today: one TP at the broken trendline origin. Grade B (score 2) still trades.
- Persistence: MySQL `bzcoyn_kv` with memory fallback. The live site `https://bzcoyn.onrender.com` has no MySQL, so runtime state must survive in memory.
- Theme on the current desk is already black with blue/red trade colours. Logos stay as they are.

## 2. Problems found in code

- Trendlines used the latest two swings and treated a close on the correct side as “respected”. Wick-only taps were not separated from body/close touches. Two meaningful touches were not required.
- Strategies added score points independently, including a “second trigger” that can double-count related QML / H&S / CHoCH events.
- Grade B opened trades. The brief asks for A and A+ only.
- One take-profit only. No TP1 at the second touch.
- After an M5 scan, the pair sat on “waiting for next M5 close” even when a retest could confirm on M1.
- No live candlestick chart and no stored decision explanation linked to the fill.
- No global max-symbols setting. Combined correlated exposure was not checked.
- Chart and scan overlays were not computed from the same rules as the robot.

## 3. Staged plan

1. Record this inspection.
2. Deterministic trendlines, touches, body-close breakouts, TP1/TP2.
3. Independent confluence, A/A+ only, recorded reject reasons.
4. M5 structure + M1 confirmation, without dropping required candle-close rules. Stay inside the 4-slot historical read cap.
5. Partial close at TP1 when the lot can split; otherwise keep the broker minimum lot and run to TP2.
6. Max simultaneous symbols, default 4. Keep manual lot, Auto lot, dollar limits, break-even, four pairs.
7. Chart and activity inside the existing board. Decision context in memory, KV when MySQL exists.
8. Tests, typecheck, build, browser check. Merge only after those pass.

## 4. Defaults chosen

- Re-entry stays at the current owner rule: one re-entry, same lot, two positions per setup. The brief’s “two re-entry positions” is read as two positions total.
- Grade B is logged and skipped. It does not open an order.
- TP1 partial close uses half the lot, floored to the volume step, only when both the closed piece and the remainder stay at or above broker minimum. A 0.01 lot cannot split, so the full position stays open toward TP2 and the log says so.
- Broker TP on the order is TP2. TP1 is managed by the robot.
- Pending limits are not used for CP Structure. Entry still needs a closed rejection candle in the zone, so a resting limit could fill without that confirmation. Market order after the close.
- Max symbols default 4, matching the current four-pair scan.
- Lower-timeframe reads use `1m` and only for a pair that already has an M5 structure waiting, plus the chart’s selected pair. Historical reads stay at 4 in flight.
- Decision context and TP1 state live in memory. Without MySQL they reset on a Render restart; open broker positions keep their SL and TP2.

## 5. Open questions kept as existing behaviour

- Live trading stays off. Demo only.
- Allow/Deny for a second pair while another pair is open stays as the owner last confirmed.
