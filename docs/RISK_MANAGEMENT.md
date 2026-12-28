# Risk Management

`evaluateRiskGate` in `api/bzcoyn/risk.ts` is code-only. AI readiness is deliberately **not** a blocking condition.

Checks: emergency stop, daily target/loss locks, broker readiness, quote freshness, spread cap, market open, lot/position/per-symbol/daily trade caps, mandatory correctly-sided SL and valid TP, high-impact news filter (fail-safe for automatic entries if calendar unavailable), and live switch + confirmation for non-demo/unknown environments.

## Margin and worst-case loss
Projected margin usage cannot exceed `maxMarginUsagePct` (default 30% equity), free margin after order must remain above `minFreeMarginPct` (default 30%), and order plus open-basket SL risk cannot exceed `maxBasketRiskPct` (default 2%). Non-USD risk conversion uses broker USD/account FX quotes when available. Missing contract size, FX conversion, or visible SL on an existing basket position causes rejection.

## Profit-only pyramiding
`evaluatePyramid` requires `pyramidEnabled`, verifiable non-stale basket P&L above `pyramidMinProfitBuffer` after estimated spread/commission costs, a fresh deterministic signal, and add-on lot ≤ initial basket lot. Every position, margin and risk check runs again. Default pyramiding is OFF and `maxPerSymbol=1`; users must deliberately raise `maxPerSymbol` to permit same-symbol additions. Rejection reasons are exposed in runtime status.
