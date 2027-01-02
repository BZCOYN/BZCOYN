# BZCOYN (Busy Coin)

Clean MT5 automated scalping/intraday web app for **XAUUSD and BTCUSD**. On the Tickwire desk (`/`), both **Scalping** and **HFT** modes trade a **BUY STOP / SELL STOP stop-and-flip** bracket on demo accounts with trailing SL, two desk inputs (**Lot size** default `0.10`, **Orders** default `1`), automatic broker-suffix detection (incl. `XAUUSD.ecn`), and an optional background Grok/AI advisor that never sits in the order path. Legacy fxapis pages/modules remain in the repo unchanged.

> Hosted LLM APIs + retail MT5 execution are automated intraday trading, **not institutional HFT**. AI never sits in the tick/order path and is optional: AI outage or budget exhaustion does not stop deterministic strategy or risk controls.

## New-account setup & stop-flip docs (start here for Render)
- [`docs/RENDER_ANDROID_GUIDE.md`](docs/RENDER_ANDROID_GUIDE.md) — **plain step-by-step Android guide**: every env var, where to find it, switching accounts on Render, webhook, and troubleshooting table
- [`docs/STOP_FLIP_STRATEGY.md`](docs/STOP_FLIP_STRATEGY.md) — exact stop-flip rules, chosen tuned values, rate limits, Grok advisor rules, prop-firm/demo-only facts and test results
- [`docs/FLIP_TICK_BACKTEST.md`](docs/FLIP_TICK_BACKTEST.md) — tick-level backtest on real XAUUSD ticks (spread, commission, slippage, 550ms order delay) — filter vs no-filter results (honest: all variants lost after costs; filters reduced losses; 3% daily lock prevented $1k blow-ups)

## Documentation (authoritative by area)
- [`docs/PROJECT_OVERVIEW.md`](docs/PROJECT_OVERVIEW.md) — architecture and modules
- [`docs/TRADING_RULES.md`](docs/TRADING_RULES.md) — deterministic entry/exit rules
- [`docs/RISK_MANAGEMENT.md`](docs/RISK_MANAGEMENT.md) — risk gate, margin, profit-only pyramiding
- [`docs/AI_MODELS_AND_ROUTING.md`](docs/AI_MODELS_AND_ROUTING.md) — OpenRouter/Grok IDs, prices and budget
- [`docs/DAILY_TARGET_AND_LOCK.md`](docs/DAILY_TARGET_AND_LOCK.md) — custom currency-aware target and persistent locks
- [`docs/API_AND_SECRETS.md`](docs/API_AND_SECRETS.md) — environment variable names and secret handling
- [`docs/TESTING_AND_DEPLOYMENT.md`](docs/TESTING_AND_DEPLOYMENT.md) — tests, worker setup and demo testing gate
- [`docs/REFERENCE_BOT_WORKFLOW.md`](docs/REFERENCE_BOT_WORKFLOW.md) — observed review of the 4 reference Drive videos
- [`docs/COYN_STRUCTURE_SPEC.md`](docs/COYN_STRUCTURE_SPEC.md) — CP Structure rules
- [`docs/EAGLE_WAY_STRATEGY.md`](docs/EAGLE_WAY_STRATEGY.md) — Eagle Way horizontal levels and chart context
- [`docs/COYN_IMPROVEMENT_PLAN.md`](docs/COYN_IMPROVEMENT_PLAN.md) — inspection, staged plan and chosen defaults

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

## Owner setup
1. Set server secrets: `FXAPIS_API_KEY`, `ADMIN_ACCESS_CODE`, strong random `SESSION_SECRET` (32+ chars), `DATABASE_URL`, and either `OPENROUTER_API_KEY` or save a verified OpenRouter key encrypted via `/admin`. Keep `LIVE_TRADING_ENABLED=false`.
2. Open `/admin` directly (no public link). Test Connections. Review verified OpenRouter candidates, their FREE/PAID labels and prices; run Test and Benchmark. Keep monthly budget $5 (hard range $0.01–$10).
3. Set exact broker symbols (`XAUUSDm` if applicable), custom daily target in the detected broker currency, independent daily max loss, lot/position/margin limits and optional profit-only pyramiding. Live switch stays OFF.
4. Connect a **demo** MT5 account on `/`, pass checklist, open a 0.01-lot order with SL, confirm position/SL/TP in official MT5, close it, compare deal net after costs, and Disconnect.

## Background loop / closed phone
Server loop runs every few seconds while server process runs. For guaranteed 24/7 operation on sleeping/serverless hosting run `npm run build && npm run worker` on an always-on host and set `DISABLE_WEB_SCHEDULER=1` on the web service. Never run two loops on the same accounts.

## Honest status
Real broker execution and live model inference require your server keys and MT5 demo login. Default live trading is OFF. EMA/ATR strategy rules are unproven test rules; 30 days demo forward testing is recommended before considering real funds.
