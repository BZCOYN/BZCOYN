# Switch to a new Tickwire / RoboForex ECN demo account (from an Android phone)

Everything below works in Chrome on Android — no PC and no AI needed. Your site on Render keeps its exact pages, colours and layout.

## 1. Get the values you need
| Variable | What to paste | Where to find it |
|---|---|---|
| `TICKWIRE_API_KEY` | Full key starting `tw_live_` (or read-only `tw_ro_` **only** if you also set a full `TICKWIRE_TRADING_API_KEY`) | Tickwire dashboard → API keys → create/copy a **Full** key (not read-only, not `twag_` agent key). For sandbox testing `twsk_` also works on a sandbox account. |
| `TICKWIRE_TRADING_API_KEY` *(optional)* | Full key starting `tw_live_` | Only needed if `TICKWIRE_API_KEY` is a read-only `tw_ro_` key. Leave unset otherwise (defaults to `TICKWIRE_API_KEY`). |
| `TICKWIRE_ACCOUNT_ID` | Tickwire account ID — **NOT** the MT5 number | Tickwire dashboard → Accounts → click your account → copy the account ID (long hex string). Never paste the MT5 login here. |
| `TICKWIRE_EXPECTED_LOGIN` | Your MT5 demo account number (digits only) | MetaTrader 5 app on Android → menu (☰) or Settings → Accounts → the account number shown at the top (or MT5 desktop title bar). |
| `TICKWIRE_EXPECTED_SERVER` | Exact server name shown in MT5 (case-insensitive match) | MT5 app → Settings → Accounts → server name under the account, e.g. `RoboForex-Demo` or similar. Copy it **exactly** including spaces/dots. |
| `TICKWIRE_WEBHOOK_SECRET` | Signing secret returned when creating the webhook | Created via `POST https://api.tickwire.io/v1/webhooks` (see step 4) — Tickwire shows the secret once. |
| `TICKWIRE_SYMBOLS` | `XAUUSD` (or `XAUUSD,BTCUSD`) | Only XAUUSD and BTCUSD are allowed. Broker suffixes such as **`.ecn`** (`XAUUSD.ecn`), `.m` or `m` are found **automatically** from your broker's symbol list — do not add suffixes to this variable. |
| `DATABASE_URL` | MySQL / TiDB connection URL starting `mysql://` | TiDB Cloud (or your MySQL provider) dashboard → Connect → MySQL connection string. Must be MySQL/TiDB — `postgresql://` is refused (site still starts in temporary memory and tells you). |
| `ADMIN_ACCESS_CODE` | Your own secret access code to open the desk | You choose it. Anyone with this code can start/stop the robot. |
| `SESSION_SECRET` | Long random string (32+ characters) | You generate it (e.g. password generator). If missing or under 16 chars, logins reset every server restart (site still starts). |

### Optional AI and risk-limit values
| Variable | Default / behaviour | Why set it |
|---|---|---|
| `XAI_API_KEY` | Unset = native Grok off (top "Grok" card shows Off). When set, background advisor calls **Grok** (`grok-4` on `https://api.x.ai`) first. | Required for real Grok AI. Without it, if OpenRouter is set, background advisor uses your existing OpenRouter models and labels them honestly. Robot works fine without any AI key. |
| `XAI_MODEL` | `grok-4` | Only change if x.ai gives you a different Grok model name. |
| `GROK_OPENROUTER_MODEL` | Unset | Optional OpenRouter Grok model slug (e.g. `x-ai/grok-4.7` — paid per token on OpenRouter) used when `XAI_API_KEY` is not set. |
| `TW_DAILY_LOSS_PCT` | Falls back to Admin `dailyLossPct` (default `3%`) | Max daily equity loss % before locking new trades for the day (Johannesburg day reset). Useful for prop firm daily loss limits. |
| `TW_DAILY_MAX_LOSS_AMOUNT` | Falls back to Admin `dailyMaxLossAmount` | Max daily loss in account currency before lock. |
| `TW_MAX_EQUITY_DRAWDOWN_PCT` | Off unless set | Optional overall drawdown % from peak equity that locks new trades. Helps match a firm's max drawdown rule. |
| `TW_FLIP_MIN_FREE_MARGIN_PCT` | `15` (%) | Minimum free-margin % of equity that must remain free after placing the basket. Raise it (e.g. `25`) for more margin headroom. |

## 2. Change environment variables in Render on Android
1. Open `https://dashboard.render.com` in Chrome on your phone and sign in.
2. Tap your Web Service (the BZCOYN site, e.g. `bzcoyn`).
3. Tap **Environment** (under the service menu — on narrow screens use the left/top menu icon).
4. Edit the values from the table above:
   - When moving to a **new Tickwire account**, update all five core account values together: `TICKWIRE_API_KEY` (and `TICKWIRE_TRADING_API_KEY` if used), `TICKWIRE_ACCOUNT_ID`, `TICKWIRE_EXPECTED_LOGIN`, `TICKWIRE_EXPECTED_SERVER`, and `TICKWIRE_WEBHOOK_SECRET`.
   - Check `TICKWIRE_SYMBOLS` is `XAUUSD` (or `XAUUSD,BTCUSD`).
