import { describe, it, expect } from "vitest";
import type { Candle } from "../api/bzcoyn/indicators";
import {
  findZones, buildZoneMap, planEagleLevels, evaluateEagleSignal, sizeScalpPosition,
  evaluateScalpExit, evaluateScalpDayLock, johannesburgDayKey, runEagleScalpBacktest,
  type Zone, type EagleSignalDraft,
} from "../api/bzcoyn/eagleScalp";
import { isBotManagedPosition } from "../api/bzcoyn/tickwireBot";

const T0 = Date.UTC(2026, 11, 18, 0, 0, 0);
function mkCandle(i: number, tfMs: number, o: number, h: number, l: number, c: number, spread = 0.2): Candle {
  return { timeMs: T0 + i * tfMs, open: o, high: h, low: l, close: c, spread };
}
function mkZone(low: number, high: number, over: Partial<Zone> = {}): Zone {
  return {
    id: `test-${low}-${high}`, low, high, touches: 3, timeframe: "H1", confluenceTfs: ["H1"],
    role: "low", weight: 60, firstTouchMs: T0, lastTouchMs: T0 + 40 * 60_000, ...over,
  };
}

/** Smooth M5 baseline with ATR ~1.2 around a base price. */
function m5Base(n: number, basePrice = 2002.5): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const mid = basePrice + Math.sin(i / 5) * 0.3;
    out.push(mkCandle(i, 300_000, mid, mid + 0.65, mid - 0.65, mid, 0.2));
  }
  return out;
}

function m1Base(n: number, price = 2002.5): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) out.push(mkCandle(i, 60_000, price, price + 0.35, price - 0.35, price, 0.2));
  return out;
}

describe("Eagle Way zone rectangles", () => {
  it("never treats a single touch as a rectangle, and merges adjacent bars into one touch", () => {
    const cs: Candle[] = [];
    for (let i = 0; i < 50; i++) cs.push(mkCandle(i, 900_000, 1989, 1990, 1988, 1989, 0.2));
    // One isolated spike into a level.
    cs[20] = mkCandle(20, 900_000, 1989, 2000, 1988.5, 1989, 0.2);
    expect(findZones(cs, "M15").filter((z) => z.high > 1995)).toHaveLength(0);

    // A second touch 12 bars later creates a valid 2-touch rectangle.
    cs[32] = mkCandle(32, 900_000, 1989, 2000.2, 1988.5, 1989, 0.2);
    const zones = findZones(cs, "M15");
    const found = zones.find((z) => z.low > 1999 && z.high < 2001.5);
    expect(found).toBeTruthy();
    expect(found!.touches).toBeGreaterThanOrEqual(2);
    expect(found!.high).toBeGreaterThan(found!.low);
  });

  it("builds a confluence zone map weighted toward higher timeframes", () => {
    const h1: Candle[] = [];
    for (let i = 0; i < 80; i++) {
      const peak = i % 16 === 4;
      const h = peak ? 2050 + (i % 3) * 0.4 : 2042 + Math.sin(i) * 0.6;
      h1.push(mkCandle(i, 3_600_000, h - 2, h, h - 4, h - 1));
    }
    const map = buildZoneMap({ h1 }, 10);
    expect(map.length).toBeGreaterThan(0);
    expect(map.every((z) => z.high > z.low && z.touches >= 2)).toBe(true);
  });
});

