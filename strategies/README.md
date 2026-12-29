# Strategies

Every strategy document is listed here. The robot does not read the PDF at trade time. The rules are coded in `api/bzcoyn/tickwireBot.ts`. The notes stay here so the next AI can see what was used and why.

## How they combine

One primary decides the trade. The rest are filters. They are never OR'd together. If they disagree, the robot waits.

See `COMBINED.md` for the full stack. See `PROP-FIRM-PLAN.md` for the future prop-firm form. That file is a plan only.

## Sources (Drive folder)

https://drive.google.com/drive/folders/1TNrYQhAa93pXomwgf4LFcXpYKGH3nZEj

| File | Role |
|---|---|
| Eagle way by Bacardi Fx | Primary |
| Break-and-Retest | Primary (same idea) |
| FREE SD / supply demand | Primary (flip = retest) |
| Understanding Liquidity | Filter (sweep) |
| AMD / Fibo + AMD | Filter (enter on manipulation) |
| SMART MONEY CONCEPT / Smart money entry types | Filter (premium/discount, order block) |
| Market Structure / Market Structure (Basic) | Bias |
| Momentum | Weak secondary |
| Tradable Order Blocks / ICT advance / ICT Snipers | Supporting |
| Vertex, WWA, Liquidity playbooks | Supporting |
| Abraham Perez, Rajan Dhall, Ali Crooks, Marci Silfrain, Carles Cluti, Andrea Unger, Trader Kane, Trader Mayne | Reference only. Not coded as entries. |

## Active code

- `eagleWay` — zones, respect / disrespect, M5 confirmation
- `htfBias` — higher-timeframe direction
- `inValue` — buy discount, sell premium
- `swept` — liquidity grab then close back
- `chooseSignal` — Eagle Way first, secondary only if bias + value or sweep
