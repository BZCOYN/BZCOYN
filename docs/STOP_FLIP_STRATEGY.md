# Stop-and-flip strategy (SCALPING and HFT modes) — Tickwire

Both desk modes (`Scalping` and `HFT`) now trade **BUY STOP / SELL STOP stop-and-flip** on Tickwire demo accounts, following the reference videos and owner brief. It is automated fast scalping over a REST bridge — **not** institutional HFT and **not** a profit guarantee.

## Only two desk settings (in `src/sections/TickwirePanel.tsx`)
- **Lot size** — default `0.10`. Uses exactly what you type (for example `0.01` on a small account). Never rounded up, never fixed at `0.02`, no equity-ladder lot growth, and no `0.15` hard cap. Validated against the broker's `minVolume`, `maxVolume` and `volumeStep`.
- **Orders** — default `1`. Whole number `1` to `20` (choose 2, 3 or more if your margin supports it). All orders on one side go at the **same `openPrice`**, carry the **same SL**, trail together and close/flip together. No price spreading, no grid, no martingale.

Invalid lot/orders are rejected **at Start** (HTTP 422 with a plain reason shown on the desk) and re-checked every loop against free margin and account equity. A basket must keep a free-margin buffer (`TW_FLIP_MIN_FREE_MARGIN_PCT`, default 15% of equity) and its initial-stop loss must not drop projected margin level below 200% (avoids broker margin call at stop).

## How a trade cycle works
Code: `api/bzcoyn/flipStrategy.ts` (pure planner/math shared with tests and the backtest), `api/bzcoyn/flipBot.ts` (Tickwire bridge), `api/bzcoyn/tickwireBot.ts` (Start/Stop, target, session, loop).

1. **Flat + momentum arms it:** place `Orders` BUY STOP above ask and `Orders` SELL STOP below bid, all legs of a side at the same level. Every pending order carries its own protective SL, so a position is never naked even if Render sleeps right after a fill.
2. **One direction triggers:** planner cancels leftover entry stops on that same side (they cannot add unplanned positions later), keeps the open legs and `Orders` opposite pending stops.
3. **Flip bracket on the MT5 server:**
   - For a **BUY** position, SL and the opposite **SELL STOP** are both placed at the **same flip price**. MT5 triggers a BUY position's SL on Bid and a SELL STOP on Bid — so both fire at the same level on the broker server.
   - For a **SELL** position, SL and the opposite **BUY STOP** are both placed at the **same flip price**. SELL SL and BUY STOP both trigger on Ask.
   - Exit and reverse therefore happen at the broker **without waiting for a REST round trip** from the web server.
4. **Trailing:** the common SL never moves back (`max(highest current leg SL, bid − trailDist)` for BUY, mirrored for SELL) and can cross entry to lock profit. Every leg receives the exact same new SL. All legs close and flip together.
5. **Flat again:** after a short cooldown (`1.5s` HFT / `3s` Scalping) a fresh pair is placed when the momentum filter arms it (default cooldown behaviour; see `computeFlipDistances`).

