# HANDOVER — BZCOYN verified status (28 December 2026)

## What works (code complete)
- Clean MT5 Connect with live server search, Back, Skip Demo (`—` values and disabled orders); secure per-visitor sessions; status limited to Connecting/Connected/Disconnected/Error. Password sent server-to-server to fxapis and not stored.
- Starting checklist verifies server, balance, market data and heartbeat; AI is explicitly optional analyst status and never blocks checklist/trading (manual `forceAi` still performs real model test).
- Live view shows real broker summary, positions (BUY/SELL, lot, SL/TP, P/L), Start/Stop/Close all/Disconnect, manual order ticket with mandatory SL and idempotency key, broker-deal closed results net of commission/swap/fee, backtest, custom target progress and exact daily lock banners.
- OpenRouter adapter (`/api/v1/models` and `/chat/completions`), live model prices/context and FREE vs PAID labels. Admin shortlist includes Grok 4.7/4.3, Nemotron 3 Ultra `:free`, GLM 5.3 `:free`, Qwen3.8-27B, Gemini 3.8 Flash, DeepSeek and related candidates, while keeping existing OpenAI/Gemini models. Encrypted Admin-saved OpenRouter key (AES-256-GCM with `SESSION_SECRET`) or environment key.
- Identical-prompt benchmarks report p50/p95 latency, successes, schema validity, 429 count, average cost and underlying model(s) for `openrouter/free`. Monthly hard AI cap $0.01–$10 (default $5), daily request cap and token cap. Budget exhaustion stops optional AI only.
- AI removed from order loop; deterministic EMA/ATR + fresh quote check drives entries. Optional analyst validates `RegimeSchema` and expiry on a 0.5–24h schedule.
- Profit-only pyramiding checks, hard lot/position caps, margin/free-margin buffers and aggregate stop-loss risk. Custom daily target has no business maximum, uses broker-detected currency, and locks persist in additive `bzcoyn_kv` with `Africa/Johannesburg` reset and audit-logged `UNLOCK TODAY` override.
- UI polished toward reference videos: black/deep-blue glow cards, compact model badges with short names and FREE tags, Starting badges stacked cleanly, mobile overflow fixed, target card on Live. `typescript-eslint` pinned `8.46.4` to avoid broken `8.78.0` tarball.
- `AGENTS.md`, `README.md`, `.env.example` and 8 `docs/*.md` files synchronized.

## Automated verification run
- `npx tsc -b` — pass.
- `npx vitest run tests/risk.test.ts tests/policy.test.ts` — **17/17 pass**.
- `npm run build` — pass (client JS bundle reduced to ~449 KB minified before gzip ~134 KB plus Three.js chunk; server and worker bundles build).
- Playwright Chromium frontend with explicitly mocked `/api/*` data at 390×844 and 1440×900 — `scrollWidth === 390` (no horizontal overflow), zero page errors, Starting badges do not overlap, Connect CTA inside 844px viewport. Mock screenshots are layout evidence, not broker results.

## NOT yet run / owner action required
- **No real fxapis order, real MT5 demo execution, real OpenRouter inference or MySQL HTTP integration test was run in this sandbox**: `DATABASE_URL`, `FXAPIS_API_KEY`, OpenRouter/OpenAI/Gemini keys and broker demo credentials were not supplied. `tests/api-integration.test.ts` requires an isolated test MySQL DB.
- Persistence is MySQL/TiDB (`DATABASE_URL`); Supabase is read-only connection-tested and not modified. Migrating to your existing Supabase requires separate approval and schema work.
- Set server secrets, run Connections and real model Test/Benchmark in Admin, and complete the real broker demo test (0.01 lot → verify in MT5 → close → compare deal net → Disconnect). Keep live trading OFF and forward-test on demo (recommended 30 days) before real funds.

## Reference Drive findings
All 4 videos in folder `1bEnxDKoLJA0FbLyHJ3wd6Qsekce-HN-l` were downloaded and reviewed. They show multiple simultaneous XAUUSDm positions in ZAR accounts, floating P/L swinging negative and positive, and History Profit/Deposit/Commission/Swap. Trigger logic, SL/TP rules and close rules are not visible. Two videos reference MT4 (fxapis is MT5-only) and expose account passwords in overlays — passwords were not copied and owners should rotate them. Full notes in `docs/REFERENCE_BOT_WORKFLOW.md`.
