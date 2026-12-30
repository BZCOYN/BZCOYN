# AGENTS.md — BZCOYN rules (authoritative repository guide)

Read this before editing. Owner brief (28 Dec 2026), the OpenRouter/target specification TXT and the owner's latest confirmations are the product sources of truth. **Safety and honesty beat visual similarity or marketing videos.** Extend the existing project; never wipe working modules or copy older bot repositories.

## Non-negotiable UI and sessions (updated 29 Dec 2026 per owner's latest brief)
- Full black `#000000`, phosphor green `#00F48E` / `#00E676` theme everywhere (panels, borders, buttons, brand mark). SELL and negative P&L use red `#ff4d5e`. Mobile desk max-width 430px matching the video screens. No MT5 login/password/server form, OAuth, PIN or payment buttons on the home route.
- Home flow: **access code only** -> bot desk. The Tickwire demo MT5 account is linked server-side. Never show the old fxapis login on home or on Disconnect.
- Session: 90-day signed desk session (`/api/desk/unlock`) stored in HttpOnly cookie `bzcoyn_desk` AND mirrored as a signed token in `localStorage` (sent as `x-bzcoyn-desk-token`, never the raw access code). Cookie and localStorage token recover each other. Refresh or leaving/reopening the app returns to the desk with cached data rendered immediately and refreshed in the background. Never auto-start the robot on browser refresh.
- Bot Start/Stop runs only from explicit user action (or restoring an already-running server-side bot after a Render restart). All data on the desk comes from Tickwire real broker responses; never invent balances, prices, trades, profit or win rate (`—` when unavailable).
- CSRF header `x-bzcoyn-request: 1` is required on all non-GET `/api/*` requests. `/admin` keeps its own separate admin session.

## Execution vs AI (critical change)
- This is automated scalping/intraday execution, **not institutional HFT**.
- Execution hot path: broker data → deterministic EMA/ATR signal (`detectSetup`) → fresh quote check → code risk gate → fxapis order with mandatory SL, TP and Idempotency-Key. **Never call an LLM from `tickAccount` order decisions or `placeMarketOrder`.**
- Optional AI background analyst runs only on configurable interval (default 2h), writes Zod-validated `RegimeSchema` commentary and never places orders, changes lots/stops, overrides risk or unlocks locks. AI off, timeout, 429, quota or budget failure never blocks deterministic trading or risk controls. Checklist AI step reports optional analyst OFF/offline honestly and passes; explicit `forceAi` runs a real model test.

## Risk, pyramiding and locks
- Starting caps: 0.01 lot, bounded positions/lot, SL mandatory, daily trade cap, daily loss % (default 3%), spread/news fail-safe, no martingale/grid/averaging down. Live accounts require Admin switch (`ENABLE LIVE TRADING`) and confirmation; unknown environment is treated as live.
- Never full margin: `maxMarginUsagePct`, `minFreeMarginPct`, aggregate stop-loss risk (`maxBasketRiskPct`), contract-size and broker FX conversion verification.
- Profit-only pyramiding (`evaluatePyramid`): enabled setting required; fresh signal; basket net P&L after estimated spread/commission > buffer; add-on lot ≤ initial lot; all exposure/margin/position caps. Default pyramid OFF and maxPerSymbol 1.
- Daily profit target is **fully custom with no business maximum**, labelled in broker-detected currency; `targetCurrency` blank follows broker, explicit mismatch locks for review. Persistent target/loss locks in `bzcoyn_kv` survive refresh/restart. Day reset `Africa/Johannesburg` midnight after open-position reconciliation. Exact lock strings live in `api/bzcoyn/policy.ts`. Manual override requires Admin and `UNLOCK TODAY` plus audit log. Emergency stop always works without AI.

## AI providers, OpenRouter and secrets
- Provider union: `openai | gemini | openrouter`. OpenRouter key comes from `OPENROUTER_API_KEY` or Admin input verified with `/api/v1/key` and encrypted AES-256-GCM using `SESSION_SECRET`. Never return/log the key. `.env.example` has names only.
- Verify exact model IDs/prices from live OpenRouter `/models`. Label free only when input and output prices are 0. As of 28 Dec 2026 no free Grok slug existed; say so rather than mislabel. Curated Grok, Nemotron 3 Ultra free, Qwen3.8-27B, Gemini 3.8 Flash, DeepSeek and GLM candidates are included; keep strong-models-only guard and no silent weak fallback. Benchmarks use identical prompts and show p50/p95, schema validity, 429 and underlying model for `openrouter/free`.
- Monthly AI hard budget $0.01–$10 (default $5), daily request cap and max output tokens (≤400). Spend stops optional AI, never trading risk.

## Database, docs and verification
- Persistence uses existing MySQL `bzcoyn_*` tables and additive non-destructive `bzcoyn_kv` (extended settings, locks, analyst snapshots, encrypted secrets, benchmark). Do not drop existing tables. Supabase is not modified without explicit owner permission.
- Keep `docs/*.md` synchronized with code; README links each authoritative doc. Markdown never enforces safety — server code does.
- Keep `typescript-eslint` pinned `8.46.4` (registry `8.78.0` tarball 404).
- Required checks: `npx tsc -b`, `npx vitest run tests/risk.test.ts tests/policy.test.ts`, `npm run build`; browser check 390×844 and 1440×900 with zero overflow/page errors. Never claim real MT5 execution unless actually run against a real demo account with owner keys.
- Tickwire (demo-only MT5 bridge, broker-agnostic): read `docs/TICKWIRE.md`, `docs/STOP_FLIP_STRATEGY.md` and the hand-over notes in `docs/HANDOVER_TICKWIRE.md` before touching `api/bzcoyn/tickwire*.ts`, `api/bzcoyn/flip*.ts` or `api/routes/tickwire.ts`. Tickwire desk Scalping/HFT run the BUY STOP / SELL STOP flip bracket (`flipStrategy.ts` pure planner + `flipBot.ts` bridge): user sets only Lot size (default 0.10) and Orders (default 1); SL mandatory and monotonic; never leave both directions open; Grok/AI background advisor is cache-only and never in the order path; account-fingerprint reset on env account change.
