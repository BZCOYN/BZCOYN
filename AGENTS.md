# AGENTS.md — BZCOYN (Busy Coin) Rules & Architecture

Read this file before changing anything in this repository. The owner's build brief (version 28 December 2026) is the source of truth. **Honesty and safety override visual similarity to older promo videos.**

## 1. Non-negotiable product rules

- **Branding**: Full black `#000000` background, white text, blue `#1E7BFF` for buttons and highlights. Use the supplied BZCOYN logo. Keep copy short. Clean 3D depth, soft blue glow, layered panels, slowly turning 3D BZCOYN coin on the first screen; fast on a phone.
- **No login, no sign-up, no payments**: Never add a public login, registration, subscription, pricing or payment wall. No 4-digit PIN screen.
- **First screen = Connect broker**: MT5 account number (digits only), trading password (explicitly NOT investor password), broker server with live server search (`GET /v1/brokers/servers?q=`) plus free-typed exact server allowed. Include **Back** and **Skip to look around** (clearly labelled demo view with **no orders** and `—` for unreported figures).
- **Status values are ONLY**: `Connecting`, `Connected`, `Disconnected`, `Error`. Never show `Connected` from a filled form — only from verified broker lifecycle state (`ready`/`executing`) plus non-null balance/equity. Errors and needs-attention states show plainly as `Error` with plain-language reason.
- **Starting checklist**: 5 steps — server, account & balance, market data, AI ready, engine online. A step ticks ONLY when its real server-side check succeeded. AI ready requires the model to exist in the API key's live model list AND pass a real minimal test call (cached max 10 minutes). Show errors plainly with Retry and Fix password/server.
- **Live view**: symbol, BUY/SELL, lot size, profit/loss, status, enabled AI model logos (official provider logos), Start, Stop, Close all, Disconnect. Also manual demo order ticket (mandatory SL, idempotency key) so the owner can execute and close a real demo order and verify it in MT5. Show only real broker values; render `—` for null/unavailable values. Never show invented trades, prices, profits or a fake live win-rate tile.
- **Closed results**: calculated from broker deals (`profit + commission + fee + swap`). Spread is already embedded in MT5 execution prices. Never estimate or fabricate commission.
- **Multi-account**: Supports multiple connected accounts (brief target: 3 accounts — 2 live + 1 demo on fxapis Pro, or demo accounts on free trial). Each browser session sees only accounts linked to its signed HttpOnly session cookie. Admin sees a basic read-only list. Each account keeps its own results.

## 2. Secrets & credential handling (CRITICAL)

- Server-only env vars: `FXAPIS_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_ACCESS_CODE`, `SESSION_SECRET`, `DATABASE_URL`.
- MT5 login/password/server are NEVER written to `.env`. Each person types them on the website.
- MT5 password is posted over HTTPS to `POST /api/broker/connect` (or `/api/broker/password` to correct it) and sent straight from the server to fxapis in the same request. **Never store the password in DB, localStorage, memory caches across requests, audit logs, error messages or Git.** Only the fxapis account UUID is stored.
- Never retry `POST /v1/accounts` from a background job (would require storing the password).
- `.env` is gitignored. Never commit real keys or access codes.
- Database tables use `bzcoyn_` prefixes on MySQL/TiDB. **Do not drop, alter or wipe existing user tables.** Supabase must never be modified without explicit owner approval.

## 3. Robot engine rules

- **Architecture**: Code does the fast work every `ENGINE_TICK_MS` (default 5000ms, min 3000ms). Models run **only when code finds a setup** — never on every price tick or quote poll.
- **Inputs to AI**: Numbers only (recent M1/M5 OHLC arrays, EMA20/50/200, ATR14, spread points, open positions) — never screenshots. Zod-validated fixed JSON output.
- **Two-step AI**: Primary (direction) proposes `buy|sell|none`. Reviewer (Gemini) is called **only when a setup/candidate exists**. After model latency, re-check fresh quote: cancel if price moved > 0.5 × stop distance or past SL. Then the **code risk gate** runs last. AI can never override the risk gate.
- **Risk defaults (editable in Admin)**: 0.01 lot, hard max lot cap, max 3 open positions, max 1 per symbol, stop loss mandatory on every order, max 40 new trades/day, stop new trades for the day at 3% equity loss, skip wide spreads (default >35 points), skip high-impact news (MarketLabs `/v1/marketlabs/events`; fail-safe blocks engine entries if calendar is unavailable while enabled). No martingale, no grid. Commission-per-lot default `0` until owner enters broker's rate (never invent).
- **Placeholder rules (unproven — label as such)**: M5 trend EMA50 vs EMA200; M1 pullback to EMA20; SL 1.5× ATR; TP 1.5× SL distance; close after 15 minutes (robot-managed positions only, tracked via `managedPositionIds` — never time-close unrelated manual trades on the account).
- **Failure behavior**: If AI or data fails, open NO new trades, show error in UI, and keep stop losses at the broker. SL/TP are sent on every opening market order (`Idempotency-Key` header on all order/close calls).
- **Unresolved orders**: On `ORDER_UNRESOLVED` or ambiguous 5xx (not `SEND_FAILED`), never auto-resend with a new key; record `unknown`, surface warning, call `/reconcile`, and re-check positions before any action.
- **Live trading**: `environment === "demo"` from fxapis is the only non-live classification (null/unknown treated as live). Live/unknown orders require Admin live-trading switch ON (seeded from `LIVE_TRADING_ENABLED=false`, persisted in DB) AND confirmation. Turning live ON in Admin requires typing `ENABLE LIVE TRADING`.
- **Disconnect**: Calls `POST /v1/accounts/{id}/disconnect` at fxapis (erases stored password, leaves account history and open positions at broker). UI warns about open positions and never claims positions closed unless broker confirmed closes.
- **Closed-phone operation**: Web process runs an in-process loop every few seconds (`startBackgroundLoop()` in `api/boot.ts`), so closing the phone leaves it running while the web server process runs. For guaranteed 24/7 independent of web host sleep/restarts, run the included **separate worker** (`npm run build && npm run worker` → `dist/worker.js`). When an external worker is running, set `DISABLE_WEB_SCHEDULER=1` on the web service so only ONE loop process operates on an account at a time.