### Safety and failure handling (reconciled from broker state, not local guesses)
- **Broker state is source of truth:** each tick reads `/snapshot` (positions + pending orders + connection/health in one read; falls back to `/positions` + `/orders` if incomplete or unreachable) and fresh quotes.
- **Both directions open at once** (partial fill, double trigger, gap): cancel all bot pending orders on that symbol and close all positions on that symbol; next flat cycle re-arms cleanly. Never leaves a hedge open.
- **Surplus or wrong-volume pending legs:** cancelled down to configured `Orders`; missing opposite slots are topped up by count after broker confirmation (2.5s `recentPlacements` window prevents double-placing during read-after-write lag).
- **Failed / unknown orders:** `POST /trade` HTTP 200 with `outcome: "rejected"` is treated as rejected and logged with reason; `429` is retried at most once after `Retry-After` with the **same `Idempotency-Key`**; timeouts/5xx/`outcome: "unknown"` are **never** re-sent blindly with a new key — next loop reconciles from `/orders` and `/positions`.
- **Rate limits:** shared client token bucket (`TradeTokenBucket`: capacity 16, 8/sec refill, 6 tokens reserved for urgent cancels/closes/SL, with bounded token-wait pacing so parallel bursts don't half-fail a pair). All trade calls (`place`, `ORDER_MODIFY`, `ORDER_CANCEL`, `POSITION_MODIFY`, `POSITION_CLOSE_ID`) draw from Tickwire's per-account trade bucket (10/sec refill, 20 burst). Trail and pending-modify cooldowns scale with `Orders` so larger baskets use fewer trade calls per leg.
- **Manual pending orders are never touched:** bot-owned pending orders are recognised by comment starting `BZCOYN` or `clientId` starting `bzf`.
- **Stop / Disconnect / Target hit / Daily loss lock:** bot pending orders are cancelled on the broker; open positions keep their SL (and close on Stop only if the user closes them, or on lock when `lockClosePositions` is on; target hit closes open positions and stops the robot).
- **Stop losses, emergency stop, demo-only:** SL is mandatory on every pending order and position; SL can be tightened but never removed. Emergency stop blocks new entries and cancels pending pairs. `evaluateRiskGate` and Tickwire checks refuse anything that is not `ACCOUNT_TRADE_MODE_DEMO` with exact `TICKWIRE_EXPECTED_LOGIN` and `TICKWIRE_EXPECTED_SERVER` match. There is no live switch.

## Chosen tuned values (and where they come from)
`LIVE_FLIP_TUNE = { minKerMult: 1.5, trailStepMult: 3 }` in `api/bzcoyn/flipStrategy.ts`.

For **XAUUSD** (gold-dollar prices, also bounded from below by broker `stopsLevel`, spread and tick size):
- **Pair spacing (BUY STOP minus SELL STOP):** `clamp(0.95 × ATR14(M1), 0.65, 1.20)` — about **$0.65–$1.20** apart (inside your 0.6–1.2 estimate).
- **Initial stop / flip distance from open:** `clamp(0.65 × ATR14, 0.30, 0.45)` — about **$0.30–$0.45** from entry (your ~0.30 estimate).
- **Trailing distance behind price:** `clamp(0.55 × ATR14, 0.26, 0.38)` — about **$0.26–$0.38**.
- **Minimum trail improvement step:** **$0.15** gold (`0.05 × 3`) before editing SL — cuts broker SL-modify traffic compared with chasing every $0.05.
- **Trail modify cooldown:** `0.8s` (HFT) / `1.2s` (Scalping), scaled by `orders × 0.7` for multi-order baskets; pending-modify cooldown `1.0s` / `1.5s` similarly scaled.
- **Maximum spread to arm new pairs:** **$0.30–$0.35 per oz** (`min(0.35, max(0.30, 0.25 × ATR))`, ~30–35 points on a 2-decimal XAUUSD quote). Wide spread also cancels an armed flat pair.
- **Momentum filter (decides when the pair is armed, reacting on the forming M1 candle):** requires either a break of the last 12 closed M1 highs/lows (with close near the bar extreme and efficiency ratio ≥ `0.39` HFT / `0.45` Scalping after `LIVE_FLIP_TUNE`) or a strong aligned impulse body (`body ≥ 0.30 ATR` HFT / `0.35` Scalping) with EMA9/21 alignment and efficiency ratio ≥ threshold. Blocks:
  - chop / weak drift via Kaufman efficiency ratio over 8 minutes,
  - wide spread above cap,
  - vertical spike bars with range `> 3.2 × ATR` (news shock guard),
  - late/exhausted entries stretched `> 2.0 × ATR` from EMA21.
  Already-armed pairs are held briefly (`12s` HFT / `20s` Scalping) before disarming in weak momentum so the bot does not churn cancel/place calls. Momentum never overrides an open trade's trailing SL.
- **BTCUSD:** same flip bracket logic with ATR-relative distances (pair `1.3×ATR`, init stop `0.85×ATR`, trail `0.7×ATR`) and spread cap `min($25, max($8, 0.28×ATR))`. Untested on real BTCUSD ticks — test XAUUSD first.
- **News filter:** high-impact USD releases from the public ForexFactory weekly calendar (`ff_calendar_thisweek.json`, 15-minute cache), blocking arming from **20 minutes before to 10 minutes after** the event (`settings.skipNews`, default on). If the calendar feed is unreachable, cached events are reused (or trading continues with the ATR spike guard and spread filter rather than waiting forever).
- **Loop cadence:** `300ms` interval in HFT, `700ms` in Scalping (busy guards skip overlap; real cadence is bounded by Tickwire REST round-trip time, measured ~0.5–0.6s per call from our sandbox).

## Grok / AI background guide (never in the fast order path)
Code: `api/bzcoyn/flipAi.ts`.
- Every 90s per selected symbol (in-memory cap 120 AI calls/day; monthly AI budget respected), an async background job sends a detailed strategy prompt explaining the stop pair, flip mechanics, what strong momentum and chop look like and when to stay out. It passes pre-fetched M1 candles and prices — **zero extra broker calls**.
- Candidate order: `XAI_API_KEY` set -> real **Grok** (`x-ai/grok-4` default via x.ai API, override `XAI_MODEL`); optional `GROK_OPENROUTER_MODEL` via OpenRouter; then existing primary/reviewer models (OpenRouter/GLM/Nemotron etc.). Logs show the **actual model ID** used — never labels GLM as Grok. `grokReady` (the desk's top "Grok" card) is `true` only when `XAI_API_KEY` is set.
- Output validated by `FlipAiVerdictSchema` (`regime`, `allow_arming`, `preferred_side`, `confidence`, `note`).
- **What it may do:** only set a cached `blockArming` flag for **arming a fresh pair while flat**, and only when confidence ≥ 0.65 and verdict is `choppy` / `news_spike` / `exhausted` with `allow_arming: false`. Verdicts expire after 3 minutes.
- **What it can never do:** run in the tick/order path (tick loop only reads a synchronous memory map), delay orders, change lot size, change ORDERS, modify or remove stops, close trades, or block flips on open positions. Timeout is 9s; slow/offline/429/quota failure backs off AI and leaves deterministic rules running.

## Account changes and persistence reset
- `tickwireAccountFingerprint()` = SHA-256 (first 16 hex) of `accountId | expectedLogin | lower(server)`. It contains no secret.
- Saved `tw_bot` state is restored after a Render restart **only** when its stored `accountFp` matches the current env fingerprint. If account env vars changed (or legacy state had no fingerprint), saved state is written back with `running: false` and the robot stays **stopped** until you press Start on the new account.
- Daily loss locks (`tw_daily_lock:<fp>`), peak-equity drawdown baseline (`tw_eq_peak:<fp>`), session reset (`tw_session` `accountFp` check) and market/position/spec/verify caches (all namespaced by `accountId`, plus `clearTwAccountCaches()` on account change) never cross over to a different account. `bot.baselineEquity` resets whenever broker login@server changes.
- Broker symbol suffixes are auto-detected from the account's own `GET /symbols` list — including RoboForex **`XAUUSD.ecn`** (the old 3-character suffix regex would have rejected `.ecn`; fixed and unit-tested).

## Demo-only check and prop firms — read plainly
- Many prop firms (e.g. FundedNext, The5ers, FundingPips, Alpha Capital, Goat Funded Trader in 2026 published comparisons) explicitly prohibit HFT, tick scalping and/or excessive pending-order/server spamming. Even firms allowing EAs (such as FTMO) restrict hyperactive trading / high server request counts and news trading on some programs. This strategy's ~20-second average hold and thousands of potential flips/modifications per week **can violate such rules**. Check your chosen firm's exact current written rules before using it on a challenge.
- `TW_DAILY_LOSS_PCT`, `TW_DAILY_MAX_LOSS_AMOUNT` and `TW_MAX_EQUITY_DRAWDOWN_PCT` env vars (or Admin `dailyLossPct` / `dailyMaxLossAmount`) let you match firm limits. The lock is real and account-scoped (it no longer gets overridden to 100%).
- **Demo-only refusal and funded prop accounts:** BZCOYN refuses any account that does not report `ACCOUNT_TRADE_MODE_DEMO`. Most prop evaluation ("challenge") accounts report demo mode in MT5, so they can pass **if** login and server match — still subject to the firm's EA/HFT rules. Many **funded** prop accounts report `ACCOUNT_TRADE_MODE_REAL` (or contest/other mode) and **will be refused** by BZCOYN. Demo-only mode stays on until you explicitly ask to change it.

## Testing summary
- **Unit tests:** `tests/flip-strategy.test.ts` (33 tests) + existing `tickwire`, `desk-bot`, `policy` suites — all pass.
- **Tickwire sandbox (live API calls):** verified `BUY STOP`/`SELL STOP` place (`TRADE_RETCODE_PLACED`), `ORDER_MODIFY` (`TRADE_RETCODE_DONE`, SL retained or updated), `ORDER_CANCEL` (`TRADE_RETCODE_DONE`), pending SL relative to `openPrice` (including SL above current ask), position SL inheritance from pending order and `POSITION_MODIFY`, `calculate-margin` (`ORDER_TYPE_BUY`/`SELL` types required), preflight lot/orders rejection reasons and Stop leaving 0 pending orders. Sandbox tick prices are synthetic and update every ~2.5s — not a real-market execution test.
- **Live Tickwire sandbox end-to-end (real REST + MT5 sandbox server):** ran the real `startBot`/loop/`stopBot` and `runFlipTick` + planner + executor on `XAUUSD` (login 1000 demo). Verified preflight plain rejection of off-step lot `0.015`, 1× and 2× same-level pending placement with mandatory SL, `ORDER_MODIFY` flip-level tracking, monotonic SL trailing, automatic hedge cleanup closing 4 overlapping positions, and clean stop (0 bot pending orders left). Bugs found and fixed by this live run: a 2-cent spread tolerance for float noise (`0.3000000000001` was blocking against a `$0.30` cap), planner `logText` now forwarded to robot logs, failed close/cancel retries with explicit error logs, partial-pair top-up without churning the healthy side, and non-starving client token pacing (6 tokens reserved for urgent closes/cancels).
- **Tick backtest (real XAUUSD bid/ask ticks):** `scripts/backtest-flip.ts` + results in `docs/FLIP_TICK_BACKTEST.md`. Real ticks include spread, commission, slippage and 550ms bot order delay. **Results were net-negative after costs for all tested variants**; momentum+spread filters reduced trade count and losses vs no filter but did not raise win rate; the 3% daily loss lock prevented $1,000 margin stop-outs without making the strategy profitable.
- **Not tested with real credentials:** your new RoboForex ECN demo account, real MT5 live-tick fill/slippage behaviour, prop firm accounts, native Grok (`XAI_API_KEY`) inference.
