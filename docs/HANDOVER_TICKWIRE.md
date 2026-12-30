# Hand-over: Tickwire integration (2026-12-28)

Written for the next developer or AI agent. Read `AGENTS.md` first, then `docs/TICKWIRE.md`.

## Why this exists
The owner moved from fxapis to **Tickwire** (https://tickwire.io) as the MT5 bridge and from Exness to **JustMarkets** (symbols `XAUUSD.m`, `BTCUSD.m`). The old fxapis flow kept failing ("account already connected", 500 on `/api/broker/session` because the app's MySQL/TiDB driver was pointed at a non-MySQL `DATABASE_URL`). Tickwire was added **next to** fxapis; nothing existing was removed.

## What was added
| File | Purpose |
|---|---|
| `api/bzcoyn/tickwire.ts` | Tickwire REST client (`X-API-Key`), env config, key-type detection, broker-agnostic symbol resolver (`XAUUSD` → `XAUUSD.m`/`XAUUSDm`/…), webhook HMAC check, event de-dup |
| `api/bzcoyn/tickwireTrading.ts` | Demo verification, market data, order with SL/TP through `evaluateRiskGate`, modify SL/TP, close, status monitor, webhook handler |
| `api/routes/tickwire.ts` | `/api/tickwire/*` routes (health public; everything else owner/admin + CSRF) |
| `api/boot.ts` | Mounts the routes and the webhook at `TICKWIRE_WEBHOOK_PATH` (default `/hooks/tickwire`, outside `/api` so CSRF does not block Tickwire) |
| `tests/tickwire.test.ts` | Signature (valid / tampered / wrong secret / stale / rotation), dedup, symbol allow-list incl. JustMarkets `.m` |
| `.env.example`, `docs/TICKWIRE.md`, `docs/API_AND_SECRETS.md`, `AGENTS.md` | Variables and docs |

## Update 2 (same day): website screen + free AI
- `src/sections/TickwirePanel.tsx` (new) + `src/sections/ConnectScreen.tsx`: when `GET /api/tickwire/health` reports the account connected, the connect card shows the Tickwire demo panel instead of the fxapis login form (status, owner unlock with `ADMIN_ACCESS_CODE`, balance, XAUUSD/BTCUSD quotes, order form with mandatory SL, positions with close, AI market read). The old fxapis form is still one click away ("Use the old fxapis login form instead"). This removes the "Server search is offline until FXAPIS_API_KEY…" message for Tickwire users.
- AI defaults (`api/bzcoyn/config.ts` SEED_MODELS): primary **GLM 5.3 free** (`z-ai/glm-5.3:free`), reviewer/fallback **Nemotron 3 Ultra free** (`nvidia/nemotron-3-ultra-550b-a55b:free`). Picked from the live OpenRouter free list on 2026-12-28 (both 1M context, strongest general free models listed). GPT-6 Luna / Gemini seeds are now disabled by default.
- `getModelRolesSafe()` in `api/bzcoyn/store.ts`: DB choice → `AI_PRIMARY_MODEL` / `AI_REVIEWER_MODEL` env → free defaults, so models show and work even while the DB is down.
- `POST /api/tickwire/ai/analyze {symbol}` (admin): Tickwire M5 candles → model → `RegimeSchema` JSON. Tries primary, then reviewer. In-memory cap 24 calls/day. Advice only; never places orders. Needs `OPENROUTER_API_KEY` on the server. Not yet tested with a real OpenRouter key.

## Update 3: automatic robot (Start/Stop)
- `api/bzcoyn/tickwireBot.ts` (new), started from `api/boot.ts` via `startTickwireBotLoop()` (30 s tick).
- Owner picks pairs (XAUUSD/BTCUSD → broker `.m` names) and presses Start/Stop in `TickwirePanel`. Routes: `GET /api/tickwire/bot`, `POST /bot/start {symbols, useAi}`, `POST /bot/stop`, `GET /plan?symbol&side`.
- Signal = existing `detectSetup` (M5 EMA50/200 trend + M1 EMA20 pullback) on Tickwire candles. Optional AI filter skips a signal when AI is the opposite bias with confidence ≥ 0.6; if AI fails, rules only.
- `planTrade()` sizes the lot: risk budget = equity × `maxBasketRiskPct`% ÷ (stop distance ÷ tickSize × lossTickValue), rounded down to the volume step, capped by `lotSize` (robot) / `maxLotSize` (manual). Stop = max(`slAtrMult` × M1 ATR14, broker minimum); TP = stop × `tpStopMult`. If even the minimum lot is over the risk budget, the trade is skipped with a clear log line (small accounts, e.g. R200, will be skipped on gold).
- Orders go through `placeTickwireOrder(..., source: "engine")` → same `evaluateRiskGate`; comment `bzcoyn-bot`; idempotency key `bot-<symbol>-<candleTime>` so a signal can't double-fire. Time exit closes `bzcoyn-bot` positions after `timeExitMinutes`.
- State is memory + KV (if DB works). Without a DB, a Render restart leaves the robot STOPPED (safe default). Render free plan sleeps after inactivity, which also pauses the robot.
- AI fallback chain: primary → reviewer → `google/gemma-4-31b-it:free` → `openrouter/free`. Cap 60 analyses/day (in memory).
- `src/lib/api.ts` now shows the server's `message` field, so rejected orders show the real reason instead of "HTTP 422".

## Hard rules you must keep
- **Demo only.** An order is sent only if Tickwire's `account-information.type === "ACCOUNT_TRADE_MODE_DEMO"` and login/server match `TICKWIRE_EXPECTED_LOGIN` / `TICKWIRE_EXPECTED_SERVER`. Do not add a live switch.
- **XAUUSD and BTCUSD only**, any broker suffix. Validation is in the zod schema *and* in `resolveAllowed` / `baseOfBrokerSymbol`.
- **Every new order goes through `evaluateRiskGate`** (`api/bzcoyn/risk.ts`). Missing deal history, margin or tick value = blocked (fail-safe).
- **SL mandatory** on open and modify. **Idempotency-Key** on every `/trade` call; same key = same result, never re-sent.
- Never log or return keys. `/api/tickwire/health` only returns booleans/states.

## Tested (Tickwire sandbox, not the owner's account)
Status/health, quotes, 1m candles, rejections (no SL, EURUSD, lot > cap, SL wrong side, 2nd position same symbol), BUY 0.01 XAUUSD with SL+TP (filled, retcode 10009), idempotent repeat, SL/TP modify, close, webhooks (valid 200, duplicate ignored, forged 401, stale 401). Typecheck clean, 26 tests pass.

## Not done / still open
1. The **owner's JustMarkets demo** has not been tested — needs real `TICKWIRE_*` values on Render. Check `GET https://bzcoyn.onrender.com/api/tickwire/health` after deploy.
2. BTCUSD execution not testable in the sandbox (symbol not listed there).
3. The automatic engine (`api/bzcoyn/engine.ts`) and the AI analyst still read market data from **fxapis**; Tickwire is manual/owner-API only for now. Moving the engine to Tickwire is the next step.
4. `DATABASE_URL` must be MySQL/TiDB (the code uses `mysql2`/drizzle-mysql). Without it, settings, AI model choice, audit log and persistent idempotency/dedup fall back to memory.
5. No UI page yet for Tickwire; the routes are ready for one.
6. The existing fxapis symbol list in `api/bzcoyn/config.ts` is still `XAUUSD`,`BTCUSD` without suffix.

## Update: fully automatic robot (no manual trading in the UI)

- The panel no longer has the manual order form or the manual "AI market read" button. The owner only picks pairs and presses Start/Stop. (The `/api/tickwire/orders/market` and `/plan` routes still exist server-side, admin-only.)
- The robot no longer skips a pair that already has open trades. It keeps looking for setups and may hold up to `DEMO_BOT_LIMITS.maxPerSymbol` (3) positions per pair and `maxPositions` (6) in total (`api/bzcoyn/config.ts`).
- Robot orders on the verified demo account use `DEMO_BOT_LIMITS` instead of the stricter manual limits: basket stop-loss risk ≤ 45% of equity, daily loss stop 25%. On small balances it uses the broker minimum lot when that lot's stop-loss risk is ≤ 15% of equity, instead of skipping.
- Safety: every robot tick adds an ATR-based stop loss to any XAUUSD/BTCUSD position that has none (including trades opened outside BZCOYN). SL can never be removed.
- Unchanged: demo-only verification, exact login/server match, XAUUSD/BTCUSD allow-list, mandatory SL, robot lot cap (`lotSize`), daily trade cap, margin buffers, idempotency keys, time exit.
- Sandbox-tested: with a gold trade open the robot opened 2 more gold trades, was blocked at 3/3, and added a missing SL to an unprotected SELL.

## Update: scalping signal, AI optional, own AI models

- `detectScalp` (api/bzcoyn/tickwireBot.ts): M1 momentum scalp used when the slower `detectSetup` has no signal. BUY when EMA5 > EMA13, EMA13 rising, last closed candle bullish with body ≥ 0.25 ATR and close < 1.5 ATR from EMA13; SELL mirrored. Once per closed candle per pair. Loop every 15 s. Simulated random-walk day: ~300 signals; real trades are limited by 3 per pair, 6 total, 40 per day (`maxDailyTrades`).
- Not true HFT: Tickwire is a REST API and orders take a network round trip; this is fast scalping.
- AI filter is OFF by default and fully optional. With no AI key the robot never calls AI. If AI fails it pauses AI for 10 minutes and trades on rules only (15 s AI timeout in the robot).
- Extra OpenAI-compatible models from any provider: set `OPENAI_BASE_URL`, `OPENAI_API_KEY` and `AI_EXTRA_MODELS` (comma list, e.g. `gpt-6-luna-trial,minimax-m3.1-flash-trial`). They are tried before the OpenRouter models.
- The spinning 3D coin was removed from the connect/robot page.

## Update: sniper entries, BTC spread, order comment (Dec 2026)
- Robot signal order: `detectSniper` (M1 pullback to EMA21 + engulfing/rejection wick, M5 EMA20 trend filter, structural SL beyond the pullback wick + 0.15 ATR, capped at 2 ATR) → fallback `detectSetup` (M5 EMA50/200 trend + M1 EMA20 pullback). `detectScalp` (momentum) is kept in code but no longer used.
- `planTrade(..., { stop })` uses the structural stop when given; TP = stop distance × `tpStopMult`.
- Protection loop: any XAUUSD/BTCUSD position missing SL **or** TP gets the missing one(s); existing values are kept.
- Spread limits: `SPREAD_LIMIT_POINTS` in `api/bzcoyn/config.ts` (BTCUSD 2500 points); gold uses the global `maxSpreadPoints` (35).
- Order comment: `ORDER_COMMENT = "BZCOYN 1.0"`; old robot trades with `bzcoyn-bot` are still recognised for time exits.
- UI: open positions list scrolls (max-h-72).

## Update: BUY STOP / SELL STOP stop-flip modes, Lot/Orders inputs, account-switch reset (30 Dec 2026)
- Both desk modes (`scalp`, `hft`) now run `planFlipActions` (`api/bzcoyn/flipStrategy.ts`) executed by `api/bzcoyn/flipBot.ts` instead of fixed `5 × 0.02` market baskets. Position SL and opposite pending stop sit at the same monotonic trailing flip price so MT5 exits and reverses on the broker server; bot loop reconciles partial fills, hedges (closes both if both sides ever open), surplus orders and restarts from live `/snapshot` (fallback `/positions` + `/orders`).
- Two desk settings added in `TickwirePanel.tsx`: **Lot size** (default `"0.10"`, exact typed value, no 0.15 cap) and **Orders** (default `1`, 1–20, all legs at same price level). Start preflight validates broker min/max/step, pending limits, free margin buffer and stop-out margin level and returns plain 422 reasons. `DEMO_BOT_LIMITS` 0.15 cap and 100% daily-loss override removed; `stopBot`, target hit and daily loss lock cancel bot pending orders.
- Symbol resolver now supports `XAUUSD.ecn` and longer suffixes. Caches namespaced by account ID; `tw_bot`, `tw_session`, daily locks (`tw_daily_lock:<fp>`) and peak-equity keys scoped by `tickwireAccountFingerprint`; account change forces `running: false` and resets baseline/target state.
- `api/lib/env.ts` no longer throws in production when `DATABASE_URL` is missing; `getDb()` validates `mysql://`/`mariadb://` scheme with plain error messages caught by memory-fallback circuit breaker. `configDiagnostics()` reports plain env errors/warnings on `/api/tickwire/health` and desk `broker.problems` / `broker.warnings` (supports split read-only main key + full `TICKWIRE_TRADING_API_KEY`).
- `flipGuards.ts` restores `dailyLossPct`/`dailyMaxLossAmount` locks (plus optional `TW_*` env overrides) and USD high-impact news windows (20m before / 10m after) from public ForexFactory JSON. `flipAi.ts` runs Grok (`XAI_API_KEY` -> `grok-4`) or configured OpenRouter models every 90s in background with Zod `FlipAiVerdictSchema`; cache-only arming veto for confident chop/news/exhaustion; never awaited in order path, never touches SL/lot/open trades.
- Verified on Tickwire sandbox (API): BUY/SELL STOP wrappers place/modify/cancel, SL above market below pending openPrice accepted, Stop leaves 0 pending orders, preflight lot/orders rejections plain. Real tick backtest (`scripts/backtest-flip.ts`, `docs/FLIP_TICK_BACKTEST.md`) on Dec 3–23 2026 Dukascopy XAUUSD ticks with costs and 550ms delay: all variants net-negative after costs; filters cut trade count/loss speed vs no filter; 3% daily loss lock prevented $1,000 margin stop-outs. Owner's RoboForex ECN demo not yet tested (needs new env keys).