## 4. Admin rules (`/admin`)

- No public link to `/admin` from user pages. Protected by `ADMIN_ACCESS_CODE` verified on the server only, with constant-time comparison and max **5 wrong attempts per 15 minutes per IP** (6th returns 429 with `retryAfterSec`).
- Admin cookie is HMAC-signed, HttpOnly, SameSite=Lax (8h). Separate from visitor cookie. Mutating API routes require `x-bzcoyn-request: 1` header (CSRF guard) in addition to cookies.
- **Models**: Add, enable/disable, choose primary and reviewer **only in Admin**. Active model cards list ONLY models verified on the provider's live model list for the configured API key (OpenAI `GET /v1/models`; Gemini `GET /v1beta/models` via `x-goog-api-key` header — never in URL). Configured models not usable by the key are shown only as hidden/unavailable explanations. Each model has a real **Test** button. Track daily AI cost in USD from token usage × editable per-1M prices and enforce editable daily cap.
- **Trading settings**: symbols (exact broker names, e.g. `XAUUSDm`), lot, limits, strategy rules, live switch OFF by default.
- **Connections**: Test fxapis, MySQL database, OpenAI, Gemini, and read-only Supabase reachability.
- **Members**: Basic list of connected accounts and their separate broker figures.
- **Emergency stop**: Always visible in Admin header. Engaging sets an immediate in-memory flag (works even before DB write completes) plus persistent DB flag, stops all engines and (optionally, default on) sends close orders for all open positions. Release never auto-restarts engines. It must always work without AI keys.

## 5. Code map

- `contracts/bzcoyn.ts` — shared DTO types.
- `db/schema.ts` — Drizzle MySQL tables (`bzcoyn_*`); `api/bzcoyn/store.ts` contains idempotent `CREATE TABLE IF NOT EXISTS` bootstrap + default seed so fresh deployments self-initialize without destructive steps.
- `api/bzcoyn/fxapis.ts` — typed fxapis REST client (`https://api.fxapis.com/v1`), timeouts and safe error codes; never logs request bodies.
- `api/bzcoyn/indicators.ts` — EMA, Wilder ATR, setup detector, deterministic backtest (SL/TP/spread/commission, stop-first assumption).
- `api/bzcoyn/risk.ts` — pure `evaluateRiskGate` and high-impact news window.
- `api/bzcoyn/ai.ts` — OpenAI Responses (with chat/completions fallback) & Gemini `generateContent` clients, live model lists, token cost logging, daily budget check.
- `api/bzcoyn/engine.ts` — checklist, status derivation, risk-gated tick loop, order placement, time exits, emergency stop, history, backtest.
- `api/bzcoyn/auth.ts` — signed cookies, rate limits, CSRF guard.
- `api/routes/broker.ts`, `api/routes/admin.ts` — REST routes registered in `api/boot.ts` **above** the `/api/*` 404 catch-all.
- `worker/index.ts` — standalone worker entry (bundled to `dist/worker.js`).
- `src/sections/ConnectScreen.tsx`, `StartingScreen.tsx`, `LiveDashboard.tsx`, `src/pages/Admin.tsx` — user flow and owner Admin.

## 6. Required checks before delivery

- `npm run check` (TypeScript), `npm test` (unit + integration tests with local mock HTTP servers — always clean test rows afterward), `npm run build`.
- Browser verification on desktop and 390px mobile: zero console errors, zero 404s on happy-path flows, no horizontal overflow.
- Never claim real MT5 execution was tested unless it actually ran against a real broker demo account via the owner's fxapis key. Label mock/sandbox evidence honestly in `HANDOVER.md`.
