# BZCOYN AI Bot — Future Monetization Plan

## Core idea
No monthly subscriptions. Use a credit / usage-based system so users only pay when they actually use the bot.

## How it works
- Users buy credit packs.
- Credits are consumed when the AI models are called (structure analysis, entry confirmation, risk filter, etc.).
- Local engine (price watching, basic structure detection, risk management, market-closed checks) uses little or no credits.
- When credits run low, the user must buy more to continue full AI features.

## Suggested bundles (example only — not final)
- Starter pack: limited credits, 1 main model (e.g. Grok)
- Plus pack: more credits, 2 models
- Pro pack: high credits, 3 models
- Full access pack: maximum credits + all models

## Admin notes
- Admin can enable/disable which models are available for purchase.
- Members / user management section: coming later (after the bot itself is solid).
- For now, focus is on making the trading engine and UI work correctly.

## Important rules to keep
- Hard stop when market is closed (no trades, no AI calls).
- Daily / session profit target → close everything and pause.
- AI is only called on real candidate setups (saves credits).
