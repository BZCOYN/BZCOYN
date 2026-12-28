# HANDOVER.md — BZCOYN Build Report (28 December 2026)

## What was researched before building

- **GitHub**: `https://github.com/BZCOYN/BZCOYN` existed with only the default profile README on initial commit. Built clean from scratch (not copied from any old bot repo).
- **Google Drive videos**: all **15** videos downloaded and reviewed (contact sheets at 12 evenly spaced timestamps per video plus audio transcription). The recurring sequence is: HF AI Bot header → Connect MT5 (login/password/server) → 5-line Starting checklist → live summary/trades view → switch to official MetaTrader 5 app to verify positions and balance/history → back / disconnect. Followed that order with the brief's overrides (no login/PIN/payment, no invented trades or win rate, BZCOYN branding, only selected OpenAI/Gemini official logos).
- **Reference site** (`terafx.club`) reachable; used for layout depth cues only. Brief text wins over every video example.
- **fxapis docs & OpenAPI**: fetched `https://api.fxapis.com/openapi.json` (104 paths) plus official markdown guides for account connection, lifecycle (`warm`, `/status` polling, needs-attention states), trading errors (`SEND_FAILED`, `ORDER_REJECTED`, `NO_PRICE`, `ORDER_UNRESOLVED`), `Idempotency-Key` semantics, `/v1/brokers/servers` search, MarketLabs `/v1/marketlabs/events`, and `disconnect` credential erasure.
- **Model IDs**: `gpt-6-luna`, `gpt-6.2-sol`, `gemini-4-hydrogen` confirmed to exist in current provider documentation. Runtime availability is still verified live against each configured API key — never assumed from a static list.

## What works (verified)

### Automated verification (all passing at handover)

1. **TypeScript**: `npm run check` passes with zero errors across `src`, `api`, `contracts`, `db`, `worker`.
2. **Production build**: `npm run build` outputs `dist/public/index.html`, `dist/boot.js`, and `dist/worker.js`. Bundle cold-start self-check: copied `dist/` + `package.json` to a folder **without `node_modules`** and ran `NODE_ENV=production node dist/boot.js` — `/` and `/api/broker/session` both returned HTTP 200.
3. **Vitest — 15/15 tests passing**:
   - 8 unit tests: EMA/ATR math, risk gate (lot cap, position limits, 1/symbol, 40/day, SL mandatory, 3% daily loss, stale/wide spread, live switch gate, emergency stop, news fail-safe for engine vs manual), non-zero-trade backtest on historical bars with separate M5 warmup and spread + commission deduction.
   - 7 HTTP integration tests running the real Hono app and real MySQL database against local mock HTTP servers for fxapis/OpenAI/Gemini:
     - CSRF header required on POST; login digits validation.
     - Password posted server-to-server to fxapis and **never** stored in DB rows.
     - Form submission leaves status `Connecting` (not `Connected`); session A cannot read session B's account (403).
     - Checklist ticks only after mock lifecycle becomes `ready` and real mock AI HTTP test calls succeed; engine makes **zero** model calls per tick when no setup exists.
     - Market order sent with SL and `Idempotency-Key`; replaying the same idempotency key does **not** send a second broker order; lot limit blocks oversized order before broker call; closing produces deal-based net after commission (e.g. `12.50 − 0.35 = 12.15`); backtest endpoint returns real candle count and finite net points.
     - Admin 5 wrong codes → 401, 6th → 429 locked even with correct code; non-admin blocked from `/api/admin/overview`; model add verified against live list; Test model records cost; live switch requires `ENABLE LIVE TRADING`; emergency stop blocks orders; Disconnect calls fxapis `disconnect` and password removed at broker.
   - All test rows are cleaned up and default settings/model roles restored after tests.

4. **Real-browser verification (Chromium via Playwright, desktop 1440×900 and mobile 390×844)**:
   - 19 screenshots captured covering Connect + server search dropdown, Starting checklist (real pending steps), Live Connected view, order confirmation modal, open position with SL/TP, closed results after commission (`+0.33` net from `0.68` gross and `-0.35` commission in sandbox), backtest panel, disconnect modal, Admin gate, Admin Models + real Test result, Trading settings, Live switch confirmation modal, Connections tests (OK badges), Emergency stop active state, Members list, mobile Connect, mobile Demo View, mobile Admin gate.
   - Final run recorded **0 console errors, 0 uncaught page errors, 0 HTTP 4xx/5xx responses**, and **no horizontal overflow at 390px** (measured `scrollWidth === innerWidth === 390`).
   - Verified WebGL 3D coin actually rendered (canvas present, turning coin screenshot visually inspected) and non-WebGL path has CSS 3D fallback + pre-flight check.
   - Verified via API in the browser run that Disconnect erased the password on the broker side and returned to Connect view.
   - Browser run also verified live view Start/Stop, Close position, Backtest run, Admin Test model, emergency stop engage/release against a **local sandbox mock broker**.

