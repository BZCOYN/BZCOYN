# HANDOVER — BZCOYN verified status (28 December 2026)

## What works (code complete)
- Clean MT5 Connect with live server search, Back, Skip Demo (`—` values and disabled orders); secure per-visitor sessions; status limited to Connecting/Connected/Disconnected/Error. Password goes server-to-server to fxapis and is not stored.
- Starting checklist verifies server, balance, market data and heartbeat; AI is explicitly optional analyst status and never blocks checklist/trading (manual `forceAi` performs a real model test).
- Live view shows real broker summary, positions (BUY/SELL, lot, SL/TP, P/L), Start/Stop/Close all/Disconnect, manual order ticket with mandatory SL and idempotency key, broker-deal closed results net of commission/swap/fee, backtest button, custom target progress and exact daily lock banners.
- OpenRouter adapter (`/api/v1/models` and `/chat/completions`), live prices/context and FREE vs PAID labels. Admin shortlist: Grok 4.7/4.3, Nemotron 3 Ultra `:free`, GLM 5.3 `:free`, Qwen3.8-27B, Gemini 3.8 Flash, DeepSeek and related candidates, alongside existing OpenAI/Gemini models. Encrypted Admin-saved OpenRouter key (AES-256-GCM with `SESSION_SECRET`) or environment key.
- Identical-prompt benchmarks report p50/p95 latency, successes, schema validity, 429 count, average cost and underlying model(s) for `openrouter/free`. Monthly hard AI cap $0.01–$10 (default $5), daily request cap and token cap. Budget exhaustion stops optional AI only.
- AI removed from order loop; deterministic EMA/ATR + fresh-quote check drives entries. Optional analyst validates `RegimeSchema` on a 0.5–24h schedule.
- Profit-only pyramiding checks, hard lot/position caps, margin/free-margin buffers and aggregate stop-loss risk. Custom daily target has no business maximum, uses broker-detected currency, and locks persist in additive `bzcoyn_kv` with `Africa/Johannesburg` reset and audit-logged `UNLOCK TODAY` override.
- Polished UI: black/deep-blue glow cards, short model badges with FREE tags, non-overlapping Starting badges, mobile overflow fixed, target card on Live. `typescript-eslint` pinned `8.46.4`.
- `AGENTS.md`, `README.md`, `.env.example` and 8 `docs/*.md` files synchronized.

## Verification on a brand-new GitHub clone (`main`)
- Clean `npm install` with no lockfile succeeded using pinned `typescript-eslint@8.46.4`.
- `npx tsc -b` — **pass**.
- `npx vitest run tests/risk.test.ts tests/policy.test.ts` — **15/15 pass** (8 risk/indicator + 7 policy).
- `npm run build` — **pass** (client JS ~445.6 KB minified / ~133.6 KB gzip, plus Three.js chunk; server and worker bundles build).
- Playwright Chromium on this clean clone (standalone frontend with explicitly mocked `/api/*` responses) at 390×844 and 1440×900: `scrollWidth === 390` on Connect, Live and Admin (no horizontal overflow), Connect CTA bottom ~764px (inside 844px), Starting badges do not overlap, zero page errors. Mock screenshots are layout evidence only, not broker results.

## NOT yet run / owner action required
- **No real fxapis order, real MT5 demo execution, real OpenRouter inference or MySQL HTTP integration test was run in this sandbox**: `DATABASE_URL`, `FXAPIS_API_KEY`, OpenRouter/OpenAI/Gemini keys and broker demo credentials were not supplied. `tests/api-integration.test.ts` requires an isolated test MySQL DB.
- Persistence is MySQL/TiDB (`DATABASE_URL`); Supabase is read-only connection-tested and not modified. Migrating to an existing Supabase requires separate approval and schema work.
- Set server secrets, run Connections and real model Test/Benchmark in Admin, then run real broker demo execution: connect → checklist → 0.01 lot with SL → verify in MT5 → close → compare deal net → Disconnect. Keep live trading OFF and forward-test on demo (recommended 30 days) before real funds.

## Reference Drive findings
All 4 videos in folder `1bEnxDKoLJA0FbLyHJ3wd6Qsekce-HN-l` were downloaded and reviewed. They show multiple simultaneous XAUUSDm positions in ZAR accounts, floating P/L swinging negative and positive, and History Profit/Deposit/Commission/Swap. Trigger logic, SL/TP and close rules are not visible. Two videos reference MT4 (fxapis is MT5-only) and expose account passwords in overlays — passwords were not copied and owners should rotate them. Details in `docs/REFERENCE_BOT_WORKFLOW.md`.
