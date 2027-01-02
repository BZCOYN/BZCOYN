import { describe, expect, it } from "vitest";
import { framesFromBars, resample, timeframeBias } from "../api/bzcoyn/tfBias";
import type { Bar } from "../api/bzcoyn/syntxStrategies";

function b(i: number, price: number, stepMs: number, wick = 0.3): Bar {
  return { timeMs: i * stepMs, open: price, high: price + wick, low: price - wick, close: price };
}

function path(points: number[], stepMs: number): Bar[] {
  const out: Bar[] = [];
  let i = 0;
  for (let n = 0; n < 48; n++) {
    out.push(b(i, points[0], stepMs));
    i++;
  }
  for (let p = 0; p < points.length - 1; p++) {
    const a = points[p];
    const z = points[p + 1];
    for (let k = 0; k < 8; k++) {
      const price = a + ((z - a) * (k + 1)) / 8;
      out.push({ timeMs: i * stepMs, open: price, high: price + 0.25, low: price - 0.25, close: price });
      i++;
    }
  }
  return out;
}

describe("timeframe bias", () => {
  it("marks higher highs and higher lows as bullish", () => {
    expect(timeframeBias(path([90, 102, 96, 112, 106, 122, 116, 132], 3_600_000))).toBe("bull");
  });

  it("marks lower highs and lower lows as bearish", () => {
    expect(timeframeBias(path([140, 128, 134, 118, 124, 108, 114, 98], 3_600_000))).toBe("bear");
  });

  it("returns null when there are not enough bars", () => {
    expect(timeframeBias(path([90, 102], 3_600_000).slice(0, 6))).toBeNull();
  });

  it("still gives a direction when swing structure is mixed but price moved", () => {
    const bars = path([100, 104, 101, 103, 99, 106], 900_000);
    expect(timeframeBias(bars)).toBe("bull");
  });

  it("builds H4 and daily bars from hourly candles", () => {
    const h1: Bar[] = [];
    for (let i = 0; i < 48; i++) {
      h1.push({ timeMs: i * 3_600_000, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i });
    }
    expect(resample(h1, 4 * 3_600_000)).toHaveLength(12);
    expect(resample(h1, 86_400_000)).toHaveLength(2);
    const frames = framesFromBars(path([90, 102, 96, 112, 106, 122, 116, 132], 300_000), path([90, 102, 96, 112, 106, 122, 116, 132], 900_000), path([90, 102, 96, 112, 106, 122, 116, 132], 3_600_000));
    expect(frames.H1).toBe("bull");
    expect(frames.M5).toBe("bull");
    expect(frames.M15).toBe("bull");
  });
});
