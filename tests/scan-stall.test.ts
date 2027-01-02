import { describe, expect, it } from "vitest";
import {
  closedM5IsStale,
  coynOrderKey,
  idleReason,
  parseTickwireCandleTime,
  robotCheckDelayed,
} from "../api/bzcoyn/scanHealth";
import { historicalCandleSlots, tw } from "../api/bzcoyn/tickwire";

describe("M5 scan stall guards", () => {
  it("treats a closed M5 bar older than 8 minutes as stale so the robot does not sit on waiting", () => {
    const now = Date.parse("2027-01-02T08:56:00.000Z");
    const freshOpen = Date.parse("2027-01-02T08:50:00.000Z");
    const staleOpen = Date.parse("2027-01-02T08:40:00.000Z");
    expect(closedM5IsStale(freshOpen, now)).toBe(false);
    expect(closedM5IsStale(staleOpen, now)).toBe(true);
  });

  it("parses Tickwire UTC candle times and rejects a missing time", () => {
    expect(parseTickwireCandleTime("2027-01-02T08:50:00.000Z")).toBe(Date.parse("2027-01-02T08:50:00.000Z"));
    expect(Number.isNaN(parseTickwireCandleTime(""))).toBe(true);
    expect(Number.isNaN(parseTickwireCandleTime(null))).toBe(true);
  });

  it("builds one stable order key per pair, bar and lot so a retry cannot duplicate the fill", () => {
    const a = coynOrderKey({ kind: "entry", base: "FLIPX4", strategy: "coyn_structure", barTimeMs: 1_704_067_200_000, chunk: 0.01 });
    const b = coynOrderKey({ kind: "entry", base: "FLIPX4", strategy: "coyn_structure", barTimeMs: 1_704_067_200_000, chunk: 0.01 });
    const nextBar = coynOrderKey({ kind: "entry", base: "FLIPX4", strategy: "coyn_structure", barTimeMs: 1_704_067_500_000, chunk: 0.01 });
    expect(a).toBe(b);
    expect(a).not.toBe(nextBar);
    expect(a.includes("random")).toBe(false);
  });

  it("says plainly why the robot is idle", () => {
    expect(idleReason({ running: true, phase: "Daily loss reached - set a new amount to continue" })).toContain("Daily loss reached");
    expect(idleReason({ running: true, phase: "Account check: Account information unavailable from Tickwire." })).toContain("Account information unavailable");
    expect(idleReason({ running: true, phase: "Scanning · no CP Structure setup on this M5 close.", lastTickAt: new Date().toISOString() })).toContain("no CP Structure setup");
    expect(idleReason({ running: true, phase: "Scanning", lastTickAt: "2027-01-02T08:45:45.000Z", now: Date.parse("2027-01-02T08:52:53.000Z") })).toContain("Robot check delayed");
    expect(robotCheckDelayed("2027-01-02T08:45:45.000Z", Date.parse("2027-01-02T08:52:53.000Z"))).toBe(true);
  });

  it("never runs more than 4 historical candle reads at once", async () => {
    let current = 0;
    let peak = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      current += 1;
      peak = Math.max(peak, current);
      await new Promise((r) => setTimeout(r, 40));
      current -= 1;
      return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    process.env.TICKWIRE_API_KEY = process.env.TICKWIRE_API_KEY || "tw_live_test_key_for_slot_limit";
    process.env.TICKWIRE_ACCOUNT_ID = process.env.TICKWIRE_ACCOUNT_ID || "5eebe6440cb0a7d299e970403bcfeeb0";
    try {
      await Promise.all(Array.from({ length: 10 }, (_, i) => tw.candles("acct", `SYM${i}`, "5m", 10, 2_000).catch(() => [])));
      expect(peak).toBeLessThanOrEqual(4);
      expect(historicalCandleSlots().max).toBe(4);
    } finally {
      globalThis.fetch = original;
    }
  });
});
