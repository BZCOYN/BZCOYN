/**
 * Run: npx tsx scripts/test-strategies.ts path/to/bars.csv
 * CSV columns: time,open,high,low,close[,volume]
 * Prints only strategies that beat the coin-flip baseline on the hidden window.
 */
import { readFileSync } from "node:fs";
import { parseCsvBars, testStrategies } from "../api/bzcoyn/desk/tester";
import type { StrategyModule } from "../api/bzcoyn/desk/types";

const path = process.argv[2];
if (!path) {
  console.error("Usage: npx tsx scripts/test-strategies.ts bars.csv");
  process.exit(1);
}

const bars = parseCsvBars(readFileSync(path, "utf8"));
if (bars.length < 50) {
  console.error("Need at least 50 bars.");
  process.exit(1);
}

// Example modules the AI can replace. None are claimed profitable.
const strategies: StrategyModule[] = [
  {
    id: "breakout-20",
    name: "20-bar breakout",
    onBar(b, i) {
      if (i < 20) return { side: null, stopLoss: null, takeProfit: null, reason: "warmup" };
      const win = b.slice(i - 20, i);
      const hi = Math.max(...win.map((x) => x.high));
      const lo = Math.min(...win.map((x) => x.low));
      const px = b[i].close;
      if (px > hi) return { side: "buy", stopLoss: lo, takeProfit: px + (px - lo), reason: "break high" };
      if (px < lo) return { side: "sell", stopLoss: hi, takeProfit: px - (hi - px), reason: "break low" };
      return { side: null, stopLoss: null, takeProfit: null, reason: "inside" };
    },
  },
  {
    id: "mean-revert-10",
    name: "10-bar mean revert",
    onBar(b, i) {
      if (i < 10) return { side: null, stopLoss: null, takeProfit: null, reason: "warmup" };
      const avg = b.slice(i - 10, i).reduce((s, x) => s + x.close, 0) / 10;
      const px = b[i].close;
      const band = avg * 0.002;
      if (px < avg - band) return { side: "buy", stopLoss: px - band, takeProfit: avg, reason: "below mean" };
      if (px > avg + band) return { side: "sell", stopLoss: px + band, takeProfit: avg, reason: "above mean" };
      return { side: null, stopLoss: null, takeProfit: null, reason: "near mean" };
    },
  },
];

const reports = testStrategies(bars, strategies);
console.log("bars", bars.length);
console.log("baseline avg", reports[0]?.baselineAvg.toFixed(2) ?? "n/a");
for (const r of reports) {
  console.log(
    `${r.passed ? "PASS" : "FAIL"}  ${r.name}  build ${r.buildNet.toFixed(2)}  test ${r.testNet.toFixed(2)}  trades ${r.trades}  win ${(r.winRate * 100).toFixed(0)}%`,
  );
}
const passed = reports.filter((r) => r.passed);
console.log(passed.length ? `kept ${passed.length}` : "none passed the coin-flip gate");
