import { describe, expect, it } from "vitest";
import { isHighProbability, pickBestSetup } from "../api/bzcoyn/setupPick";

const base = { base: "FXVOL20", side: "buy" as const, strategy: "trendline_break_pocket", msnr: false, agreeCount: 1, rr: 1.2, structureOk: true };

describe("high probability pair pick", () => {
  it("rejects a setup that fights H1 structure", () => {
    expect(isHighProbability({ ...base, structureOk: false, msnr: true, rr: 3 })).toBe(false);
  });

  it("accepts MSNR, two agreeing tools, or reward at least twice the risk", () => {
    expect(isHighProbability({ ...base, msnr: true })).toBe(true);
    expect(isHighProbability({ ...base, agreeCount: 2 })).toBe(true);
    expect(isHighProbability({ ...base, rr: 2 })).toBe(true);
    expect(isHighProbability(base)).toBe(false);
  });

  it("picks the stronger pair and ignores the weaker one", () => {
    const best = pickBestSetup([
      { ...base, base: "FLIPX4", rr: 2.1 },
      { ...base, base: "FXVOL60", msnr: true, strategy: "alchemist_msnr", rr: 1.5 },
    ]);
    expect(best?.base).toBe("FXVOL60");
  });
});
