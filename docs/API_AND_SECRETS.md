# API and Secrets (variable names and setup only)

Server-side environment variables — never expose values in frontend bundles, browser storage, logs or Git:

- `FXAPIS_API_KEY` — MT5 execution and market data.
- `OPENROUTER_API_KEY` — preferred OpenRouter secret. Alternative: Admin password field verifies with OpenRouter `/api/v1/key` and stores AES-256-GCM ciphertext server-side in `bzcoyn_kv`.
- `OPENAI_API_KEY`, `GEMINI_API_KEY` — optional existing direct providers.
- `ADMIN_ACCESS_CODE` — long owner code for `/admin`; 5 wrong attempts / 15 min lockout.
- `SESSION_SECRET` — 32+ random characters for session signing and API-key encryption. Saving an API key in DB is refused if `SESSION_SECRET` is unset.
- `DATABASE_URL` — MySQL/TiDB connection string. App creates only non-existing `bzcoyn_*` tables (never drops/alters unrelated tables).
- `LIVE_TRADING_ENABLED=false` — initial live-switch seed only; runtime Admin switch is DB-backed and requires `ENABLE LIVE TRADING`.
- Optional read-only Supabase checks use `SUPABASE_URL`, `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY`; no Supabase data/schema is modified.

MT5 login, password and server are entered per user on Connect, never placed in `.env`. Password travels browser→HTTPS→server→fxapis and is erased at fxapis on Disconnect. Only account identifiers and non-secret metadata are persisted.

Encrypted DB key storage: AES-256-GCM with random 12-byte IV and SHA-256-derived key from `SESSION_SECRET`. API responses return only `openRouterKeyConfigured` and source (`env` or `server_db`), never the key. Environment-managed keys cannot be overwritten from Admin.

## Tickwire
See `docs/TICKWIRE.md` for the required `TICKWIRE_*` variables, routes, demo-only rules and the webhook contract.

`BROKER_PROVIDER` defaults to `tickwire`. Leave it there while Tickwire is the live feed. A later broker subscription can be named in `BROKER_PROVIDER`, with `BROKER_API_KEY` and `BROKER_ACCOUNT_ID` reserved for that adapter. Those names do not replace the current Tickwire keys.
