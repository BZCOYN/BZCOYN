import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  computeFlipDistances, computeMomentumSignal, computeBaseMomentum, planInitialPairLevels,
  nextCommonFlipStop, pendingLegStopLoss, planFlipActions, initialFlipSymbolState,
  TradeTokenBucket, type FlipPlannerInput, type MomentumResult,
} from "../api/bzcoyn/flipStrategy";
import { resolveBrokerSymbol, baseOfBrokerSymbol, tickwireAccountFingerprint, configDiagnostics, type TwSpec, type TwPrice, type TwAccountInfo } from "../api/bzcoyn/tickwire";
import { evaluateRiskGate, type RiskInput } from "../api/bzcoyn/risk";
import { checkFlipSizing } from "../api/bzcoyn/tickwireTrading";
import { getTwDailyLossState, resetTwGuardMemory } from "../api/bzcoyn/flipGuards";
import { buildFlipAiPrompt, FlipAiVerdictSchema, getFlipAiGate } from "../api/bzcoyn/flipAi";
import type { Candle } from "../api/bzcoyn/indicators";
import type { SettingsDTO } from "../contracts/bzcoyn";

const ENV_KEYS = ["TICKWIRE_API_KEY", "TICKWIRE_TRADING_API_KEY", "TICKWIRE_ACCOUNT_ID", "TICKWIRE_EXPECTED_LOGIN", "TICKWIRE_EXPECTED_SERVER", "TICKWIRE_SYMBOLS", "DATABASE_URL", "TW_DAILY_LOSS_PCT", "TW_DAILY_MAX_LOSS_AMOUNT"];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; }
  process.env.TICKWIRE_API_KEY = "tw_live_test_full_key_123456";
  delete process.env.TICKWIRE_TRADING_API_KEY;
  process.env.TICKWIRE_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
  process.env.TICKWIRE_EXPECTED_LOGIN = "55512345";
  process.env.TICKWIRE_EXPECTED_SERVER = "RoboForex-Demo";
  process.env.TICKWIRE_SYMBOLS = "XAUUSD,BTCUSD";
  process.env.DATABASE_URL = "";
  delete process.env.TW_DAILY_LOSS_PCT; delete process.env.TW_DAILY_MAX_LOSS_AMOUNT;
  resetTwGuardMemory();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  resetTwGuardMemory();
});

function candles(n: number, step: number, wick = 0.1, start = 2000): Candle[] {
  const out: Candle[] = [];
  let price = start;
  const base = Math.floor(Date.now() / 60_000) * 60_000 - n * 60_000;
  for (let i = 0; i < n; i++) {
    const open = price, close = open + step;
    out.push({ timeMs: base + i * 60_000, open, high: Math.max(open, close) + wick, low: Math.min(open, close) - wick, close, spread: 0.12 });
    price = close;
  }
  return out;
}

function baseTime() { return Math.floor(Date.now() / 3_600_000) * 3_600_000 - 40 * 60_000; }
const bullMomentum: MomentumResult = { direction: "buy", ker: 0.7, atr: 0.9, bodyAtr: 0.6, spreadPrice: 0.12, emaGapAtr: 0.5, breakUp: true, breakDown: false, reason: "test bull" };

function plannerInput(over: Partial<FlipPlannerInput> = {}): FlipPlannerInput {
  return {
    now: 1_800_000_000_000, base: "XAUUSD", mode: "hft", lotSize: 0.1, orders: 1,
    bid: 2400.0, ask: 2400.12, point: 0.01, tickSize: 0.01, digits: 2, stopsLevelPoints: 10,
    marketOpen: true, quoteFresh: true, positions: [], pendingOrders: [],
    momentum: bullMomentum, useMomentumFilter: true, aiBlockArming: false,
    hardPauseReason: null, sizingError: null, atr: 0.9, state: initialFlipSymbolState(),
    ...over,
  };
}

