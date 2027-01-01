/**
 * AI strategy tester.
 * Loads bars, runs strategy modules on the build window, then the locked test window,
 * and rejects any that do not beat the coin-flip baseline after fees.
 */
import type { Bar, StrategyModule } from "./types";
import { runBacktest } from "./backtest";
import { DEFAULT_FEES } from "./fees";
import { createSplitLock, barsInBuild, barsInTest, unlockTest } from "./split";
import { coinFlipBaseline, beatsCoinFlip } from "./coinflip";

export interface TestReport {
  id: string;
  name: string;
  buildNet: number;
  testNet: number;
  baselineAvg: number;
  passed: boolean;
  trades: number;
  winRate: number;
}

export function parseCsvBars(csv: string): Bar[] {
  const lines = csv.trim().split(/\r?\n/).filter(Boolean);
  const start = lines[0].toLowerCase().includes("time") ? 1 : 0;
  const bars: Bar[] = [];
  for (let i = start; i < lines.length; i++) {
    const parts = lines[i].split(",").map((s) => s.trim());
    if (parts.length < 5) continue;
    const timeMs = Date.parse(parts[0]);
    const [open, high, low, close] = parts.slice(1, 5).map(Number);
    if (!Number.isFinite(timeMs) || !Number.isFinite(close)) continue;
    bars.push({ timeMs, open, high, low, close, volume: Number(parts[5]) || 0 });
  }
  return bars.sort((a, b) => a.timeMs - b.timeMs);
}

export function testStrategies(bars: Bar[], strategies: StrategyModule[]): TestReport[] {
  const lock = createSplitLock();
  const build = barsInBuild(bars, lock);
  const baseline = coinFlipBaseline(build, DEFAULT_FEES, 10, 7);
  const reports: TestReport[] = [];

  for (const strategy of strategies) {
    const buildRun = runBacktest(build, strategy);
    unlockTest(lock, strategy.id);
    const test = barsInTest(bars, lock);
    const testRun = runBacktest(test, strategy);
    lock.locked = true;
    const passed = beatsCoinFlip(testRun.metrics.net, baseline.avgNet);
    reports.push({
      id: strategy.id,
      name: strategy.name,
      buildNet: buildRun.metrics.net,
      testNet: testRun.metrics.net,
      baselineAvg: baseline.avgNet,
      passed,
      trades: testRun.metrics.trades,
      winRate: testRun.metrics.winRate,
    });
  }
  return reports.sort((a, b) => Number(b.passed) - Number(a.passed) || b.testNet - a.testNet);
}
