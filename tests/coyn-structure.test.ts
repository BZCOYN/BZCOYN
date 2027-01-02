import { describe, expect, it } from "vitest";
import { detectCoynStructure, h1Bias, reentryRejection } from "../api/bzcoyn/coynStructure";
import type { Bar } from "../api/bzcoyn/syntxStrategies";

function b(i: number, price: number, wick = 0.3): Bar {
  return { timeMs: i * 300_000, open: price, high: price + wick, low: price - wick, close: price };
}

/** Flat approach, one unique swing, then leave. Each leg is 8 bars so a 3/3 fractal confirms. */
function path(points: number[], stepMs = 300_000): Bar[] {
  const out: Bar[] = [];
  let i = 0;
  if (stepMs === 300_000) {
    for (; i < 48; i++) out.push(b(i, points[0]));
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

function bearishH1(): Bar[] {
  return path([140, 128, 134, 118, 124, 108, 114, 98], 3_600_000);
}
function bullishH1(): Bar[] {
  return path([90, 102, 96, 112, 106, 122, 116, 132], 3_600_000);
}

describe("COYN Structure", () => {
  it("reads H1 bias from swing structure", () => {
    expect(h1Bias(bearishH1())).toBe("bear");
    expect(h1Bias(bullishH1())).toBe("bull");
  });

  it("flags a bearish QML retest as a SELL", () => {
    const m5 = path([90, 108, 96, 112, 100, 120, 94, 112]);
    const last = m5.length - 1;
    m5[last] = { timeMs: m5[last].timeMs, open: 112.4, high: 112.8, low: 110.6, close: 111.0 };
    const sig = detectCoynStructure(m5, [], bearishH1(), 0.15, "FX Vol 20");
    expect(sig?.side).toBe("sell");
    expect(sig?.reason.startsWith("SELL FX Vol 20")).toBe(true);
    if (sig) {
      expect(sig.grade === "A+" || sig.grade === "A").toBe(true);
      expect(sig.score >= 3).toBe(true);
    }
  });

  it("flags a bearish head and shoulders retest as a SELL", () => {
    const m5 = path([90, 108, 96, 114, 106, 122, 107, 115, 94, 114.5]);
    const last = m5.length - 1;
    m5[last] = { timeMs: m5[last].timeMs, open: 114.6, high: 115.1, low: 113.2, close: 113.6 };
    const sig = detectCoynStructure(m5, [], bearishH1(), 0.15, "FX Vol 20");
    expect(sig?.side).toBe("sell");
  });

  it("flags an inverse head and shoulders retest as a BUY", () => {
    const m5 = path([130, 112, 124, 106, 114, 98, 113, 105, 126, 105.5]);
    const last = m5.length - 1;
    m5[last] = { timeMs: m5[last].timeMs, open: 105.4, high: 107.0, low: 104.9, close: 106.6 };
    const sig = detectCoynStructure(m5, [], bullishH1(), 0.15, "FX Vol 20");
    expect(sig?.side).toBe("buy");
  });

  it("reads a bearish CHoCH from a close through the higher low, without requiring a sweep", () => {
    const m5 = path([90, 104, 96, 110, 104, 108]);
    const push = (o: number, h: number, l: number, c: number) => {
      const i = m5.length;
      m5.push({ timeMs: i * 300_000, open: o, high: h, low: l, close: c });
    };
    push(108.2, 112.4, 107.8, 111.2); // close holds above the prior high, so this is not a sweep
    for (let n = 0; n < 4; n++) push(108.6, 109.0, 107.6, 108.0);
    push(107.5, 107.8, 102.2, 102.6); // close below the higher low
    for (let n = 0; n < 6; n++) push(103.0, 103.6, 102.4, 103.2);
    push(108.4, 109.2, 107.6, 107.9); // retest supply, bearish close
    const sig = detectCoynStructure(m5, [], bearishH1(), 0.15, "FlipX 4");
    expect(sig?.side).toBe("sell");
    expect(sig?.trigger).toBe("CHoCH");
  });

  it("flags a bearish CHoCH supply retest as a SELL", () => {
    const m5 = path([90, 104, 96, 110, 104, 108]);
    const push = (o: number, h: number, l: number, c: number) => {
      const i = m5.length;
      m5.push({ timeMs: i * 300_000, open: o, high: h, low: l, close: c });
    };
    push(108.2, 112.4, 107.8, 109.0); // sweep of the 110 high, close back below
    for (let n = 0; n < 4; n++) push(108.6, 109.0, 107.6, 108.0);
    push(107.5, 107.8, 102.2, 102.6); // close below the higher low
    for (let n = 0; n < 6; n++) push(103.0, 103.6, 102.4, 103.2);
    push(108.4, 109.2, 107.6, 107.9); // retest supply, bearish close
    const sig = detectCoynStructure(m5, [], bearishH1(), 0.15, "FlipX 4");
    expect(sig?.side).toBe("sell");
    expect(sig?.trigger).toBe("CHoCH");
  });

  it("places SL beyond the nearest retested zone and TP at the broken trendline origin", () => {
    const m5 = path([90, 108, 96, 112, 100, 120, 94, 112]);
    const last = m5.length - 1;
    m5[last] = { timeMs: m5[last].timeMs, open: 112.4, high: 112.8, low: 110.6, close: 111.0 };
    const sig = detectCoynStructure(m5, [], bearishH1(), 0.15, "FX Vol 20");
    expect(sig?.side).toBe("sell");
    expect(sig).toBeTruthy();
    if (!sig) return;
    expect(sig.stop).toBeGreaterThan(sig.entry);
    expect(sig.stop - sig.zoneHi).toBeCloseTo(0.15 * sig.atr, 6);
    expect(sig.target).toBeLessThan(sig.entry);
    const risk = sig.stop - sig.entry;
    expect(sig.entry - sig.target).toBeGreaterThanOrEqual(1.5 * risk - 1e-9);
    expect(sig.tp2).toBe(sig.target);
    expect(sig.reason).toContain("TP2");
    expect(sig.reason).toContain(sig.grade);
  });

  it("allows one re-entry rejection on the same zone, including after break-even", () => {
    const zoneLo = 114.6;
    const zoneHi = 114.9;
    const reject = { timeMs: 1, open: 114.85, high: 114.95, low: 114.55, close: 114.62 };
    const noReject = { timeMs: 2, open: 114.62, high: 114.95, low: 114.55, close: 114.88 };
    expect(reentryRejection(reject, "sell", zoneLo, zoneHi)).toBe(true);
    expect(reentryRejection(noReject, "sell", zoneLo, zoneHi)).toBe(false);
  });
});