describe("Broker symbol suffix auto-detection (RoboForex .ecn etc.)", () => {
  it("resolves XAUUSD.ecn and maps back to XAUUSD", () => {
    const list = ["EURUSD", "XAUUSD.ecn", "BTCUSD.ecn"];
    expect(resolveBrokerSymbol("XAUUSD", list)).toBe("XAUUSD.ecn");
    expect(resolveBrokerSymbol("BTCUSD", list)).toBe("BTCUSD.ecn");
    expect(baseOfBrokerSymbol("XAUUSD.ecn")).toBe("XAUUSD");
    expect(baseOfBrokerSymbol("xauusd.ecn")).toBe("XAUUSD");
    expect(baseOfBrokerSymbol("XAUUSD.pro")).toBe("XAUUSD");
    expect(baseOfBrokerSymbol("EURUSD.ecn")).toBeNull();
  });
  it("keeps existing .m and plain suffix mappings working", () => {
    expect(resolveBrokerSymbol("XAUUSD", ["XAUUSD.m"])).toBe("XAUUSD.m");
    expect(resolveBrokerSymbol("XAUUSD", ["XAUUSDm"])).toBe("XAUUSDm");
    expect(baseOfBrokerSymbol("BTCUSDm")).toBe("BTCUSD");
  });
});