describe("Eagle Way entries: respect, disrespect, confirmation", () => {
  const z = mkZone(2000.5, 2001.5);

  function respectBuyBars() {
    const m1 = m1Base(40, 2002.6);
    // Reaction bar touches zone [2000.5,2001.5] and closes back above it.
    m1[38] = mkCandle(38, 60_000, 2002.2, 2002.5, 2001.0, 2002.3, 0.2);
    // Second confirming candle closes ABOVE reaction high (2002.5).
    m1[39] = mkCandle(39, 60_000, 2002.3, 2002.9, 2002.25, 2002.8, 0.2);
    return m1;
  }

  it("Respect BUY: touch + close above zone + second candle close above reaction high; SL below zone", () => {
    const m1 = respectBuyBars();
    const ev = evaluateEagleSignal({ m1, m5: m5Base(40), zones: [z], bias: "buy", point: 0.01, digits: 2, spreadPrice: 0.2 });
    expect(ev.signal).not.toBeNull();
    const s = ev.signal!;
    expect(s.direction).toBe("buy");
    expect(s.kind).toBe("respect");
    expect(s.stopLoss).toBeLessThan(z.low);
    expect(s.takeProfit).toBeGreaterThan(m1[39].close);
    expect(s.candleTimeMs).toBe(m1[39].timeMs);
    expect(s.rewardRatio).toBeGreaterThanOrEqual(1.2);
  });

  it("rejects respect BUY when the second candle fails to confirm beyond the reaction high", () => {
    const m1 = respectBuyBars();
    m1[39] = mkCandle(39, 60_000, 2002.3, 2002.45, 2002.1, 2002.3, 0.2); // no close above 2002.5
    const ev = evaluateEagleSignal({ m1, m5: m5Base(40), zones: [z], bias: "buy", point: 0.01, digits: 2, spreadPrice: 0.2 });
    expect(ev.signal).toBeNull();
  });

  it("rejects respect BUY when candle only wicks into zone and closes back inside/below the zone", () => {
    const m1 = m1Base(40, 2002.6);
    m1[38] = mkCandle(38, 60_000, 2001.4, 2001.6, 2000.8, 2001.2, 0.2); // close below z.high 2001.5
    m1[39] = mkCandle(39, 60_000, 2001.2, 2002.2, 2001.1, 2002.0, 0.2);
    const ev = evaluateEagleSignal({ m1, m5: m5Base(40), zones: [z], bias: "buy", point: 0.01, digits: 2, spreadPrice: 0.2 });
    expect(ev.signal).toBeNull();
  });

  it("Respect SELL mirror: close below rectangle then close below reaction low, SL above zone", () => {
    const m1 = m1Base(40, 1999.5);
    m1[38] = mkCandle(38, 60_000, 2000.2, 2001.4, 1999.2, 1999.6, 0.2); // touched z.low, closed below z.low 2000.5
    m1[39] = mkCandle(39, 60_000, 1999.6, 1999.65, 1998.7, 1998.8, 0.2); // closed below r.low 1999.2
    const ev = evaluateEagleSignal({ m1, m5: m5Base(40), zones: [z], bias: "sell", point: 0.01, digits: 2, spreadPrice: 0.2 });
    expect(ev.signal).not.toBeNull();
    expect(ev.signal!.direction).toBe("sell");
    expect(ev.signal!.stopLoss).toBeGreaterThan(z.high);
    expect(ev.signal!.takeProfit).toBeLessThan(m1[39].close);
  });

  it("Respect SELL respects higher-timeframe bullish bias (blocked when bias is buy)", () => {
    const m1 = m1Base(40, 1999.5);
    m1[38] = mkCandle(38, 60_000, 2000.2, 2001.4, 1999.2, 1999.6, 0.2);
    m1[39] = mkCandle(39, 60_000, 1999.6, 1999.65, 1998.7, 1998.8, 0.2);
    const ev = evaluateEagleSignal({ m1, m5: m5Base(40), zones: [z], bias: "buy", point: 0.01, digits: 2, spreadPrice: 0.2 });
    expect(ev.signal).toBeNull();
  });

  it("Disrespect BUY: real crossing close through rectangle plus confirming close above break close", () => {
    const m1 = m1Base(40, 2000.8);
    m1[38] = mkCandle(38, 60_000, 2001.0, 2002.5, 2000.9, 2002.3, 0.2); // prev close (2000.8) <= z.high, breaks above
    m1[39] = mkCandle(39, 60_000, 2002.3, 2002.85, 2002.2, 2002.75, 0.2);
    const ev = evaluateEagleSignal({ m1, m5: m5Base(40), zones: [z], bias: "buy", point: 0.01, digits: 2, spreadPrice: 0.2 });
    expect(ev.signal).not.toBeNull();
    expect(ev.signal!.kind).toBe("disrespect");
    expect(ev.signal!.direction).toBe("buy");
    expect(ev.signal!.stopLoss).toBeLessThan(z.low);
  });

  it("no fake disrespect when price was ALREADY above the rectangle", () => {
    const m1 = m1Base(40, 2002.2); // all closes already above z.high 2001.5
    m1[38] = mkCandle(38, 60_000, 2002.1, 2002.7, 2001.9, 2002.6, 0.2);
    m1[39] = mkCandle(39, 60_000, 2002.6, 2003.0, 2002.5, 2002.9, 0.2);
    const ev = evaluateEagleSignal({ m1, m5: m5Base(40), zones: [z], bias: "buy", point: 0.01, digits: 2, spreadPrice: 0.2 });
    expect(ev.signal).toBeNull();
  });

  it("blocks trades when the next opposing rectangle leaves less than 1.2R room", () => {
    const m1 = respectBuyBars();
    const opposing = mkZone(2003.2, 2004.5, { role: "high", weight: 50 });
    const ev = evaluateEagleSignal({ m1, m5: m5Base(40), zones: [z, opposing], bias: "buy", point: 0.01, digits: 2, spreadPrice: 0.2 });
    expect(ev.signal).toBeNull();
    expect(ev.note.toLowerCase()).toContain("room");
  });

  it("skips overly wide structural stops instead of pulling SL inside the rectangle", () => {
    const farZone = mkZone(1988, 1990);
    const draft: EagleSignalDraft = { direction: "buy", kind: "respect", zone: farZone, stop: 1987, reason: "test" };
    const lv = planEagleLevels({ side: "buy", entry: 2002, point: 0.01, digits: 2, spread: 0.2, atrM5: 2, draft, zones: [farZone] });
    expect(lv.ok).toBe(false); // 15-point stop > 2.8 ATR (5.6): never shrink SL into zone
    expect(lv.stopLoss).toBeLessThan(farZone.low);
  });

  it("hops out BEFORE a nearby opposing zone by capping TP at that zone", () => {
    const draft: EagleSignalDraft = { direction: "buy", kind: "respect", zone: z, stop: 1999.5, reason: "test" };
    const opp = mkZone(2007, 2009, { role: "high" });
    const lv = planEagleLevels({ side: "buy", entry: 2002.5, point: 0.01, digits: 2, spread: 0.2, atrM5: 2, draft, zones: [z, opp], tpStopMult: 1.5 });
    expect(lv.ok).toBe(true);
    expect(lv.takeProfit).toBeLessThan(opp.low); // exits ahead of the next rectangle
    expect(lv.takeProfit).toBeGreaterThan(2002.5);
  });
});

