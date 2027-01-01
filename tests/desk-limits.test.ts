import { describe, expect, it } from "vitest";
import { DAILY_LOSS_REACHED, dailyLossAmountAllows, profitTargetReached } from "../api/bzcoyn/accountRisk";

describe("desk money limits", () => {
  it("stops new trades when the dollar loss reaches the saved amount", () => {
    const hit = dailyLossAmountAllows({ baselineEquity: 1000, equity: 940, amount: 50 });
    expect(hit.ok).toBe(false);
    if (!hit.ok) expect(hit.reason).toBe(DAILY_LOSS_REACHED);
    expect(dailyLossAmountAllows({ baselineEquity: 1000, equity: 960, amount: 50 }).ok).toBe(true);
    expect(dailyLossAmountAllows({ baselineEquity: 1000, equity: 900, amount: 0 }).ok).toBe(true);
  });

  it("treats a new amount as counting from the equity at the moment it was saved", () => {
    expect(dailyLossAmountAllows({ baselineEquity: 940, equity: 900, amount: 50 }).ok).toBe(true);
    expect(dailyLossAmountAllows({ baselineEquity: 940, equity: 890, amount: 50 }).ok).toBe(false);
  });

  it("marks the profit target only after equity has risen by that amount", () => {
    expect(profitTargetReached({ baselineProfit: 1000, profit: 1040, target: 50 })).toBe(false);
    expect(profitTargetReached({ baselineProfit: 1000, profit: 1050, target: 50 })).toBe(true);
    expect(profitTargetReached({ baselineProfit: 1000, profit: 2000, target: 0 })).toBe(false);
    expect(profitTargetReached({ baselineProfit: 0, profit: 2000, target: 50 })).toBe(false);
  });
});
