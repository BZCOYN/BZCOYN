# BZCOYN (Busy Coin)

Clean, new MT5 scalping-robot web interface built around **real broker values only** via [fxapis](https://fxapis.com), with server-side sessions, an owner-only Admin, code-enforced risk limits, and a direction/reviewer AI pair that is called only on candidate setups — never on price ticks.

## What is included

- **Black `#000000` + blue `#1E7BFF` 3D brand UI** with the supplied BZCOYN logo and a lightweight Three.js turning 3D coin (plus a CSS 3D fallback when WebGL is unavailable). Installable PWA (manifest + network-first service worker).
- **User flow (no login, sign-up, PIN or payment buttons)**:
  1. **Connect broker** on the first screen — MT5 account number, trading password (not investor password), broker server with live fxapis server search and free-typed exact names. Back and *Skip (demo view · no orders)*.
  2. **Starting checklist** — 5 real checks: server session, balance & account, broker market data, AI models verified + live-tested, background engine heartbeat. Plain errors, password/server correction, retry.
  3. **Live view** — status strictly `Connecting` / `Connected` / `Disconnected` / `Error`; equity, balance, floating P/L, today's net after costs; Start, Stop, Close all, Disconnect; market scan (real bid/ask/spread); broker positions with SL/TP and single-close; manual order ticket with mandatory SL and idempotency key; closed results after commission/swap/fee; historical backtest on broker candles.
- **Owner-only Admin at `/admin`** — server-verified `ADMIN_ACCESS_CODE`, constant-time compare, 5 wrong attempts per 15 min lockout, HttpOnly admin cookie + CSRF header guard.
  - **Models**: lists only models verified on the provider's live model list for the configured API keys; add/enable/set primary/set reviewer; Test button with latency/token/cost; daily AI spend vs editable daily cap.
  - **Trading settings**: symbols, lot size + hard cap, position/trade limits, daily loss stop, spread cap, ATR SL/TP multiples, time exit, news filter, live-trading switch (OFF by default, requires typing `ENABLE LIVE TRADING`).
  - **Connections**: real tests for fxapis, MySQL database, OpenAI, Gemini, and read-only Supabase reachability; loop heartbeat status.
  - **Members**: read-only list of connected accounts with each account's separate balance/equity/floating P/L.
  - **Emergency stop**: always visible in header; immediate in-memory + persisted halt of all engines, blocks all new orders, optionally closes open positions. Release never auto-restarts engines.

## Stack

React 19 · TypeScript · Vite · Tailwind CSS · Three.js · Hono · Drizzle ORM (MySQL/TiDB) · Vitest · PWA

## Setup

Requirements: Node.js 20+ and a MySQL/TiDB-compatible database (`DATABASE_URL`).

```bash
cp .env.example .env      # fill server secrets — never commit .env
npm install
npm run db:push           # optional (app also runs idempotent CREATE TABLE IF NOT EXISTS on startup)
npm run dev               # http://localhost:3000
```

### Required server environment variables

| Variable | Purpose |
| --- | --- |
| `FXAPIS_API_KEY` | fxapis console API key (Pro plan for 2 live + 1 demo account; trial supports demo accounts). |
| `OPENAI_API_KEY` | Primary direction model API (default seed `gpt-6-luna`, changeable in Admin). |
| `GEMINI_API_KEY` | Reviewer model API (default seed `gemini-4-hydrogen`, changeable in Admin). |
| `ADMIN_ACCESS_CODE` | Long secret code for `/admin`. Without it Admin unlock stays disabled. |
| `SESSION_SECRET` | ≥32-char random string signing visitor/admin cookies. Without it an ephemeral process key is used (sessions reset on restart). |
| `DATABASE_URL` | MySQL/TiDB connection string. The Kimi platform injects its own automatically. |
| `LIVE_TRADING_ENABLED` | Initial seed for live-trading switch (`false` default). Runtime switch lives in DB + Admin confirmation. |

Optional: `PORT` (default 3000), `ENGINE_TICK_MS` (default 5000, minimum 3000).

## Production build & scripts

```bash
npm run check     # strict TypeScript across client, server and worker
npm test          # unit tests + HTTP integration tests (mock fxapis/AI servers; real DB rows cleaned up)
npm run build     # builds dist/public (frontend), dist/boot.js (server), dist/worker.js (worker)
npm start         # NODE_ENV=production node dist/boot.js on port 3000
npm run worker    # runs standalone engine loop from dist/worker.js
npm run db:push   # sync Drizzle schema (never use --force)
npm run db:generate # generate SQL migrations into db/migrations
```

## Running when the phone is closed (worker proposal & setup)

The engine loop runs on the server, not in the browser, so closing a phone does **not** stop it while the server process is alive.

- **Single-container hosting**: web process already runs the loop every `ENGINE_TICK_MS` seconds and writes a DB heartbeat (`__system__`) that drives the checklist's *Engine online* step.
- **Guaranteed 24/7 independent of web host sleep / scaling-to-zero**: run the separate worker service (`dist/worker.js`) on a small always-on host (Railway/Fly/VPS/container) and set `DISABLE_WEB_SCHEDULER=1` on the web service so only one loop process trades at a time. A ready `docker-compose.example.yml` is included. Even if the worker stops, broker-side stop losses and take profits remain active at MT5.

## Supabase policy

Primary persistence uses `bzcoyn_` tables on `DATABASE_URL` (self-bootstrapping, non-destructive). The brief says to use an existing Supabase project *if it fits* and **never change existing Supabase data without permission**. Because no Supabase credentials were supplied and schema changes require approval, this build does **not** create or modify Supabase tables. If `SUPABASE_URL` + key are provided, Admin → Connections tests REST reachability read-only. See `supabase/README.md`.

## Broker symbols & plans

- Brokers name symbols differently (`XAUUSD` vs `XAUUSDm` vs `XAUUSD.a`). Set exact broker symbol names in **Admin → Trading settings**.
- fxapis free trial is generally limited to demo accounts (`DEMO_ONLY`); 2 live + 1 demo needs the Pro plan. Accounts connected once in an fxapis workspace return `ACCOUNT_EXISTS` if re-added elsewhere; use Disconnect to erase credentials first.

## Official AI logos & brand rules

Only OpenAI Blossom (official OpenAI brand pack, white monochrome on black, unaltered clear space) and official Gemini Sparkle (original Google gradient asset) are used. See `CREDITS.md`. Active header logos correspond to the configured primary and reviewer models.

## Important risk note

The EMA/ATR strategy rules are **placeholder test rules, not proven to make money**. Live trading is OFF by default. Test with broker demo accounts first and compare open positions, SL/TP and results against the official MetaTrader 5 app.
