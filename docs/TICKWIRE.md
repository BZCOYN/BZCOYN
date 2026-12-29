# Tickwire integration (demo only)

Source of truth: https://tickwire.io/docs/ and https://tickwire.io/openapi.json.

## Code
- `api/bzcoyn/tickwire.ts` — REST client (`X-API-Key`), symbol allow-list, webhook HMAC verification, event de-duplication.
- `api/bzcoyn/tickwireTrading.ts` — demo verification, market data, order/SL/TP/close, status monitor, webhook handler.
- `api/routes/tickwire.ts` — HTTP routes. `api/boot.ts` mounts them and the webhook.
- `tests/tickwire.test.ts` — signature, replay, duplicate and symbol tests.

## Endpoints used (all under `/users/current/accounts/{TICKWIRE_ACCOUNT_ID}`)
`GET /` · `GET /account-information` · `GET /health` · `GET /symbols` · `GET /symbols/{s}/current-price` · `GET /symbols/{s}/specification` · `GET /historical-market-data/symbols/{s}/timeframes/{tf}/candles` · `GET /positions` · `GET /history-deals/time/{start}/{end}` · `POST /calculate-margin` · `POST /trade` (with `Idempotency-Key`).

## Safety rules (code-enforced, no override)
1. Orders are sent only when the terminal reports `type = ACCOUNT_TRADE_MODE_DEMO`, the login equals `TICKWIRE_EXPECTED_LOGIN`, the server equals `TICKWIRE_EXPECTED_SERVER`, the terminal is CONNECTED, trading is allowed and it is not an investor login. There is no live-money switch.
2. Desk robot auto-trades **XAUUSD, BTCUSD and USDJPY** only (broker suffixes resolved automatically, e.g. JustMarkets `XAUUSD.m`, `BTCUSD.m`, `USDJPY.m`; `resolveAllowed` always permits these three Eagle bases when the broker lists them, even if `TICKWIRE_SYMBOLS` omits USDJPY). Legacy US100/US30/US500 positions remain visible/closeable but are never auto-opened.
3. Every new order goes through `evaluateRiskGate` with hard robot overrides: 0.01 lot cap, 1 position per symbol / 2 total, daily trade cap 16, daily loss 3% + latched KV lock, `skipNews: true` (high-impact calendar cached from ForexFactory feed, fail-safe block if unavailable), spread, stale quote, margin, aggregate SL risk ≤3%, mandatory SL and TP. Missing data (deals, margin, tick value) blocks robot orders.
4. Stop loss is mandatory on open and modify; it can be moved but never removed.
5. Each order carries an `Idempotency-Key`; repeating the key returns the first result without re-sending.

## Routes
- `GET /api/tickwire/health` — public, secret-free: which variables are set, key type, API reachable, account connected/demo/login/server match.
- Website: `/` is the access-code bot desk (`src/pages/UserApp.tsx` + `src/sections/TickwirePanel.tsx`). It never asks for MT5 login/password/server and never uses fxapis.
- Admin only (owner session + CSRF header): `POST /api/tickwire/ai/analyze` (AI market read, advice only), `GET /api/tickwire/status`, `GET /api/tickwire/market`, `GET /api/tickwire/candles?symbol=XAUUSD&timeframe=1m`, `GET /api/tickwire/positions`, `POST /api/tickwire/orders/market`, `POST /api/tickwire/positions/modify`, `POST /api/tickwire/positions/close`.

## Desk routes (`/api/desk/*`) and performance
- Public (rate-limited): `POST /api/desk/unlock {code}` (uses `ADMIN_ACCESS_CODE`, or optional `DESK_ACCESS_CODE` override), `GET /api/desk/session`, `POST /api/desk/lock`. `GET /api/desk/session` is instant (no broker calls).
- Guarded by 90-day desk cookie or `x-bzcoyn-desk-token` header: `GET /api/desk/state`, `POST /api/desk/bot/start`, `POST /api/desk/bot/stop`, `POST /api/desk/bot/target`, `POST /api/desk/bot/reset`, `POST /api/desk/positions/close`, `POST /api/desk/backtest` (real broker-candle Eagle Way simulation).
- Preview-only endpoints (work **only** when `TICKWIRE_API_KEY`/`TICKWIRE_ACCOUNT_ID` are NOT set on the server; `/preview` returns 403 on any linked-broker deployment): `GET /api/desk/session` returns `previewAvailable: true`, and `POST /api/desk/preview` issues a session for the read-only preview desk (all broker figures show `—`, Start disabled).
- `GET /api/desk/state` returns account figures, positions, BOTH market scan pairs (XAUUSD + BTCUSD), real closed-deal stats (trades today / win rate), and robot state in ONE request. It uses stale-while-revalidate caching (2.5s TTL) so warm responses take milliseconds instead of chaining broker calls.
- Broker read caches + single-flight dedupe: demo verification 10s, positions 2.5s, quotes 2.5s, specs 5m, today's deals 15s, closed candles 20s. `setKv` is memory-first with a 60s DB circuit breaker so an unreachable MySQL/TiDB never blocks Start, Close, or orders. HTML `/sw.js` and `/manifest.webmanifest` are served `no-cache`/`no-store` so deploys load without manual cache clearing.
- Old `/api/tickwire/*` admin routes remain available; the home desk does not call them or public `/api/tickwire/health`.

## Webhook
Register `https://<your-domain>/hooks/tickwire` (or your `TICKWIRE_WEBHOOK_PATH`) with `POST https://api.tickwire.io/v1/webhooks`; store the returned secret as `TICKWIRE_WEBHOOK_SECRET`.
The receiver verifies `HMAC-SHA256(secret, "{X-Tickwire-Timestamp}.{raw body}")` against every entry in `X-Tickwire-Signatures` (constant-time), rejects timestamps older than 300 s, de-duplicates on `X-Tickwire-Event-Id` (memory + `bzcoyn_kv`), and answers 2xx quickly.

## Verified
Tested end-to-end against the Tickwire sandbox (Tickwire-Sandbox, login 1000): status, quotes, candles, risk rejections, BUY 0.01 XAUUSD with SL/TP, idempotent repeat, SL/TP modify, close, and signed/duplicate/forged/stale webhooks. BTCUSD is not listed in the sandbox, so BTCUSD execution is only verifiable on a real demo account.
