import { describe, expect, it } from "vitest";
import { fillRewardRisk, gradeFromPoints, gradeSetup, h1TrendAgrees, parseGradeOrders, DEFAULT_GRADE_ORDERS } from "../api/bzcoyn/setupGrade";
import type { Bar, SSignal } from "../api/bzcoyn/syntxStrategies";

function hit(side: "buy" | "sell", strategy: string): SSignal {
  return { side, idx: 10, entry: 100, stop: side === "buy" ? 99 : 101, target: side === "buy" ? 102 : 98, reason: strategy, strategy };
}

function risingH1(n = 60): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const close = 100 + i * 0.4;
    out.push({ timeMs: i * 3_600_000, open: close - 0.1, high: close + 0.2, low: close - 0.2, close });
  }
  return out;
}

function fallingH1(n = 60): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const close = 140 - i * 0.4;
    out.push({ timeMs: i * 3_600_000, open: close + 0.1, high: close + 0.2, low: close - 0.2, close });
  }
  return out;
}

describe("setup grading", () => {
  it("maps points to grades and default order counts", () => {
    expect(gradeFromPoints(3)).toBe("A+");
    expect(gradeFromPoints(2)).toBe("A");
    expect(gradeFromPoints(1)).toBe("B");
    expect(gradeFromPoints(0)).toBe("C");
    expect(DEFAULT_GRADE_ORDERS).toEqual({ "A+": 4, A: 3, B: 2, C: 1 });
  });

  it("scores confluence, H1 EMA50 agreement, and fill R:R independently", () => {
    const aPlus = gradeSetup({
      side: "buy",
      hits: [hit("buy", "alchemist_msnr"), hit("buy", "liquidity_sweep_trap")],
      h1: risingH1(),
      fill: 100, stop: 99, target: 102,
      multiOrder: true,
      gradeOrders: DEFAULT_GRADE_ORDERS,
    });
    expect(aPlus.points).toBe(3);
    expect(aPlus.grade).toBe("A+");
    expect(aPlus.orders).toBe(4);

    const c = gradeSetup({
      side: "buy",
      hits: [hit("buy", "alchemist_msnr"), hit("sell", "liquidity_sweep_trap")],
      h1: fallingH1(),
      fill: 100, stop: 99, target: 101.5,
      multiOrder: true,
      gradeOrders: DEFAULT_GRADE_ORDERS,
    });
    expect(c.confluence).toBe(false);
    expect(c.h1Agree).toBe(false);
    expect(c.rrOk).toBe(false);
    expect(c.grade).toBe("C");
    expect(c.orders).toBe(1);
  });

  it("turns multi-order off to a single order without changing the grade", () => {
    const g = gradeSetup({
      side: "sell",
      hits: [hit("sell", "failure_wave_scalp"), hit("sell", "crt_candle_range")],
      h1: fallingH1(),
      fill: 100, stop: 101, target: 98,
      multiOrder: false,
      gradeOrders: DEFAULT_GRADE_ORDERS,
    });
    expect(g.grade).toBe("A+");
    expect(g.orders).toBe(1);
  });

  it("uses editable order counts and H1 slope rules", () => {
    expect(h1TrendAgrees(risingH1(), "buy")).toBe(true);
    expect(h1TrendAgrees(risingH1(), "sell")).toBe(false);
    expect(h1TrendAgrees(fallingH1(), "sell")).toBe(true);
    expect(fillRewardRisk("buy", 100, 99, 102)).toBeCloseTo(2, 8);
    const custom = parseGradeOrders({ "A+": 2, A: 2, B: 1, C: 1 });
    const g = gradeSetup({
      side: "buy",
      hits: [hit("buy", "alchemist_msnr"), hit("buy", "trendline_break_pocket")],
      h1: risingH1(),
      fill: 100, stop: 99, target: 102,
      multiOrder: true,
      gradeOrders: custom,
    });
    expect(g.orders).toBe(2);
  });
});
