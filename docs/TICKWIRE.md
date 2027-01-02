# Tickwire integration (demo only)

Source of truth: https://tickwire.io/docs/ and https://tickwire.io/openapi.json.

## Code
- `api/bzcoyn/tickwire.ts` — REST client (`X-API-Key`), symbol allow-list, webhook HMAC verification, event de-duplication.
- `api/bzcoyn/tickwireTrading.ts` — demo verification, market data, order/SL/TP/close, status monitor, webhook handler.
- `api/routes/tickwire.ts` — HTTP routes. `api/boot.ts` mounts them and the webhook.
- `tests/tickwire.test.ts` — signature, replay, duplicate and symbol tests.

## Endpoints used (all under `/users/current/accounts/{TICKWIRE_ACCOUNT_ID}`)
`GET /` · `GET /account-information` · `GET /health` · `GET /snapshot` (positions + pending orders + health in one read) · `GET /symbols` · `GET /symbols/{s}/current-price` · `GET /symbols/{s}/current-candles/1m` (forming candle) · `GET /symbols/{s}/specification` · `GET /historical-market-data/symbols/{s}/timeframes/{tf}/candles` · `GET /positions` · `GET /orders` · `GET /history-deals/time/{start}/{end}` · `POST /calculate-margin` · `POST /trade` (with `Idempotency-Key`, including pending `ORDER_TYPE_BUY_STOP`/`ORDER_TYPE_SELL_STOP`, `ORDER_MODIFY` and `ORDER_CANCEL`).

