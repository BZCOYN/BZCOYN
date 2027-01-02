import { describe, expect, it } from "vitest";
import { exposureAllows, symbolsAllow, tradingAllowed } from "../api/bzcoyn/accountRisk";

describe("account protection", () => {
  it("allows demo always and live only when enabled", () => {
    expect(tradingAllowed({ isDemo: true, liveEnabled: false, emergencyStop: false }).ok).toBe(true);
    expect(tradingAllowed({ isDemo: false, liveEnabled: false, emergencyStop: false }).ok).toBe(false);
    expect(tradingAllowed({ isDemo: false, liveEnabled: true, emergencyStop: false }).ok).toBe(true);
    expect(tradingAllowed({ isDemo: true, liveEnabled: false, emergencyStop: true }).ok).toBe(false);
  });

  it("blocks when lots, margin, or position caps are hit, and 0 turns a cap off", () => {
    expect(exposureAllows({ openLots: 0.9, addLots: 0.2, maxOpenLots: 1, margin: 10, equity: 100, maxMarginUsagePct: 30, openCount: 0, maxPositions: 3 }).ok).toBe(false);
    expect(exposureAllows({ openLots: 0.2, addLots: 0.1, maxOpenLots: 1, margin: 40, equity: 100, maxMarginUsagePct: 30, openCount: 1, maxPositions: 3 }).ok).toBe(false);
    expect(exposureAllows({ openLots: 0.2, addLots: 0.1, maxOpenLots: 1, margin: 10, equity: 100, maxMarginUsagePct: 30, openCount: 3, maxPositions: 3 }).ok).toBe(false);
    expect(exposureAllows({ openLots: 5, addLots: 5, maxOpenLots: 0, margin: 90, equity: 100, maxMarginUsagePct: 0, openCount: 1, maxPositions: 3 }).ok).toBe(true);
  });

  it("defaults the global symbol cap to the current four-pair desk", () => {
    expect(symbolsAllow({ openBases: [], pendingBases: [], nextBase: "FXVOL20", maxSymbols: 4 }).ok).toBe(true);
  });
});
