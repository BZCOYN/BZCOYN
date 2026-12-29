# BZCOYN AI Bot — Future Monetization Plan

## Core idea
No monthly subscriptions. Use a credit / usage-based system so users only pay when they actually use the bot.

## How it works
- Users buy credit packs.
- Credits are consumed when the AI models are called (structure analysis, entry confirmation, risk filter, etc.).
- Local engine (price watching, basic structure detection, risk management, market-closed checks) uses little or no credits.
- When credits run low, the user must buy more to continue full AI features.

## Credit bundles (plan only — NOT built yet)
- Start: entry credit bundle, 1 selected model.
- More models: mid credit bundle, 2–3 selected models.
- Full access: maximum credit bundle, all supported models.
- Alternative framing later: credits OR pay-as-you-go usage pricing rather than a pure monthly subscription. Owner can refine bundle prices later.

## Admin notes
- Admin can enable/disable which models are available for purchase.
- Members / user management section: coming later (after the bot itself is solid).
- For now, focus is on making the trading engine and UI work correctly.

**Payments status:** not implemented and intentionally do NOT gate the robot or desk. Only the owner uses it right now via the access code.

## Important rules to keep
- Hard stop when market is closed (no trades, no AI calls).
- Daily / session profit target → close everything and pause.
- AI is only called on real candidate setups (saves credits).
