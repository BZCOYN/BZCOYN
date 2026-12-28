# Testing and Deployment

## Commands verified without external services
- `npx tsc -b` — strict TypeScript.
- `npx vitest run tests/risk.test.ts tests/policy.test.ts` — 17 unit tests: risk caps, SL, live switch, stale quote/news, AI optional independence, custom target without max, lock persistence, Johannesburg reset/reconciliation, currency mismatch, profit-only pyramiding, margin caps, regime schema expiry and p50/p95.
- `npm run build` — client, server and worker production bundles.

`tests/api-integration.test.ts` runs the Hono app with mock broker/AI HTTP servers against a **real isolated test MySQL database** (`DATABASE_URL`). It cleans test rows; never point it at a production database.

## Browser checks
Test desktop 1440×900 and mobile 390×844: zero uncaught page errors and no horizontal overflow. Verify model chips don't overlap Starting heading, Connect CTA/Skip are reachable on first mobile screen, Demo view shows `—` and disables order actions, and `/admin` has no public link.

## Deployment
Use Node 20+ on an always-on host/container. Set server secrets and `DATABASE_URL`, run `npm install && npm run build`, start with `npm start`. For a separate 24/7 worker run `npm run worker` on an always-on service and set `DISABLE_WEB_SCHEDULER=1` on the web server. Never run two schedulers on the same accounts. Roll back to the previous Git commit/container image if health or smoke checks fail.

## Gates before real money
1. Connections test all green; verify OpenRouter models with Test and Benchmark and confirm free/paid labels.
2. Connect a broker **demo** account, open 0.01 lot with SL, verify exact position and SL/TP in official MT5, close it, compare net after costs and Disconnect.
3. Verify target/loss lock persistence across restart and day rollover. Keep live trading OFF.
4. Use realistic backtest costs (spread, commission, swap/funding, slippage and out-of-sample data) and run **at least 30 days demo forward testing** before considering live funds. Never infer profitability from promo videos or backtests.