describe("Scalp sizing and position management", () => {
  it("sizes lots by SL risk and NEVER exceeds the 0.01 cap even on a huge account", () => {
    const sz = sizeScalpPosition({ equity: 1_000_000, minVolume: 0.01, volumeStep: 0.01, maxVolume: 50, tickSize: 0.01, tickValue: 1, stopDistance: 3, maxLotCap: 0.01 });
    expect(sz.ok).toBe(true);
    expect(sz.volume).toBe(0.01);
  });

  it("skips when minimum-lot SL risk exceeds the small-account risk allowance", () => {
    const sz = sizeScalpPosition({ equity: 500, minVolume: 0.01, volumeStep: 0.01, maxVolume: 50, tickSize: 0.01, tickValue: 10, stopDistance: 10, maxLotCap: 0.01, riskPerTradePct: 1, minLotMaxRiskPct: 1.5 });
    // lossPerLot = 10/0.01 * 10 = 10,000 -> min lot risk 100 > 1.5% of 500 (7.5)
    expect(sz.ok).toBe(false);
    expect(sz.error).toContain("risk budget");
  });

  it("moves SL to break-even in profit, never loosens it, and exits stalled/max-hold scalps", () => {
    const be = evaluateScalpExit({
      isSell: false, openPrice: 2000, currentPrice: 2007, stopLoss: 1990, takeProfit: 2012,
      netProfit: 7, ageMs: 6 * 60_000, atrM1: 1, spreadPrice: 0.2, minStopDist: 0.7, point: 0.01, digits: 2, timeExitMinutes: 15,
    });
    expect(be.action).toBe("modify");
    expect(be.stopLoss!).toBeGreaterThan(2000); // break-even + cost buffer

    const back = evaluateScalpExit({
      isSell: false, openPrice: 2000, currentPrice: 2005.5, stopLoss: be.stopLoss!, takeProfit: 2012,
      netProfit: 5.5, ageMs: 7 * 60_000, atrM1: 1, spreadPrice: 0.2, minStopDist: 0.7, point: 0.01, digits: 2, timeExitMinutes: 15,
    });
    expect(back.action).toBe("hold"); // never loosens SL backwards

    const stalled = evaluateScalpExit({
      isSell: false, openPrice: 2000, currentPrice: 2000.3, stopLoss: 1995, takeProfit: 2007.5,
      netProfit: 0.3, ageMs: 16 * 60_000, atrM1: 1, spreadPrice: 0.2, minStopDist: 0.7, point: 0.01, digits: 2, timeExitMinutes: 15,
    });
    expect(stalled.action).toBe("close"); // stalled scalp time exit, not a swing hold

    const maxHold = evaluateScalpExit({
      isSell: false, openPrice: 2000, currentPrice: 2003, stopLoss: 2000.2, takeProfit: 2012,
      netProfit: 3, ageMs: 41 * 60_000, atrM1: 1, spreadPrice: 0.2, minStopDist: 0.7, point: 0.01, digits: 2, timeExitMinutes: 20, maxHoldMinutes: 40,
    });
    expect(maxHold.action).toBe("close");
  });

  it("never manages or closes manual trades — only BZCOYN bot comments on allowed bases", () => {
    expect(isBotManagedPosition({ symbol: "XAUUSD.m", comment: "BZCOYN 1.0" })).toBe(true);
    expect(isBotManagedPosition({ symbol: "XAUUSD.m", comment: "" })).toBe(false);
    expect(isBotManagedPosition({ symbol: "XAUUSD.m", comment: "manual scalp" })).toBe(false);
    expect(isBotManagedPosition({ symbol: "EURUSD.m", comment: "BZCOYN 1.0" })).toBe(false);
  });
});