> **Important honesty note about screenshots/tests:** Because `FXAPIS_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` and broker demo credentials were **not provided in this environment**, browser end-to-end broker execution was verified against a **local mock fxapis HTTP server** (labelled sandbox). No real MT5 money or real MT5 demo order was placed, and no real OpenAI/Gemini billable inference call was made during verification.

## What is NOT yet tested / pending owner action

1. **Real broker execution via your fxapis account**: needs `FXAPIS_API_KEY` in server secrets plus a broker demo MT5 login/trading password/server typed on the Connect screen. You must then run the brief's "Done means" test: connect demo → pass checklist → place manual demo order → verify position and SL/TP in MT5 → close → compare deal net → disconnect. Live accounts additionally need fxapis Pro plan (or trial demo limits) and Admin live switch + confirmation.
2. **Real AI provider calls**: need `OPENAI_API_KEY` and `GEMINI_API_KEY`. Until keys are set, Admin's verified-active model list is empty by design and the checklist's **AI ready** step fails plainly (robot opens no automatic trades). Seed model IDs must appear in your keys' live model lists; if your project has a different model ID available, add it in Admin from the live list.
3. **`ADMIN_ACCESS_CODE` / `SESSION_SECRET`**: must be set in server secrets before using `/admin` or persistent sessions on a published deployment. Without `ADMIN_ACCESS_CODE` the gate tells you plainly it is unset (never falls back to a public default code).
4. **Supabase**: not connected and **not modified** (no credentials supplied; brief forbids changing it without asking). App persists to MySQL/TiDB `bzcoyn_*` tables on `DATABASE_URL`. If you prefer persistence in your existing Supabase Postgres project, confirm that and provide the URL/keys + approval for new `bzcoyn_*` tables; schema/port work is needed because current Drizzle tables are MySQL dialect.
5. **24/7 worker hosting**: in-process loop runs whenever the web server process runs. For hosting that sleeps when idle (or serverless scale-to-zero), deploy the included `worker` (`npm run build && npm run worker`) on an always-on host and set `DISABLE_WEB_SCHEDULER=1` on the web service. Never run two scheduler processes on the same accounts.
6. **Rate-limit storage scope**: admin lockout and connect throttles are per-server-process in-memory maps (sufficient for one web instance; use shared Redis/DB counters if horizontally scaling multiple web replicas).
7. **News protection on fxapis free plan**: MarketLabs economic calendar may require a plan tier. When `skipNews` is on and calendar fetch fails, automatic entries fail-safe (stay paused with a clear reason); manual tickets with SL remain usable.

## Setup checklist for owner (5 minutes)

1. In hosting/server secrets set `FXAPIS_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ADMIN_ACCESS_CODE` (long random), `SESSION_SECRET` (32+ random chars). Keep `LIVE_TRADING_ENABLED=false`.
2. Open `/admin` directly (no public link exists), unlock, run **Connections** tests until fxapis, Database, OpenAI and Gemini are `OK`.
3. In **Models**, click **Load live openai model list** / **gemini model list** if your account uses different model IDs; ensure one enabled **Primary** and one **Reviewer**, click **Test model** on each, set **Daily cap (USD)**.
4. In **Trading settings**, set exact broker symbol names for your broker (e.g. `XAUUSDm` if applicable), review 0.01 lot / 3 positions / 1 per symbol / 40 per day / 3% daily loss / spread and news filters. Keep live trading **OFF**.
5. On `/`, connect a **broker demo** account (MT5 account number, trading password, exact server). Verify checklist ticks, place a 0.01 lot test order, check MT5 mobile app shows it with SL, close it, check Closed results, then Disconnect.

## Useful API routes (all under `/api`)

- Broker: `GET /api/broker/session`, `GET /api/broker/servers?q=`, `POST /api/broker/connect`, `GET /api/broker/live?accountId=`, `POST /api/broker/checklist`, `POST /api/broker/password`, `POST /api/broker/engine`, `POST /api/broker/orders/market`, `POST /api/broker/positions/close`, `POST /api/broker/positions/close-all`, `POST /api/broker/disconnect`, `GET /api/broker/history`, `POST /api/broker/backtest`.
- Admin: `POST /api/admin/unlock`, `GET /api/admin/session`, `POST /api/admin/logout`, `GET /api/admin/overview`, `GET /api/admin/live-models`, `POST /api/admin/models`, `PATCH/DELETE /api/admin/models/:id`, `POST /api/admin/models/test`, `POST /api/admin/settings`, `POST /api/admin/connections/test`, `POST /api/admin/emergency-stop`.