5. Tap **Save Changes**. Render automatically redeploys with the new environment.
   - Old account state in the database is **automatically isolated and ignored**: saved robot `running` state from the old account is reset to **stopped**, old balance baseline, daily loss locks and session resets do not carry over (they are keyed by account fingerprint). You do not need to clear the database manually.

## 3. Webhook (optional for trading — robot polls by itself, but good for monitoring)
1. Webhook address is: `https://YOUR-SITE.onrender.com/hooks/tickwire` (outside `/api` so CSRF checks do not block Tickwire).
2. Create or update the endpoint in Tickwire (`POST https://api.tickwire.io/v1/webhooks` with your Tickwire API key, or via the dashboard if offered). Store the returned secret as `TICKWIRE_WEBHOOK_SECRET` on Render and save (triggers one more redeploy).
3. If `TICKWIRE_WEBHOOK_SECRET` is missing, the site warns about webhooks but **trading still works by polling**.

## 4. Check it connected (in plain words)
1. Open your site (`https://YOUR-SITE.onrender.com`) on your phone and enter `ADMIN_ACCESS_CODE`.
2. Look at the account card on the robot desk:
   - It shows `MT5 #<login> · <server> · Demo` when verified.
   - If anything is wrong or missing, a **red box inside the account card** lists plain-word reasons (for example which env var is missing, that the API key is read-only, or that login/server/account type does not match).
   - Green/muted notes below the account box are non-blocking warnings (for example database running in memory).
3. Public health check (no login needed): open `https://YOUR-SITE.onrender.com/api/tickwire/health` in Chrome — shows `configErrors`, `configWarnings`, `account.verified`, `isDemo`, `loginMatches`, `serverMatches` and resolved `brokerSymbols` (should show `XAUUSD.ecn` or your broker's exact suffix). It never exposes your keys.
4. Set **Lot size** (default `0.10`) and **Orders** (default `1`), pick `XAUUSD`, choose **Scalping** or **HFT** and press **Start robot**.
   - If lot/orders fail broker limits or free margin, Start returns **422** and shows the exact reason under the buttons in the message box — nothing is sent to the broker.
   - Test with **Lot size `0.01` and Orders `1` first** on the new account. Each extra order multiplies risk.

## 5. What to do if deployment or connection fails
| Symptom | Likely cause and fix on Render Environment |
|---|---|
| Deploy failed with `Missing required environment variable` / `DATABASE_URL` | Older builds threw at boot when `DATABASE_URL` was missing. New code never throws on missing env — the site starts and shows plain warnings. Check deploy logs; make sure the service is running the latest `main` commit. |
| `DATABASE_URL is not a MySQL/TiDB URL` warning | You pasted a `postgres://` or `postgresql://` URL. Replace with a `mysql://...` TiDB/MySQL URL (or leave unset — site still runs, but settings/locks reset on restart). |
| Account card says API key is read-only | `TICKWIRE_TRADING_API_KEY` (or `TICKWIRE_API_KEY` if that one isn't set) is `tw_ro_...`. Replace with full `tw_live_...` key. |
| Account card says `TICKWIRE_ACCOUNT_ID` looks like an MT5 login | You pasted the MT5 account number into `TICKWIRE_ACCOUNT_ID`. Paste the Tickwire dashboard account ID instead. |
| `login does not match` or `server does not match` | `TICKWIRE_EXPECTED_LOGIN` or `TICKWIRE_EXPECTED_SERVER` has a typo or belongs to the old account. Copy exact digits and exact server text from MT5. |
| `Account is not a demo account` | Your Tickwire account is linked to a live (or non-demo-reporting funded prop) account. Robot refuses by design — demo-only mode has no override. Switch Tickwire link to your demo account. |
| `Tickwire terminal is not connected` | Account terminal is sleeping/deploying on Tickwire. Open the Tickwire dashboard and make sure the account is deployed and connected, then press Start again. |
| Start says `Lot size ... must be a multiple` or `below the broker minimum` | Use broker lot step (e.g. `0.01`) and minimum (`0.01`). |
| Start says `needs about ... margin` | Account free margin is too small for `Orders × Lot size` plus buffer. Lower **Orders** or **Lot size**. |
| Robot armed but opens no trades for a while | Momentum filter only arms on strong M1 movement with spread ≤ $0.30–$0.35, outside news windows. Watch **Bot activity** notes on the desk — they say the exact reason (chop, spread, news, cooldown). |

## 6. Render sleep and Android battery notes
- Render's free plan spins down after inactivity — while asleep, your **MT5 server-side stop losses and already-placed pending BUY STOP / SELL STOP orders keep working at the broker**, but trailing and re-arming pause until the server wakes and the robot resumes. Use a paid always-on Render instance (or the worker service on an always-on host) for unattended trading.
- Do not run a second worker on the same account with the web service (never run two loops on the same account).