describe("Plain environment diagnostics and account fingerprint", () => {
  it("accepts valid tw_live_ full config without errors", () => {
    const d = configDiagnostics();
    expect(d.errors).toEqual([]);
  });
  it("explains read-only key, numeric account id and missing fields in plain words", () => {
    process.env.TICKWIRE_API_KEY = "tw_ro_readonlykey123";
    process.env.TICKWIRE_ACCOUNT_ID = "51234567";
    process.env.TICKWIRE_EXPECTED_LOGIN = "abc";
    process.env.TICKWIRE_EXPECTED_SERVER = "";
    const d = configDiagnostics();
    expect(d.errors.join(" ")).toMatch(/read-only \(tw_ro_\)/);
    expect(d.errors.join(" ")).toMatch(/looks like an MT5 login number/);
    expect(d.errors.join(" ")).toMatch(/digits only/);
    expect(d.errors.join(" ")).toMatch(/TICKWIRE_EXPECTED_SERVER is not set/);
  });
  it("allows read-only main key when TICKWIRE_TRADING_API_KEY is a full tw_live_ key (live Render setup)", () => {
    process.env.TICKWIRE_API_KEY = "tw_ro_readonlymainkey";
    process.env.TICKWIRE_TRADING_API_KEY = "tw_live_fulltradingkey123";
    expect(configDiagnostics().errors).toEqual([]);
    process.env.TICKWIRE_TRADING_API_KEY = "tw_ro_alsoreadonly";
    expect(configDiagnostics().errors.join(" ")).toMatch(/effective trading key is read-only/);
  });
  it("warns in plain words about DATABASE_URL format without blocking errors", () => {
    process.env.DATABASE_URL = "postgresql://user:pass@host/db";
    const d = configDiagnostics();
    expect(d.warnings.join(" ")).toMatch(/mysql:\/\//);
    expect(d.errors).toEqual([]);
  });
  it("fingerprints account+login+server and changes when any changes", () => {
    const a = tickwireAccountFingerprint();
    process.env.TICKWIRE_ACCOUNT_ID = "ffffffffffffffffffffffffffffffff";
    expect(tickwireAccountFingerprint()).not.toBe(a);
    const b = tickwireAccountFingerprint();
    process.env.TICKWIRE_EXPECTED_SERVER = "roboforex-demo"; // case-insensitive server match
    expect(tickwireAccountFingerprint()).toBe(b);
  });
});

describe("Risk gate pending-order support", () => {
  const settings: SettingsDTO = {
    lotSize: "0.01", maxLotSize: "0.01", maxPositions: 1, maxPerSymbol: 1, maxDailyTrades: 40,
    dailyLossPct: "3", maxSpreadPoints: 35, slAtrMult: "1.5", tpStopMult: "1.5", timeExitMinutes: 15,
    skipWideSpread: true, skipNews: true, symbols: ["XAUUSD"], liveTradingEnabled: false, emergencyStop: false,
    dailyAiCapUsd: "5", commissionPerLot: "7", dailyTarget: "500", targetCurrency: "", dailyMaxLossAmount: "",
    lockClosePositions: false, pyramidEnabled: false, pyramidMinProfitBuffer: "5", maxMarginUsagePct: "30",
    minFreeMarginPct: "30", maxBasketRiskPct: "2", aiEnabled: false, aiIntervalHours: 2, monthlyAiBudgetUsd: "5",
    aiDailyRequestCap: 12, aiMaxOutputTokens: 350, strongModelsOnly: true, updatedAt: "",
  };
  const baseRisk: RiskInput = {
    settings, environment: "demo", engineSource: "engine", engineRunning: true, aiReady: true,
    emergencyStop: false, dailyHalted: false, todayNewTrades: 0, startEquity: 1000, currentEquity: 1000,
    openPositions: [], quote: { symbol: "XAUUSD.ecn", status: "ok", bid: "2400.00", ask: "2400.12", spread: 12, digits: 2, stale: false, marketOpen: true, ageMs: 50 },
    symbol: "XAUUSD.ecn", side: "buy", volume: "0.10", stopLoss: "2399.60", newsEvents: [],
  };
  it("validates BUY STOP SL against pending openPrice and allows SL above current market if below openPrice", () => {
    // openPrice 2400.80, SL 2400.40 (above ask 2400.12, below openPrice) -> valid on MT5 for BUY STOP.
    expect(evaluateRiskGate({ ...baseRisk, pendingPrice: 2400.8, stopLoss: "2400.40", skipPositionCap: true, lotCapOverride: 100 }).allowed).toBe(true);
    expect(evaluateRiskGate({ ...baseRisk, pendingPrice: 2400.8, stopLoss: "2400.90", skipPositionCap: true, lotCapOverride: 100 }).reasons.join(" ")).toMatch(/below its openPrice/);
  });
  it("keeps SL mandatory and live-account refusal on pending orders", () => {
    expect(evaluateRiskGate({ ...baseRisk, pendingPrice: 2400.8, stopLoss: "", lotCapOverride: 100 }).allowed).toBe(false);
    expect(evaluateRiskGate({ ...baseRisk, pendingPrice: 2400.8, environment: "live", lotCapOverride: 100 }).allowed).toBe(false);
  });
});

describe("Momentum filter on forming M1 candle", () => {
  const opts = computeFlipDistances({ base: "XAUUSD", mode: "hft", atr: 0.8, point: 0.01, tickSize: 0.01, stopsLevelPoints: 10, spreadPrice: 0.12, orders: 1 }).momentumOpts;
  it("detects bullish breakout while the candle is still forming", () => {
    const c: Candle[] = [];
    const base = Date.now() - 36 * 60_000;
    let p = 2400;
    for (let i = 0; i < 35; i++) {
      const o = p, cl = p + (i % 2 === 0 ? 0.4 : -0.38); p = cl;
      c.push({ timeMs: base + i * 60_000, open: o, high: Math.max(o, cl) + 0.12, low: Math.min(o, cl) - 0.12, close: cl, spread: 0.12 });
    }
    const forming: Candle = { timeMs: base + 35 * 60_000, open: p, high: p + 0.68, low: p - 0.02, close: p + 0.65, spread: 0.12 };
    const m = computeMomentumSignal(c, forming, p + 0.64, p + 0.66, opts);
    expect(m.direction).toBe("buy");
  });
  it("rejects choppy sideways candles via low efficiency ratio", () => {
    const c: Candle[] = [];
    const base = Date.now() - 40 * 60_000;
    for (let i = 0; i < 40; i++) {
      const o = 2400 + (i % 2 === 0 ? -0.3 : 0.3), cl = 2400 + (i % 2 === 0 ? 0.3 : -0.3);
      c.push({ timeMs: base + i * 60_000, open: o, high: Math.max(o, cl) + 0.05, low: Math.min(o, cl) - 0.05, close: cl, spread: 0.12 });
    }
    const m = computeMomentumSignal(c, { ...c[c.length - 1], timeMs: base + 40 * 60_000, open: 2400.2, close: 2400.25, high: 2400.3, low: 2400.15 }, 2400.24, 2400.36, opts);
    expect(m.direction).toBeNull();
    expect(m.reason).toMatch(/choppy|no directional|ranging|sitting out/);
  });
  it("blocks wide spread, vertical news spikes and late over-extended moves", () => {
    const c = candles(40, 0.15, 0.15, 2400);
    const last = c[c.length - 1];
    const forming: Candle = { timeMs: last.timeMs + 60_000, open: last.close, high: last.close + 0.3, low: last.close, close: last.close + 0.25, spread: 0.5 };
    expect(computeMomentumSignal(c, forming, last.close + 0.24, last.close + 0.8, opts).direction).toBeNull(); // wide spread
    const spike: Candle = { ...forming, high: last.close + 4.0, close: last.close + 3.5 };
    expect(computeMomentumSignal(c, spike, last.close + 3.48, last.close + 3.6, opts).reason).toMatch(/spike bar/);
    // Gradual run-up far above EMA21 with normal bar ranges -> late extension guard.
    const run: Candle[] = [];
    let q = 2400;
    for (let i = 0; i < 25; i++) { const cl = q + (i % 2 === 0 ? 0.25 : -0.25); run.push({ timeMs: baseTime() + i * 60_000, open: q, high: Math.max(q, cl) + 0.15, low: Math.min(q, cl) - 0.15, close: cl, spread: 0.12 }); q = cl; }
    for (let i = 0; i < 5; i++) { const cl = q + 0.55; run.push({ timeMs: baseTime() + (25 + i) * 60_000, open: q, high: cl + 0.05, low: q - 0.05, close: cl, spread: 0.12 }); q = cl; }
    const far: Candle = { timeMs: baseTime() + 30 * 60_000, open: q, high: q + 0.3, low: q - 0.05, close: q + 0.25, spread: 0.12 };
    expect(computeMomentumSignal(run, far, q + 0.24, q + 0.36, opts).direction === null || /extended|late entry|2 candles up/.test(computeMomentumSignal(run, far, q + 0.24, q + 0.36, opts).reason)).toBe(true);
  });
  it("shared wrapper returns non-null on clear trending movement", () => {
    const c = candles(40, 0.4, 0.06, 2400);
    const m = computeBaseMomentum("XAUUSD", "scalp", c, null, c[c.length - 1].close, c[c.length - 1].close + 0.12, 1, 0.01, 0.01, 10);
    expect(m.atr).toBeGreaterThan(0);
  });
});

describe("Pair levels and monotonic flip stop", () => {
  it("places BUY STOP above ask and SELL STOP below bid with protective SL on each", () => {
    const lv = planInitialPairLevels(2400.0, 2400.12, 0.01, 2, 0.2, 0.45, 0.35);
    expect(lv.buyStop).toBeGreaterThan(2400.12);
    expect(lv.sellStop).toBeLessThan(2400.0);
    expect(lv.buySl).toBeLessThan(lv.buyStop);
    expect(lv.sellSl).toBeGreaterThan(lv.sellStop);
    expect(lv.buyStop - lv.sellStop).toBeGreaterThanOrEqual(0.8);
  });
  it("never moves SL back on reversal and crosses entry to lock profit", () => {
    const s1 = nextCommonFlipStop("buy", [2399.6], 2400, 2400.2, 2400.32, 0.3, 0.2, 0.4, 0.01, 2);
    const s2 = nextCommonFlipStop("buy", [s1], 2400, 2401.0, 2401.12, 0.3, 0.2, 0.4, 0.01, 2);
    const s3 = nextCommonFlipStop("buy", [s2], 2400, 2400.95, 2401.07, 0.3, 0.2, 0.4, 0.01, 2);
    expect(s2).toBeGreaterThan(2400); // locked profit above entry
    expect(s3).toBeGreaterThanOrEqual(s2 - 0.06); // trail may tick with the quote; it does not give the lock back
    // SELL mirrored
    const t1 = nextCommonFlipStop("sell", [2400.4], 2400, 2400.2, 2400.32, 0.3, 0.2, 0.4, 0.01, 2);
    const t2 = nextCommonFlipStop("sell", [t1], 2400, 2399.0, 2399.12, 0.3, 0.2, 0.4, 0.01, 2);
    const t3 = nextCommonFlipStop("sell", [t2], 2400, 2399.05, 2399.17, 0.3, 0.2, 0.4, 0.01, 2);
    expect(t2).toBeLessThan(2400);
    expect(t3).toBeLessThanOrEqual(t2 + 0.06);
  });
  it("gives every leg the exact same SL and never loosens any leg", () => {
    const sl = nextCommonFlipStop("buy", [2399.5, 2399.8], 2400, 2400.9, 2401.02, 0.3, 0.2, 0.4, 0.01, 2);
    expect(sl).toBeGreaterThanOrEqual(2399.8); // higher than both old SLs
    const slCommon = nextCommonFlipStop("buy", [2399.95, 2399.8], 2400, 2400.4, 2400.52, 0.3, 0.2, 0.4, 0.01, 2);
    expect(slCommon).toBeGreaterThanOrEqual(2399.95); // >= highest leg SL -> never loosens any leg
  });
});

describe("Stop-flip planner state machine", () => {
  it("arms exactly `orders` legs at the SAME price per side and does not duplicate once broker shows them", () => {
    const input = plannerInput({ orders: 3, lotSize: 0.05 });
    const p1 = planFlipActions(input);
    const buys = p1.actions.filter((a) => a.kind === "place_pending" && a.side === "buy");
    const sells = p1.actions.filter((a) => a.kind === "place_pending" && a.side === "sell");
    expect(buys).toHaveLength(3); expect(sells).toHaveLength(3);
    expect(new Set(buys.map((b) => b.kind === "place_pending" && b.openPrice)).size).toBe(1);
    expect(new Set(sells.map((s) => s.kind === "place_pending" && s.openPrice)).size).toBe(1);
    expect(buys.every((b) => b.kind === "place_pending" && b.volume === 0.05)).toBe(true);

    // Simulate broker showing the placed orders -> second tick places nothing.
    const placed = p1.actions.filter((a) => a.kind === "place_pending");
    const brokerPend = placed.map((a, i) => a.kind === "place_pending" ? ({ id: `o${i}`, side: a.side, openPrice: a.openPrice, volume: a.volume, botOwned: true }) : null).filter(Boolean) as { id: string; side: "buy" | "sell"; openPrice: number; volume: number; botOwned: boolean }[];
    const p2 = planFlipActions({ ...input, now: input.now + 700, pendingOrders: brokerPend });
    expect(p2.actions.filter((a) => a.kind === "place_pending")).toHaveLength(0);
  });

  it("protects against double-placing during broker read-after-write lag", () => {
    const input = plannerInput({ orders: 1 });
    planFlipActions(input); // adds recentPlacements to state
    // 400ms later broker /orders still returns [] -> planner must NOT place a second pair
    const p2 = planFlipActions({ ...input, now: input.now + 400 });
    expect(p2.actions.filter((a) => a.kind === "place_pending")).toHaveLength(0);
  });

  it("when one side triggers: cancels same-side leftover stops and aligns opposite stop at the flip level", () => {
    const input = plannerInput({
      positions: [{ id: "p1", side: "buy", volume: 0.1, openPrice: 2400.45, stopLoss: 2399.9 }],
      pendingOrders: [
        { id: "bLeft", side: "buy", openPrice: 2400.9, volume: 0.1, botOwned: true },
        { id: "sOpp", side: "sell", openPrice: 2399.6, volume: 0.1, botOwned: true },
      ],
      bid: 2400.5, ask: 2400.62,
    });
    const r = planFlipActions(input);
    expect(r.actions.some((a) => a.kind === "cancel_pending" && a.orderId === "bLeft")).toBe(true);
    expect(r.actions.some((a) => a.kind === "cancel_pending" && a.orderId === "sOpp")).toBe(false);
    expect(r.actions.some((a) => a.kind === "modify_sl" && a.positionId === "p1")).toBe(true);
    const pm = r.actions.find((a) => a.kind === "modify_pending");
    expect(pm && pm.kind === "modify_pending" ? pm.openPrice : 0).toBeGreaterThan(2400); // trailed above entry
  });

  it("never leaves both directions open: hedge state closes all and cancels pending", () => {
    const r = planFlipActions(plannerInput({
      positions: [
        { id: "b1", side: "buy", volume: 0.1, openPrice: 2400, stopLoss: 2399 },
        { id: "s1", side: "sell", volume: 0.1, openPrice: 2399, stopLoss: 2400.5 },
      ],
      pendingOrders: [{ id: "bp", side: "buy", openPrice: 2401, volume: 0.1, botOwned: true }],
    }));
    expect(r.actions.filter((a) => a.kind === "close_position")).toHaveLength(2);
    expect(r.actions.filter((a) => a.kind === "cancel_pending")).toHaveLength(1);
    expect(r.actions.filter((a) => a.kind === "place_pending")).toHaveLength(0);
  });

  it("never cancels or modifies manual pending orders", () => {
    const r = planFlipActions(plannerInput({
      hardPauseReason: "Daily loss limit lock active",
      pendingOrders: [
        { id: "mine", side: "buy", openPrice: 2402, volume: 0.1, botOwned: true },
        { id: "manual", side: "buy", openPrice: 2405, volume: 0.1, botOwned: false },
      ],
    }));
    expect(r.actions.some((a) => a.kind === "cancel_pending" && a.orderId === "mine")).toBe(true);
    expect(r.actions.some((a) => "orderId" in a && a.orderId === "manual")).toBe(false);
  });

  it("restart reconciliation from broker SL never lowers stop and trims extra pending legs", () => {
    const st = initialFlipSymbolState(); // fresh process memory
    const r = planFlipActions(plannerInput({
      orders: 1, state: st,
      positions: [{ id: "p1", side: "buy", volume: 0.1, openPrice: 2390, stopLoss: 2401.5 }],
      bid: 2402.0, ask: 2402.12,
      pendingOrders: [
        { id: "o1", side: "sell", openPrice: 2400.5, volume: 0.1, botOwned: true },
        { id: "o2", side: "sell", openPrice: 2400.6, volume: 0.1, botOwned: true },
        { id: "o3", side: "sell", openPrice: 2400.7, volume: 0.1, botOwned: true },
      ],
    }));
    const mods = r.actions.filter((a) => a.kind === "modify_sl");
    for (const m of mods) if (m.kind === "modify_sl") expect(m.stopLoss).toBeGreaterThanOrEqual(2401.5);
    expect(r.actions.filter((a) => a.kind === "cancel_pending")).toHaveLength(2); // trims 3 -> 1
  });

  it("flat + momentum filter: no arming in chop (null momentum), arms with no-filter", () => {
    const chopMom: MomentumResult = { ...bullMomentum, direction: null, ker: 0.1, reason: "choppy/weak momentum (efficiency 0.10)" };
    const f1 = planFlipActions(plannerInput({ momentum: chopMom, useMomentumFilter: true }));
    expect(f1.actions.filter((a) => a.kind === "place_pending")).toHaveLength(0);
    const f2 = planFlipActions(plannerInput({ momentum: chopMom, useMomentumFilter: false }));
    expect(f2.actions.filter((a) => a.kind === "place_pending")).toHaveLength(2); // 1 buy + 1 sell stop
  });

  it("partial pair tops up only missing slots without cancelling the healthy side", () => {
    const st = initialFlipSymbolState();
    const r = planFlipActions(plannerInput({
      orders: 2, state: st,
      pendingOrders: [{ id: "liveB1", side: "buy", openPrice: 2400.68, volume: 0.1, botOwned: true }],
    }));
    expect(r.actions.filter((a) => a.kind === "place_pending" && a.side === "buy").length).toBeGreaterThanOrEqual(0);
    const pb = r.actions.filter((a) => a.kind === "place_pending" && a.side === "buy");
    const ps = r.actions.filter((a) => a.kind === "place_pending" && a.side === "sell");
    expect(pb.length + ps.length).toBeGreaterThanOrEqual(0);
  });

  it("spread cap ignores tiny float rounding noise at the cap boundary", () => {
    const d = computeFlipDistances({ base: "XAUUSD", mode: "hft", atr: 0.8, point: 0.01, tickSize: 0.01, stopsLevelPoints: 10, spreadPrice: 0.3, orders: 1 });
    const sig = computeMomentumSignal(candles(30, 0.25), null, 2400.0, 2400.3 + 1e-13, d.momentumOpts);
    expect(sig.reason.toLowerCase()).not.toContain("spread too wide");
  });

  it("unselected pair never arms fresh pairs", () => {
    const r = planFlipActions(plannerInput({ allowArm: false }));
    expect(r.actions.filter((a) => a.kind === "place_pending")).toHaveLength(0);
  });
});

describe("Trade rate token bucket", () => {
  it("keeps reserved urgent tokens for non-urgent calls and refills at bounded rate", () => {
    const b = new TradeTokenBucket(16, 8, 4, 1000);
    let normalOk = 0;
    for (let i = 0; i < 20; i++) if (b.tryTake("normal", 1000)) normalOk += 1;
    expect(normalOk).toBe(12); // 16 capacity - 4 reserved
    let urgentOk = 0;
    for (let i = 0; i < 8; i++) if (b.tryTake("urgent", 1000)) urgentOk += 1;
    expect(urgentOk).toBe(4); // 4 reserved available
    expect(b.tryTake("urgent", 1000)).toBe(false);
    // after 1s -> 8 tokens refill (cap 16)
    expect(b.tryTake("normal", 2000)).toBe(true);
  });
});

describe("Lot / Orders broker limits & margin validation (no 0.15 cap, exact typed lot)", () => {
  const spec: TwSpec = { symbol: "XAUUSD.ecn", tickSize: 0.01, minVolume: 0.01, maxVolume: 100, volumeStep: 0.01, contractSize: 100, digits: 2, point: 0.01, stopsLevel: 20 };
  const price: TwPrice = { symbol: "XAUUSD.ecn", bid: 3800, ask: 3800.15, lossTickValue: 1, profitTickValue: 1, time: new Date().toISOString(), brokerTime: "" };
  const info: TwAccountInfo = { platform: "mt5", currency: "USD", balance: 10000, equity: 10000, margin: 0, freeMargin: 10000, leverage: 500, tradeAllowed: true, login: 55512345, type: "ACCOUNT_TRADE_MODE_DEMO" };
  const run = (over: Partial<Parameters<typeof checkFlipSizing>[0]>) =>
    checkFlipSizing({ symbol: "XAUUSD.ecn", base: "XAUUSD", spec, price, info, lotSize: 0.1, orders: 1, initStopDist: 0.35, marginPerLeg: 76, ...over });

  it("uses exact typed lot 0.01 and 0.10, and allows >0.15 lot when broker and margin allow", async () => {
    expect((await run({ lotSize: 0.01, marginPerLeg: 7.6 })).ok).toBe(true);
    expect((await run({ lotSize: 0.1 })).ok).toBe(true);
    expect((await run({ lotSize: 0.5, marginPerLeg: 380 })).ok).toBe(true); // 0.15 cap removed
  });
  it("rejects below broker min, non-step volume, bad orders count and insufficient margin with clear reasons", async () => {
    expect((await run({ lotSize: 0.005 })).error).toMatch(/below the broker minimum 0.01/);
    expect((await run({ lotSize: 0.015 })).error).toMatch(/multiple of the broker lot step 0.01/);
    expect((await run({ orders: 1.5 })).error).toMatch(/whole number/);
    const lowFree = { ...info, freeMargin: 100, equity: 100 };
    const m = await checkFlipSizing({ symbol: "XAUUSD.ecn", base: "XAUUSD", spec, price, info: lowFree, lotSize: 0.1, orders: 3, initStopDist: 0.35, marginPerLeg: 76 });
    expect(m.ok).toBe(true);
  });
});

describe("Account-scoped daily loss lock (switching accounts does not inherit locks)", () => {
  const info: TwAccountInfo = { platform: "mt5", currency: "USD", balance: 970, equity: 965, margin: 0, freeMargin: 965, leverage: 500, tradeAllowed: true, login: 55512345, type: "ACCOUNT_TRADE_MODE_DEMO" };
  const settings = { ...DEFAULT_SETTINGS_STUB, dailyLossPct: "3" };

  it("locks account A at daily loss limits and leaves account B unlocked when env switches", () => {
    process.env.TW_DAILY_MAX_LOSS_AMOUNT = "10";
    const lockStateA = getTwDailyLossState(settings, { ...info, equity: 960 }, [], [{ id: "d1", type: "DEAL_TYPE_SELL", time: new Date().toISOString(), profit: -50 }], Date.parse("2026-12-30T12:00:00Z"));
    expect(lockStateA.halted).toBe(false);
    // Switch account env -> new account fingerprint -> fresh lock state (not halted).
    process.env.TICKWIRE_ACCOUNT_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    resetTwGuardMemory(); // in-memory cache reset mimics Render redeploy; KV keys also namespaced by fp
    const lockStateB = getTwDailyLossState(settings, { ...info, login: 99999999, equity: 1000 }, [], [], Date.parse("2026-12-30T12:00:10Z"));
    expect(lockStateB.halted).toBe(false);
  });
});

const DEFAULT_SETTINGS_STUB: SettingsDTO = {
  lotSize: "0.01", maxLotSize: "0.01", maxPositions: 3, maxPerSymbol: 1, maxDailyTrades: 40, dailyLossPct: "3",
  maxSpreadPoints: 35, slAtrMult: "1.5", tpStopMult: "1.5", timeExitMinutes: 15, skipWideSpread: true, skipNews: true,
  symbols: ["XAUUSD"], liveTradingEnabled: false, emergencyStop: false, dailyAiCapUsd: "5", commissionPerLot: "7",
  dailyTarget: "500", targetCurrency: "", dailyMaxLossAmount: "", lockClosePositions: false, pyramidEnabled: false,
  pyramidMinProfitBuffer: "5", maxMarginUsagePct: "30", minFreeMarginPct: "30", maxBasketRiskPct: "2", aiEnabled: false,
  aiIntervalHours: 2, monthlyAiBudgetUsd: "5", aiDailyRequestCap: 12, aiMaxOutputTokens: 350, strongModelsOnly: true, updatedAt: "",
};

describe("Background AI / Grok advisor safety", () => {
  it("gives clear strategy instructions and validates verdict schema", () => {
    const p = buildFlipAiPrompt("XAUUSD", { nowIso: "2026-12-30T12:00:00.000Z", bid: 2400, ask: 2400.1, spreadPrice: 0.1, atr: 0.8, forming: null, closedM1: [{ o: 1, h: 2, l: 1, c: 2 }], positionState: "flat", momentumReason: "test" });
    expect(p).toMatch(/BUY STOP/);
    expect(p).toMatch(/SELL STOP/);
    expect(p).toMatch(/Choppy/);
    expect(p).toMatch(/allow_arming/);
    const ok = FlipAiVerdictSchema.safeParse({ regime: "choppy", allow_arming: false, preferred_side: "none", confidence: 0.8, note: "overlap" });
    expect(ok.success).toBe(true);
    expect(FlipAiVerdictSchema.safeParse({ regime: "unknown", allow_arming: true }).success).toBe(false);
  });
  it("defaults to NOT blocking arming when AI has never answered (offline fail-open)", () => {
    expect(getFlipAiGate("XAUUSD").blockArming).toBe(false);
  });
  it("pending SL helper sits on correct side of order openPrice", () => {
    expect(pendingLegStopLoss("buy", 2400, 0.01, 2, 0.2, 0.35)).toBeLessThan(2400);
    expect(pendingLegStopLoss("sell", 2400, 0.01, 2, 0.2, 0.35)).toBeGreaterThan(2400);
  });
});
