import { describe, it, expect } from "vitest";
import { evaluateRiskGate, findBlockingNews, type RiskInput } from "../api/bzcoyn/risk";
import { ema, atrSeries, runStrategyBacktest, type Candle } from "../api/bzcoyn/indicators";
import type { SettingsDTO } from "../contracts/bzcoyn";

const baseSettings: SettingsDTO = {
  lotSize: "0.01", maxLotSize: "0.01", maxPositions: 3, maxPerSymbol: 1, maxDailyTrades: 40,
  dailyLossPct: "3", maxSpreadPoints: 35, slAtrMult: "1.5", tpStopMult: "1.5", timeExitMinutes: 15,
  skipWideSpread: true, skipNews: true, symbols: ["XAUUSD"], liveTradingEnabled: false, emergencyStop: false,
  dailyAiCapUsd: "5", commissionPerLot: "7", updatedAt: new Date().toISOString(),
};

function baseInput(over: Partial<RiskInput> = {}): RiskInput {
  return {
    settings: { ...baseSettings }, environment: "demo", engineSource: "engine", engineRunning: true, aiReady: true,
    emergencyStop: false, dailyHalted: false, todayNewTrades: 0, startEquity: 1000, currentEquity: 1000,
    openPositions: [],
    quote: { symbol: "XAUUSD", status: "ok", bid: "2000.0", ask: "2000.2", spread: 20, digits: 2, stale: false, marketOpen: true, ageMs: 100 },
    symbol: "XAUUSD", side: "buy", volume: "0.01", stopLoss: "1995.0", takeProfit: "2008.0",
    newsEvents: [], nowMs: Date.parse("2026-12-28T12:00:00Z"),
    ...over,
  };
}

describe("Risk gate", () => {
  it("allows a compliant demo order with SL and fresh quotes", () => {
    expect(evaluateRiskGate(baseInput()).allowed).toBe(true);
  });
  it("enforces lot cap, position count, per-symbol cap and daily trade count", () => {
    const pos = (id: string, symbol: string) => ({ id, brokerPositionId: id, symbol, side: "buy" as const, volume: "0.01", openPrice: null, currentPrice: null, stopLoss: null, takeProfit: null, swap: null, profit: null, openedAt: null, observedAt: "" });
    expect(evaluateRiskGate(baseInput({ volume: "0.05" })).reasons.join(" ")).toMatch(/exceeds the maximum/);
    expect(evaluateRiskGate(baseInput({ openPositions: [pos("1","EURUSD"), pos("2","GBPUSD"), pos("3","USDJPY")] })).reasons.join(" ")).toMatch(/Open position limit/);
    expect(evaluateRiskGate(baseInput({ openPositions: [pos("1","XAUUSD")] })).reasons.join(" ")).toMatch(/per-symbol/);
    expect(evaluateRiskGate(baseInput({ todayNewTrades: 40 })).reasons.join(" ")).toMatch(/Daily new-trade limit/);
  });
  it("never allows missing SL or wide/stale quotes or daily loss breach", () => {
    expect(evaluateRiskGate(baseInput({ stopLoss: "" })).allowed).toBe(false);
    expect(evaluateRiskGate(baseInput({ quote: { ...baseInput().quote!, stale: true } })).allowed).toBe(false);
    expect(evaluateRiskGate(baseInput({ quote: { ...baseInput().quote!, spread: 80 } })).allowed).toBe(false);
    expect(evaluateRiskGate(baseInput({ currentEquity: 965 })).reasons.join(" ")).toMatch(/Daily loss/);
  });
  it("blocks live/unconfirmed accounts unless switch ON and confirmed", () => {
    const r1 = evaluateRiskGate(baseInput({ environment: "live", confirmLive: true })).reasons.join(" ");
    expect(r1).toMatch(/LIVE broker account/);
    const r2 = evaluateRiskGate(baseInput({ environment: null, confirmLive: true })).allowed;
    expect(r2).toBe(false);
    const r3 = evaluateRiskGate(baseInput({ environment: "live", confirmLive: true, settings: { ...baseSettings, liveTradingEnabled: true } }));
    expect(r3.allowed).toBe(true);
  });
  it("emergency stop and engine AI/news fail-safe always block automatic entries", () => {
    expect(evaluateRiskGate(baseInput({ emergencyStop: true })).allowed).toBe(false);
    expect(evaluateRiskGate(baseInput({ aiReady: false })).allowed).toBe(false);
    expect(evaluateRiskGate(baseInput({ newsEvents: null })).allowed).toBe(false);
    // manual ticket is not blocked by an unavailable news feed, but still needs SL
    expect(evaluateRiskGate(baseInput({ engineSource: "manual", newsEvents: null })).allowed).toBe(true);
  });
  it("finds high-impact news inside the window", () => {
    const now = Date.parse("2026-12-28T12:00:00Z");
    const ev = { id: "1", title: "US CPI", occurredAt: "2026-12-28T12:10:00Z", currency: "USD", impact: "high" as const };
    expect(findBlockingNews([ev], "XAUUSD", now)).not.toBeNull();
    expect(findBlockingNews([ev], "EURUSD", now)).not.toBeNull();
  });
});

describe("Indicators & backtest", () => {
  it("computes EMA and ATR series", () => {
    const vals = Array.from({ length: 30 }, (_, i) => i + 1);
    const e = ema(vals, 10);
    expect(e[8]).toBeNull();
    expect(e[29]).toBeGreaterThan(25);
    const candles: Candle[] = vals.map((v) => ({ timeMs: v * 60_000, open: v, high: v + 2, low: v - 2, close: v + 1, spread: 0.2 }));
    expect(atrSeries(candles, 14)[14]).toBeGreaterThan(0);
  });
  it("backtests deterministically on historical candles with spread and commission deducted", () => {
    const candles: Candle[] = [];
    const base = Date.UTC(2026, 11, 15);
    let price = 2000;
    for (let i = 0; i < 1800; i++) {
      const close = 2000 + i * 0.3 + Math.sin((i / 9) * Math.PI * 2) * 9;
      candles.push({ timeMs: base + i * 60_000, open: price, high: Math.max(price, close) + 1.8, low: Math.min(price, close) - 1.8, close, spread: 0.22 });
      price = close;
    }
    // Simulate broker M5 history fetched separately (covers EMA200 warmup)
    const m5: Candle[] = [];
    for (let b = 0; b < 360; b++) {
      const slice = candles.slice(b * 5, b * 5 + 5);
      m5.push({ timeMs: slice[0].timeMs, open: slice[0].open, high: Math.max(...slice.map((c) => c.high)), low: Math.min(...slice.map((c) => c.low)), close: slice[4].close, spread: 0.22 });
    }
    const m1Window = candles.slice(300, 1300); // 1000 M1 bars (fxapis max count)
    const res = runStrategyBacktest(m1Window, 0.01, 2, {
      lotSize: 0.01, contractSize: 100, slAtrMult: 1.5, tpStopMult: 1.5, timeExitMinutes: 15,
      commissionPerLot: 7, defaultSpreadPoints: 22,
    }, null, "USD", m5);
    expect(res.trades.length).toBeGreaterThan(0);
    expect(Number.isFinite(res.trades.reduce((a, t) => a + t.netPoints, 0))).toBe(true);
    for (const t of res.trades) {
      expect(t.exitTimeMs).toBeGreaterThanOrEqual(t.entryTimeMs);
      expect(Number.isFinite(t.stopLoss)).toBe(true);
    }
  });
});
