import { describe, expect, it } from "vitest";
import {
  findTrendline, isMeaningfulTouch, isWickOnlyTap, lineAt, partialCloseVolume, planTrendTargets, type SwingPoint,
} from "../api/bzcoyn/coynTrendline";
import type { Bar } from "../api/bzcoyn/syntxStrategies";

function bar(i: number, o: number, h: number, l: number, c: number): Bar {
  return { timeMs: i * 300_000, open: o, high: h, low: l, close: c };
}

describe("CP Structure trendlines", () => {
  it("does not count a wick-only tap as a meaningful touch", () => {
    const line = 100;
    const wick = bar(1, 101.2, 101.4, 99.7, 101.1);
    const body = bar(2, 100.4, 100.6, 99.8, 100.1);
    expect(isWickOnlyTap(wick, line, 1, "rising")).toBe(true);
    expect(isMeaningfulTouch(wick, line, 1)).toBe(false);
    expect(isMeaningfulTouch(body, line, 1)).toBe(true);
  });

  it("confirms a rising-line break only on a candle-body close", () => {
    const bars: Bar[] = [];
    for (let i = 0; i < 20; i++) {
      const line = 100 + i * 0.2;
      bars.push(bar(i, line + 0.15, line + 0.35, line - 0.05, line + 0.25));
    }
    bars[2] = bar(2, 100.45, 100.7, 100.4, 100.5);
    bars[10] = bar(10, 102.05, 102.3, 102.0, 102.1);
    const swings: SwingPoint[] = [
      { i: 2, price: 100.4, kind: "low", body: 100.45 },
      { i: 10, price: 102.0, kind: "low", body: 102.05 },
    ];
    bars[16] = bar(16, 103.4, 103.6, 102.2, 102.3);
    const line = findTrendline(bars, swings, "sell", 16, 0.4);
    expect(line?.meaningfulTouches || 0).toBeGreaterThanOrEqual(2);
    expect(line?.brokenAt).toBe(16);
    const wickBreak = bars.map((b) => ({ ...b }));
    wickBreak[16] = bar(16, 103.4, 103.6, 101.0, 103.3);
    const held = findTrendline(wickBreak, swings, "sell", 16, 0.4);
    expect(held?.brokenAt ?? null).toBeNull();
  });

  it("mirrors falling resistance for buys", () => {
    const bars: Bar[] = [];
    for (let i = 0; i < 20; i++) {
      const line = 120 - i * 0.2;
      bars.push(bar(i, line - 0.15, line + 0.05, line - 0.35, line - 0.25));
    }
    bars[2] = bar(2, 119.55, 119.6, 119.3, 119.5);
    bars[10] = bar(10, 117.95, 118.0, 117.7, 117.9);
    const swings: SwingPoint[] = [
      { i: 2, price: 119.6, kind: "high", body: 119.55 },
      { i: 10, price: 118.0, kind: "high", body: 117.95 },
    ];
    bars[16] = bar(16, 116.6, 117.8, 116.4, 117.6);
    const line = findTrendline(bars, swings, "buy", 16, 0.4);
    expect(line?.kind).toBe("falling");
    expect(line?.brokenAt).toBe(16);
  });

  it("uses the second touch for TP1 and the origin for TP2, with a liquidity fallback", () => {
    const line = {
      kind: "rising" as const, aIndex: 2, bIndex: 10, aPrice: 90, bPrice: 96, origin: 90, secondTouch: 96,
      touches: [], meaningfulTouches: 2, brokenAt: 16, respected: true,
    };
    const swings: SwingPoint[] = [
      { i: 2, price: 90, kind: "low", body: 90.2 },
      { i: 10, price: 96, kind: "low", body: 96.2 },
      { i: 12, price: 94, kind: "low", body: 94.2 },
    ];
    const plan = planTrendTargets({ side: "sell", entry: 100, risk: 2, line, swings, atr: 1, spread: 0.1 });
    expect(plan?.tp1).toBe(96);
    expect(plan?.tp2).toBe(90);
    const closeTouch = { ...line, secondTouch: 99.6 };
    const fallback = planTrendTargets({ side: "sell", entry: 100, risk: 2, line: closeTouch, swings, atr: 1, spread: 0.1 });
    expect(fallback?.tp1Source).toBe("liquidity");
    expect(fallback?.tp1).toBe(96);
  });

  it("refuses a partial close that would break the broker minimum lot", () => {
    expect(partialCloseVolume(0.01, 0.01, 0.01)).toBeNull();
    expect(partialCloseVolume(0.10, 0.01, 0.01)).toBe(0.05);
  });

  it("keeps historical line prices frozen at the two anchors", () => {
    expect(lineAt(0, 10, 10, 20, 5)).toBe(15);
    expect(lineAt(0, 10, 10, 20, 5)).toBe(15);
  });
});
