import type { Bar, FeeModel, StrategyModule, Trade } from "./types";
import { DEFAULT_FEES, tradeFees } from "./fees";
import { computeMetrics } from "./metrics";

export interface BacktestResult {
  trades: Trade[];
  equity: number[];
  metrics: ReturnType<typeof computeMetrics>;
}

/** Fee-aware backtest. Strategy supplies signals; engine applies costs. */
export function runBacktest(
  bars: Bar[],
  strategy: StrategyModule,
  fees: FeeModel = DEFAULT_FEES,
  startEquity = 10_000,
): BacktestResult {
  const trades: Trade[] = [];
  const equity: number[] = [startEquity];
  let cash = startEquity;
  let open: { side: "buy" | "sell"; entry: number; entryTime: number; sl: number; tp: number; reason: string } | null = null;

  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i];
    if (open) {
      const hitSl = open.side === "buy" ? bar.low <= open.sl : bar.high >= open.sl;
      const hitTp = open.side === "buy" ? bar.high >= open.tp : bar.low <= open.tp;
      if (hitSl || hitTp) {
        const exit = hitSl ? open.sl : open.tp;
        const raw = open.side === "buy" ? exit - open.entry : open.entry - exit;
        const notional = Math.abs(open.entry);
        const cost = tradeFees(notional, fees);
        const gross = raw;
        const net = gross - cost;
        cash += net;
        trades.push({
          entryTime: open.entryTime, exitTime: bar.timeMs, side: open.side,
          entry: open.entry, exit, stopLoss: open.sl, takeProfit: open.tp,
          gross, fees: cost, net, reason: open.reason,
        });
        open = null;
      }
    }
    if (!open) {
      const sig = strategy.onBar(bars, i);
      if (sig.side && sig.stopLoss && sig.takeProfit) {
        const slip = bar.close * fees.slippage;
        const entry = sig.side === "buy" ? bar.close + slip : bar.close - slip;
        open = { side: sig.side, entry, entryTime: bar.timeMs, sl: sig.stopLoss, tp: sig.takeProfit, reason: sig.reason };
      }
    }
    equity.push(cash);
  }
  return { trades, equity, metrics: computeMetrics(trades, startEquity) };
}
