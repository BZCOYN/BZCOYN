import { describe, expect, it } from "vitest";
import { h1Structure, structureAllows } from "../api/bzcoyn/marketStructure";
import { dailyLossAllows } from "../api/bzcoyn/accountRisk";
import type { Bar } from "../api/bzcoyn/syntxStrategies";

function zigzag(up: boolean): Bar[] {
  const swings = up
    ? [100, 108, 104, 114, 110, 122, 118, 130, 126, 138]
    : [138, 130, 134, 122, 126, 114, 118, 106, 110, 98];
  const out: Bar[] = [];
  let t = 0;
  for (let s = 0; s < swings.length - 1; s++) {
    const a = swings[s];
    const b = swings[s + 1];
    for (let k = 0; k < 6; k++) {
      const close = a + (b - a) * (k / 6);
      out.push({ timeMs: t++ * 3_600_000, open: close, high: close + 0.4, low: close - 0.4, close });
    }
  }
  const last = swings[swings.length - 1];
  out.push({ timeMs: t * 3_600_000, open: last, high: last + 0.4, low: last - 0.4, close: last });
  return out;
}

describe("H1 structure gate", () => {
  it("allows buys only on higher highs and higher lows", () => {
    const s = h1Structure(zigzag(true));
    expect(s.bias).toBe("bull");
    expect(structureAllows("buy", s.bias)).toBe(true);
    expect(structureAllows("sell", s.bias)).toBe(false);
  });

  it("blocks buys when H1 is making lower highs and lower lows", () => {
    const s = h1Structure(zigzag(false));
    expect(s.bias).toBe("bear");
    expect(structureAllows("buy", s.bias)).toBe(false);
    expect(structureAllows("sell", s.bias)).toBe(true);
  });
});

describe("daily loss limit", () => {
  it("stops new trades at the configured daily loss and treats 0 as off", () => {
    expect(dailyLossAllows({ startEquity: 100, equity: 96, maxDailyLossPct: 5 }).ok).toBe(true);
    expect(dailyLossAllows({ startEquity: 100, equity: 94, maxDailyLossPct: 5 }).ok).toBe(false);
    expect(dailyLossAllows({ startEquity: 100, equity: 50, maxDailyLossPct: 0 }).ok).toBe(true);
  });
});
