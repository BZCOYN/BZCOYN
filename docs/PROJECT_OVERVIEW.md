# Project Overview

BZCOYN is an automated MT5 scalping/intraday web application for **XAUUSD (Gold)** and **BTCUSD** through `fxapis`, not institutional HFT. Hosted LLM latency and rate limits make cloud models unsuitable for tick-by-tick decisions.

## Architecture
- React/Vite/Tailwind client with Three.js BZCOYN coin and owner-only `/admin`.
- Hono REST routes in `api/routes`, signed HttpOnly session cookies and CSRF header guard.
- Hot path: fxapis quotes/candles → deterministic EMA/ATR signal → fresh quote check → code risk gate (`risk.ts`) → fxapis market order with SL, TP and `Idempotency-Key`.
- Optional AI analyst (`ai.ts`, `backgroundAnalystMaybe` in `engine.ts`) writes Zod-validated regime summaries on a schedule. AI off/outage/quota never blocks trading or risk controls.
- MySQL `bzcoyn_*` tables plus non-destructive `bzcoyn_kv` for extended settings, persistent locks, encrypted secrets, analyst snapshots and benchmark reports.
- Standalone worker `dist/worker.js` supports always-on operation independent of browser/phone.

See sibling docs: `TRADING_RULES.md`, `RISK_MANAGEMENT.md`, `DAILY_TARGET_AND_LOCK.md`, `AI_MODELS_AND_ROUTING.md`, `API_AND_SECRETS.md`, `TESTING_AND_DEPLOYMENT.md`, `REFERENCE_BOT_WORKFLOW.md`.
