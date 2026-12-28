# Daily Target, Loss Lock and Account Currency

## Currency flexibility
Monetary P&L, balance and margin come from the broker and are labelled with the detected account currency (`summary.currency`). ZAR is only an example/current account currency — never a permanent lock. `dailyTarget` is numeric text with **no business maximum** (up to 30 digits). Leave `targetCurrency` blank to follow the detected account currency; entering an explicit code that differs from the broker currency locks trading for owner review rather than silently applying the wrong unit. A changed broker currency relative to the stored lock also locks for review.

`dailyMaxLossAmount` (account currency) and `dailyLossPct` (% equity) operate independently. Commission, swap and fee from broker deals are included in realized net; spread is embedded in execution prices. Floating P&L is displayed separately and is never treated as secured cash.

## Lock rules
- Realized net ≥ target → new entries locked with exact text: `DAILY TARGET REACHED — NEW TRADES LOCKED. TRADING REOPENS TOMORROW.`
- Max loss amount or percentage reached → `DAILY LOSS LIMIT REACHED — TRADING LOCKED.`

Existing positions continue under SL/TP and managed exit rules unless `lockClosePositions` is enabled (then robot-managed open positions are closed). Records are persisted in `bzcoyn_kv` (`daily-lock:<fxAccountId>`) and `bzcoyn_runtime.daily_halted`, surviving browser refresh, reconnect, server restart and worker restart.

## Day reset and override
Day boundary is midnight `Africa/Johannesburg` (UTC+2). A prior active lock is not cleared on the new date while positions remain open (`deferredReset=true`) until reconciliation. Manual Admin override requires typing `UNLOCK TODAY`, is written to the audit log and lasts only until the next Johannesburg day. AI can never change targets/limits or unlock.