## Safety rules (code-enforced, no override)
1. Orders are sent only when the terminal reports `type = ACCOUNT_TRADE_MODE_DEMO`, the login equals `TICKWIRE_EXPECTED_LOGIN`, the server equals `TICKWIRE_EXPECTED_SERVER`, the terminal is CONNECTED, trading is allowed and it is not an investor login. There is no live-money switch.
2. Only XAUUSD and BTCUSD (broker suffixes are resolved automatically from the account's own symbol list, e.g. `XAUUSD.ecn` on RoboForex ECN, `XAUUSD.m` on JustMarkets, `XAUUSDm`; not tied to any broker).
3. Every new order goes through `evaluateRiskGate` plus flip sizing checks (`checkFlipSizing`). In stop-flip modes lot size and order count come from the two desk inputs (default `0.10` and `1`), validated against broker min/max/step, free-margin buffer and initial-stop margin level — no `0.15` cap and no fixed `0.02` lot. Pending SL is validated relative to pending `openPrice` (`pendingPrice` in risk gate). Daily loss lock (`dailyLossPct`, `dailyMaxLossAmount`) and emergency stop are enforced and cancel bot pending orders.
4. Stop loss is mandatory on open and modify; it can be moved but never removed.
5. Each order carries an `Idempotency-Key`; repeating the key returns the first result without re-sending.

## Routes
- `GET /api/tickwire/health` — public, secret-free: which variables are set, key type, API reachable, account connected/demo/login/server match.
- Website: `/` is the access-code bot desk (`src/pages/UserApp.tsx` + `src/sections/TickwirePanel.tsx`). It never asks for MT5 login/password/server and never uses fxapis. Broker keys come from Render environment variables. The manual key editor is not on the public board. It is available on `/admin` only when `ADMIN_PASSWORD` is set, and saved keys are shown only as the last 4 characters.
- Admin only (owner session + CSRF header): `POST /api/tickwire/ai/analyze` (AI market read, advice only), `GET /api/tickwire/status`, `GET /api/tickwire/market`, `GET /api/tickwire/candles?symbol=XAUUSD&timeframe=1m`, `GET /api/tickwire/positions`, `POST /api/tickwire/orders/market`, `POST /api/tickwire/positions/modify`, `POST /api/tickwire/positions/close`.

## Desk routes (`/api/desk/*`) and performance
- Public (rate-limited): `POST /api/desk/unlock {code}` (uses `ADMIN_ACCESS_CODE`, or optional `DESK_ACCESS_CODE` override), `GET /api/desk/session`, `POST /api/desk/lock`. `GET /api/desk/session` is instant (no broker calls).
- Guarded by 90-day desk cookie or `x-bzcoyn-desk-token` header: `GET /api/desk/state`, `POST /api/desk/bot/start`, `POST /api/desk/bot/stop`, `POST /api/desk/bot/limits`, `POST /api/desk/bot/signal`, `POST /api/desk/bot/emergency` (body must include `confirm: "EMERGENCY"`; stops the robot and cancels pending signals, and does not close trades), `POST /api/desk/positions/close`, `POST /api/desk/positions/close-all`, `POST /api/desk/positions/breakeven`. Daily loss and profit target are dollar amounts, persisted server-side. 0 means off.
- The robot loop retries after a transient Tickwire account or candle failure. Historical candle reads are capped at 4 in flight because Tickwire allows 5. A closed M5 bar that stops advancing is treated as delayed data, not as “waiting for the next close”. After an M5 structure read, a waiting pair may confirm on a closed M1 rejection without waiting for the next M5 close. Order keys are stable per pair, bar and lot so a retry does not open a second copy. The board shows why the robot is idle and when the last scan completed. A Refresh button sits left of Running/Idle and hard-refreshes the full screen. `GET /api/desk/chart` returns real broker candles and structure labels for the selected pair and timeframe. The desk reads market data through `marketFeed.ts`. Tickwire is the current live feed. `BROKER_PROVIDER` can later name any subscribed broker API. Until that adapter is connected, a non-Tickwire provider is reported as unavailable and no prices are invented. Chart candles use native Tickwire `4h`, `1d` and `1w` when those timeframes are requested. The chart draws Eagle Way horizontal levels from repeated H4, daily and weekly touches and body closes.
- `GET /api/desk/state` returns account figures, positions, real closed-deal stats (trades today / win rate), robot state, and a multi-timeframe board for FX Vol 20, FX Vol 60, FlipX 4 and FlipX 5. Each pair shows live bid plus D, H4, H1, M30, M15 and M5 as bullish or bearish from closed Tickwire candles. H4 and D are resampled from 1h; M30 is resampled from 5m. A missing candle read stays blank. The snapshot does not wait on candle reads. It returns the last multi-timeframe board immediately and refreshes candles in the background. A missing candle read stays blank.
- All broker read caches are namespaced by `TICKWIRE_ACCOUNT_ID`, and persisted robot/session/lock keys are scoped by account fingerprint (`tickwireAccountFingerprint`) so switching accounts never inherits old baseline, locks or running state. Broker read caches + single-flight dedupe: demo verification 10s, positions 2.5s, quotes 2.5s, specs 5m, today's deals 15s, closed candles 20s. `setKv` is memory-first with a 60s DB circuit breaker so an unreachable MySQL/TiDB never blocks Start, Close, or orders. HTML `/sw.js` and `/manifest.webmanifest` are served `no-cache`/`no-store` so deploys load without manual cache clearing.
- Old `/api/tickwire/*` admin routes remain available; the home desk does not call them or public `/api/tickwire/health`.

## Webhook
Register `https://<your-domain>/hooks/tickwire` (or your `TICKWIRE_WEBHOOK_PATH`) with `POST https://api.tickwire.io/v1/webhooks`; store the returned secret as `TICKWIRE_WEBHOOK_SECRET`.
The receiver verifies `HMAC-SHA256(secret, "{X-Tickwire-Timestamp}.{raw body}")` against every entry in `X-Tickwire-Signatures` (constant-time), rejects timestamps older than 300 s, de-duplicates on `X-Tickwire-Event-Id` (memory + `bzcoyn_kv`), and answers 2xx quickly.

## Verified
Tested end-to-end against the Tickwire sandbox (Tickwire-Sandbox, login 1000): status, quotes, candles, risk rejections, BUY 0.01 XAUUSD with SL/TP, idempotent repeat, SL/TP modify, close, and signed/duplicate/forged/stale webhooks. BTCUSD is not listed in the sandbox, so BTCUSD execution is only verifiable on a real demo account.
