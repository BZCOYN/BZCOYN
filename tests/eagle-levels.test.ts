import { describe, expect, it } from "vitest";
import { findHorizontalLevels, mergeHorizontalLevels } from "../api/bzcoyn/eagleLevels";
import type { Bar } from "../api/bzcoyn/syntxStrategies";

function bar(i: number, open: number, high: number, low: number, close: number): Bar {
  return { timeMs: i * 86_400_000, open, high, low, close };
}

function levelPath(): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < 12; i++) out.push(bar(i, 108, 109, 107, 108.2));
  const swings = [100, 112, 100.2, 114, 99.8, 111, 100.1, 113];
  let i = 12;
  for (const price of swings) {
    for (let k = 0; k < 6; k++) {
      const close = price + (k === 5 ? 0 : 1.2);
      out.push(bar(i, price + 0.4, price + 1.6, price - 0.3, close));
      i++;
    }
  }
  for (let n = 0; n < 16; n++) out.push(bar(i + n, 106, 107, 105, 106.2));
  return out;
}

describe("Eagle Way horizontal levels", () => {
  it("marks a repeated daily touch as a horizontal level", () => {
    const levels = findHorizontalLevels(levelPath(), "D1");
    expect(levels.length).toBeGreaterThan(0);
    expect(levels[0].touches).toBeGreaterThanOrEqual(2);
    expect(levels[0].label).toContain("D1");
  });

  it("keeps weekly levels ahead of H4 levels", () => {
    const merged = mergeHorizontalLevels([
      [{ price: 10, timeframe: "H4", touches: 4, wickTouches: 4, bodyCloses: 1, kind: "support", label: "H4" }],
      [{ price: 12, timeframe: "W1", touches: 2, wickTouches: 2, bodyCloses: 2, kind: "resistance", label: "W1" }],
    ]);
    expect(merged[0].timeframe).toBe("W1");
  });
});
