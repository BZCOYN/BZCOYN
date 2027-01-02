import { describe, expect, it } from "vitest";
import { correlatedAllows, parseMaxSymbols, symbolsAllow } from "../api/bzcoyn/accountRisk";
import { gradeFromScore, m1RetestConfirm } from "../api/bzcoyn/coynStructure";
import { rememberDecision, decisionForPosition, resetDecisions } from "../api/bzcoyn/coynDecision";

describe("CP Structure scan and risk defaults", () => {
  it("trades A and A+ only", () => {
    expect(gradeFromScore(5)).toBe("A+");
    expect(gradeFromScore(3)).toBe("A");
    expect(gradeFromScore(2)).toBe("B");
    expect(gradeFromScore(1)).toBeNull();
  });

  it("confirms an M1 retest only on a closed rejection in the zone", () => {
    const reject = { timeMs: 1, open: 114.85, high: 114.95, low: 114.55, close: 114.62 };
    const hold = { timeMs: 2, open: 114.62, high: 114.95, low: 114.55, close: 114.88 };
    expect(m1RetestConfirm(reject, "sell", 114.6, 114.9)).toBe(true);
    expect(m1RetestConfirm(hold, "sell", 114.6, 114.9)).toBe(false);
  });

  it("defaults max symbols to 4 and counts a new pair against the cap", () => {
    expect(parseMaxSymbols(undefined)).toBe(4);
    expect(parseMaxSymbols(2)).toBe(2);
    expect(symbolsAllow({ openBases: ["FXVOL20", "FXVOL60"], pendingBases: [], nextBase: "FLIPX4", maxSymbols: 2 }).ok).toBe(false);
    expect(symbolsAllow({ openBases: ["FXVOL20"], pendingBases: [], nextBase: "FXVOL20", maxSymbols: 1 }).ok).toBe(true);
  });

  it("blocks a correlated add unless the new setup is A+", () => {
    const open = [{ base: "FXVOL20", side: "sell" as const }];
    expect(correlatedAllows({ nextBase: "FXVOL60", nextSide: "sell", open, grade: "A" }).ok).toBe(false);
    expect(correlatedAllows({ nextBase: "FXVOL60", nextSide: "sell", open, grade: "A+" }).ok).toBe(true);
  });

  it("keeps decision context in memory when MySQL is absent", () => {
    resetDecisions();
    rememberDecision({
      id: "p1", base: "FXVOL20", symbol: "FX Vol 20", side: "sell", grade: "A",
      trigger: "QML", confirmations: ["trendline broken on a candle close"], missing: [], conflicts: [],
      entryType: "market", entryReason: "closed rejection", stop: 101, tp1: 96, tp2: 90, lot: 0.01,
      barTimeMs: 1, openedAt: new Date().toISOString(), tp1Hit: false, tp1PartialDone: false, closeReason: null,
      text: "SELL FX Vol 20 · A",
    });
    expect(decisionForPosition("p1")?.tp1).toBe(96);
    resetDecisions();
  });
});
