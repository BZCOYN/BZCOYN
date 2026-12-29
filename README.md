# BZCOYN (Busy Coin)

Clean 3D Eagle Way MT5 **scalping** robot desk for **XAUUSD, BTCUSD and USDJPY** on a verified demo account via [Tickwire](https://tickwire.io) (legacy fxapis admin modules remain server-side only). Pure code rules from Bacardi Fx's PDF and walkthrough videos: D1/H4/H1 sensitivity rectangles, M15/M5 zone map, M1 two-candle close confirmation, SL beyond zone, TP 1.5R capped before the next rectangle, 0.01 lot ceiling, one position per pair, high-impact news guard and a latched 3% daily loss lock. Black + phosphor green UI with interactive Three.js zone visualizer and broker-candle backtest.

> Hosted LLM APIs + retail MT5 execution are automated intraday trading, **not institutional HFT**. AI never sits in the tick/order path and is optional: AI outage or budget exhaustion does not stop deterministic strategy or risk controls.

## Documentation (authoritative by area)
- [`docs/TRADING_RULES.md`](docs/TRADING_RULES.md) — **authoritative Eagle Way scalping rules**
- [`docs/VIDEO_STRATEGY_REVIEW.md`](docs/VIDEO_STRATEGY_REVIEW.md) — timestamped review of all 7 Drive videos + PDF cross-check
- [`docs/TICKWIRE.md`](docs/TICKWIRE.md) — Tickwire bridge, desk routes and safety gates
- [`docs/PROJECT_OVERVIEW.md`](docs/PROJECT_OVERVIEW.md) — architecture and modules
- [`docs/TRADING_RULES.md`](docs/TRADING_RULES.md) — deterministic entry/exit rules
- [`docs/RISK_MANAGEMENT.md`](docs/RISK_MANAGEMENT.md) — risk gate, margin, profit-only pyramiding
- [`docs/AI_MODELS_AND_ROUTING.md`](docs/AI_MODELS_AND_ROUTING.md) — OpenRouter/Grok IDs, prices and budget
- [`docs/DAILY_TARGET_AND_LOCK.md`](docs/DAILY_TARGET_AND_LOCK.md) — custom currency-aware target and persistent locks
- [`docs/API_AND_SECRETS.md`](docs/API_AND_SECRETS.md) — environment variable names and secret handling
- [`docs/TESTING_AND_DEPLOYMENT.md`](docs/TESTING_AND_DEPLOYMENT.md) — tests, worker setup and demo testing gate
- [`docs/REFERENCE_BOT_WORKFLOW.md`](docs/REFERENCE_BOT_WORKFLOW.md) — observed review of the 4 reference Drive videos

Rules for AI builders are in `AGENTS.md`; verified results/pending work are in `HANDOVER.md`. Markdown never executes trades or enforces risk — server code does.

## Run locally
Requires Node 20+ and MySQL/TiDB `DATABASE_URL`.

```bash
cp .env.example .env   # fill server secrets; never commit .env
npm install            # typescript-eslint pinned to working 8.46.4
npm run check
npx vitest run tests/risk.test.ts tests/policy.test.ts
npm run build
npm start
```

## Owner setup (home Eagle Way desk on Render)
1. In Render environment secrets, set `TICKWIRE_API_KEY` (market reads; `tw_ro_` works), `TICKWIRE_TRADING_API_KEY` (`tw_live_` trading key), `TICKWIRE_ACCOUNT_ID`, `TICKWIRE_EXPECTED_LOGIN`, `TICKWIRE_EXPECTED_SERVER` (JustMarkets demo), `ADMIN_ACCESS_CODE`, and a strong `SESSION_SECRET`. `DATABASE_URL` (MySQL/TiDB) persists locks and KV across restarts; without it the server uses memory-first fallback and restarts reset non-persistent state (safety loss locks also recompute from broker equity/deals on tick).
2. Deploy `npm run build && npm start` (or Docker). `/` asks **only** for the access code. The Tickwire demo account is verified server-side — no MT5 login form on `/`.
3. Press **Start robot** explicitly. Defaults: pairs `XAUUSD` + `BTCUSD` (USDJPY selectable), hard `0.01` lot cap, 1 position per pair, 3% latched daily loss lock, high-impact news guard, 40m max scalp hold. Refresh never auto-starts a stopped bot.
4. Use **Backtest on broker candles** on the desk to simulate Eagle Way on real Tickwire M1/M5/H1 history with spread costs before forward-testing live. Live-money trading is impossible through Tickwire (`ACCOUNT_TRADE_MODE_DEMO` enforced).

## Background loop / closed phone
Server loop runs every few seconds while server process runs. For guaranteed 24/7 operation on sleeping/serverless hosting run `npm run build && npm run worker` on an always-on host and set `DISABLE_WEB_SCHEDULER=1` on the web service. Never run two loops on the same accounts.

## Honest status
Real broker execution and live model inference require your server keys and MT5 demo login. Default live trading is OFF. Eagle Way rules are coded deterministically and unit-tested, but are unproven for live profitability; forward-test on demo (recommended 30 days) before risking real funds. Tickwire bridge remains demo-only.