describe("Daily lock and backtest integrity", () => {
  it("latches daily loss lock for the whole Johannesburg day even if equity bounces back", () => {
    const t1 = new Date("2026-12-28T12:00:00Z");
    const locked = evaluateScalpDayLock({ now: t1, startEquity: 1000, equity: 965, dailyLossPct: 3, existing: null });
    expect(locked.lossLocked).toBe(true);
    const later = evaluateScalpDayLock({ now: new Date("2026-12-28T18:00:00Z"), startEquity: 1000, equity: 1020, dailyLossPct: 3, existing: locked });
    expect(later.lossLocked).toBe(true); // cannot unlock by bouncing back
    const nextDay = evaluateScalpDayLock({ now: new Date("2026-12-28T22:30:00Z"), startEquity: 1015, equity: 1015, dailyLossPct: 3, existing: locked });
    expect(johannesburgDayKey(new Date("2026-12-28T22:30:00Z"))).toBe("2026-12-29"); // midnight JHB
    expect(nextDay.lossLocked).toBe(false);
    expect(nextDay.startEquity).toBe(1015);
  });

  it("runs deterministic, non-lookahead backtests on real-shaped candle series", () => {
    const n = 900;
    const m1: Candle[] = [];
    let price = 2000;
    for (let i = 0; i < n; i++) {
      const wave = 2000 + 8 * Math.sin(i / 38) + 3 * Math.sin(i / 11);
      const o = price, c = wave + Math.sin(i * 1.7) * 0.4;
      m1.push(mkCandle(i, 60_000, o, Math.max(o, c) + 0.6, Math.min(o, c) - 0.6, c, 0.2));
      price = c;
    }
    // Aggregate from exact epoch buckets over a wider span (incl. pre-history HTF bars).
    const agg = (tfMs: number, spanBack: number): Candle[] => {
      const startB = Math.floor((T0 - spanBack) / tfMs), endB = Math.floor((m1[m1.length - 1].timeMs) / tfMs);
      const byBucket = new Map<number, Candle[]>();
      for (const c of m1) {
        const b = Math.floor(c.timeMs / tfMs);
        const arr = byBucket.get(b) || [];
        arr.push(c);
        byBucket.set(b, arr);
      }
      const out: Candle[] = [];
      for (let b = startB; b <= endB; b++) {
        const rows = byBucket.get(b);
        if (!rows?.length) continue;
        const t = b * tfMs;
        out.push({ timeMs: t, open: rows[0].open, high: Math.max(...rows.map((x) => x.high)), low: Math.min(...rows.map((x) => x.low)), close: rows[rows.length - 1].close, spread: 0.2 });
      }
      return out;
    };
    const m5 = agg(300_000, 40 * 3_600_000), m15 = agg(900_000, 40 * 3_600_000), h1 = agg(3_600_000, 30 * 86_400_000), h4 = agg(14_400_000, 90 * 86_400_000), d1 = agg(86_400_000, 200 * 86_400_000);
    const args = { m1, m5, m15, h1, h4, d1, point: 0.01, digits: 2, spreadPrice: 0.2, tickValuePerPricePerUnit: 100, lotSize: 0.01 };
    const a = runEagleScalpBacktest(args), b = runEagleScalpBacktest(args);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b)); // deterministic
    for (const t of a.trades) {
      expect(t.exitTimeMs).toBeGreaterThanOrEqual(t.entryTimeMs);
      if (t.side === "buy") { expect(t.initialSl).toBeLessThan(t.entryPrice); expect(t.takeProfit).toBeGreaterThan(t.entryPrice); }
      else { expect(t.initialSl).toBeGreaterThan(t.entryPrice); expect(t.takeProfit).toBeLessThan(t.entryPrice); }
      expect(Number.isFinite(t.netPoints)).toBe(true);
    }
  });
});
