import { describe, expect, it } from "vitest";
import { analyzeChartBars } from "../api/bzcoyn/coynChartMarks";
import { accountProtectLock, decideProfitLock } from "../api/bzcoyn/coynTrade";
import { mergeLiveCandle } from "../api/bzcoyn/marketFeed";
import type { Bar } from "../api/bzcoyn/syntxStrategies";

function path(points: number[]): Bar[] {
  const out: Bar[] = [];
  let i = 0;
  for (let p = 0; p < points.length - 1; p++) {
    const a = points[p];
    const z = points[p + 1];
    for (let k = 0; k < 8; k++) {
      const price = a + ((z - a) * (k + 1)) / 8;
      out.push({ timeMs: i * 3_600_000, open: price, high: price + 0.4, low: price - 0.4, close: price });
      i++;
    }
  }
  return out;
}

describe("live chart analysis labels", () => {
  it("labels swing structure in plain words", () => {
    const bars = path([100, 112, 106, 120, 110, 126, 114]);
    const analysis = analyzeChartBars(bars);
    expect(analysis.marks.some((m) => m.label === "HH" || m.label === "HL" || m.label === "LH" || m.label === "LL" || m.label === "SH")).toBe(true);
    expect(analysis.summary.length).toBeGreaterThan(0);
  });

  it("arms profit lock halfway to doubling and after a double", () => {
    expect(accountProtectLock({ baselineEquity: 100, equity: 200 }).active).toBe(false);
    expect(accountProtectLock({ baselineEquity: 100, equity: 150, travelledToTp1: 0.5 }).reason).toBe("halfway to TP1");
    expect(accountProtectLock({ baselineEquity: 100, equity: 200, travelledToTp1: 1 }).reason).toBe("TP1 reached");
    const locked = decideProfitLock(
      { id: "1", side: "buy", openPrice: 100, currentPrice: 110, stopLoss: 96, takeProfit: 120 },
      { spread: 0.2, minStopDist: 0.3, lockFrac: 0.2 },
    );
    expect(locked.action).toBe("move");
    expect(locked.stopLoss).toBeGreaterThan(100);
  });

  it("moves the last live candle with the real bid", () => {
    const bars = [{ timeMs: Date.now() - 10_000, open: 10, high: 11, low: 9, close: 10.5 }];
    const next = mergeLiveCandle(bars, null, { bid: 10.8, ask: 10.9 }, 60_000);
    expect(next[0].close).toBe(10.8);
    expect(next[0].high).toBe(11);
  });
});
