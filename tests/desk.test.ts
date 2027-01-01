import { describe, expect, it } from "vitest";
import { tradeFees, DEFAULT_FEES } from "../api/bzcoyn/desk/fees";
import { createSplitLock, barsInTest, unlockTest } from "../api/bzcoyn/desk/split";
import { createKillState, arm, kill, rearm, canEnter } from "../api/bzcoyn/desk/killswitch";
import { runBacktest } from "../api/bzcoyn/desk/backtest";
import { coinFlipBaseline, beatsCoinFlip } from "../api/bzcoyn/desk/coinflip";
import type { Bar, StrategyModule } from "../api/bzcoyn/desk/types";

function bars(n = 50): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const c = 100 + Math.sin(i / 3) * 2;
    out.push({ timeMs: Date.parse("2018-01-01") + i * 60_000, open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 1 });
  }
  return out;
}

describe("fees", () => {
  it("charges more than zero on a trade", () => {
    expect(tradeFees(10_000, DEFAULT_FEES)).toBeGreaterThan(1);
  });
});

describe("split lock", () => {
  it("hides the test window until unlocked", () => {
    const lock = createSplitLock();
    const data = bars();
    expect(barsInTest(data, lock)).toHaveLength(0);
    unlockTest(lock, "abc");
    expect(lock.locked).toBe(false);
  });
});

describe("kill switch", () => {
  it("blocks entries until rearmed", () => {
    const s = createKillState();
    arm(s);
    expect(canEnter(s)).toBe(true);
    kill(s);
    expect(canEnter(s)).toBe(false);
    rearm(s, true);
    expect(s.rearmRequired).toBe(false);
  });
});

describe("backtest and coin-flip", () => {
  it("runs a strategy and compares to coin-flip", () => {
    const data = bars(80);
    const mod: StrategyModule = {
      id: "flat",
      name: "flat",
      onBar: () => ({ side: null, stopLoss: null, takeProfit: null, reason: "none" }),
    };
    const r = runBacktest(data, mod);
    const base = coinFlipBaseline(data, DEFAULT_FEES, 5, 1);
    expect(r.metrics.trades).toBe(0);
    expect(beatsCoinFlip(r.metrics.net, base.avgNet)).toBe(false);
  });
});
