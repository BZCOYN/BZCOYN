import type { Bar, FeeModel, Trade } from "./types";
import { runBacktest } from "./backtest";
import type { StrategyModule } from "./types";
import { computeMetrics } from "./metrics";

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Random-entry baseline using the same fee model. */
export function coinFlipBaseline(bars: Bar[], fees: FeeModel, trials = 20, seed = 42) {
  const results = [];
  for (let t = 0; t < trials; t++) {
    const rnd = seeded(seed + t);
    const mod: StrategyModule = {
      id: `coinflip-${t}`,
      name: "coin-flip",
      onBar: (b, i) => {
        if (rnd() > 0.02) return { side: null, stopLoss: null, takeProfit: null, reason: "skip" };
        const side = rnd() > 0.5 ? "buy" : "sell";
        const px = b[i].close;
        const risk = px * 0.005;
        return {
          side,
          stopLoss: side === "buy" ? px - risk : px + risk,
          takeProfit: side === "buy" ? px + risk : px - risk,
          reason: "coin-flip",
        };
      },
    };
    results.push(runBacktest(bars, mod, fees));
  }
  const nets = results.map((r) => r.metrics.net);
  const avg = nets.reduce((s, n) => s + n, 0) / nets.length;
  return { trials, avgNet: avg, best: Math.max(...nets), worst: Math.min(...nets), results };
}

export function beatsCoinFlip(strategyNet: number, baselineAvg: number): boolean {
  return strategyNet > baselineAvg && strategyNet > 0;
}
