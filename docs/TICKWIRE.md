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
2. Only XAUUSD and BTCUSD (broker suffixes are resolved automatically from the account's own symbol list, e.g. JustMarkets `XAUUSD.m` / `BTCUSD.m`; the integration is not tied to any broker).
3. Every new order goes through the existing `evaluateRiskGate` (lot cap, one position per symbol, daily trade/loss caps, spread, stale quote, margin, basket risk, emergency stop, mandatory SL on the correct side). Missing data (deals, margin, tick value) blocks the order.
4. Stop loss is mandatory on open and modify; it can be moved but never removed.
5. Each order carries an `Idempotency-Key`; repeating the key returns the first result without re-sending.

## Routes
- `GET /api/tickwire/health` — public, secret-free: which variables are set, key type, API reachable, account connected/demo/login/server match.
- Website: the connect card shows `src/sections/TickwirePanel.tsx` when the Tickwire account is connected.
- Admin only (owner session + CSRF header): `POST /api/tickwire/ai/analyze` (AI market read, advice only), `GET /api/tickwire/status`, `GET /api/tickwire/market`, `GET /api/tickwire/candles?symbol=XAUUSD&timeframe=1m`, `GET /api/tickwire/positions`, `POST /api/tickwire/orders/market`, `POST /api/tickwire/positions/modify`, `POST /api/tickwire/positions/close`.

## Webhook
Register `https://<your-domain>/hooks/tickwire` (or your `TICKWIRE_WEBHOOK_PATH`) with `POST https://api.tickwire.io/v1/webhooks`; store the returned secret as `TICKWIRE_WEBHOOK_SECRET`.
The receiver verifies `HMAC-SHA256(secret, "{X-Tickwire-Timestamp}.{raw body}")` against every entry in `X-Tickwire-Signatures` (constant-time), rejects timestamps older than 300 s, de-duplicates on `X-Tickwire-Event-Id` (memory + `bzcoyn_kv`), and answers 2xx quickly.

## Verified
Tested end-to-end against the Tickwire sandbox (Tickwire-Sandbox, login 1000): status, quotes, candles, risk rejections, BUY 0.01 XAUUSD with SL/TP, idempotent repeat, SL/TP modify, close, and signed/duplicate/forged/stale webhooks. BTCUSD is not listed in the sandbox, so BTCUSD execution is only verifiable on a real demo account.
