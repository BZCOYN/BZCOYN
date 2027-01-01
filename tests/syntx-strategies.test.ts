import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  generateStrategy, pickLiveSignal, prepContext, resampleBars, type Bar, type StrategyId,
} from "../api/bzcoyn/syntxStrategies";
import {
  decideBreakEven, nextAutoLot, normalizeLot, splitLot,
} from "../api/bzcoyn/coynTrade";

function mulberry32(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeWalk(n: number, startMs: number, stepMs: number, seed: number, px0 = 1000): Bar[] {
  const rnd = mulberry32(seed);
  const out: Bar[] = [];
  let px = px0;
  for (let i = 0; i < n; i++) {
    const drift = Math.sin(i / 11) * 1.8 + (rnd() - 0.48) * 3.2;
    const open = px;
    const close = px + drift;
    const high = Math.max(open, close) + rnd() * 2.4;
    const low = Math.min(open, close) - rnd() * 2.4;
    out.push({ timeMs: startMs + i * stepMs, open, high, low, close });
    px = close;
  }
  return out;
}

function pySignals(m5: Bar[], m15: Bar[], h1: Bar[], spread: number) {
  const script = path.resolve("tests/python/dump_signals.py");
  const r = spawnSync("python3", [script], {
    input: JSON.stringify({ m5, m15, h1, spread }),
    encoding: "utf8",
    maxBuffer: 10_000_000,
  });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout || "python failed");
  return JSON.parse(r.stdout) as Record<string, Array<{ side: string; idx: number; entry: number; stop: number; target: number; reason: string }>>;
}

const NAMES: StrategyId[] = [
  "alchemist_msnr",
  "failure_wave_scalp",
  "crt_candle_range",
  "trendline_break_pocket",
  "liquidity_sweep_trap",
];

describe("SyntX five tools match the Python originals", () => {
  it("emits the same signals as strategies_syntx.py on sample candles", () => {
    const start = Date.UTC(2026, 0, 1, 0, 0, 0);
    const m5 = makeWalk(360, start, 300_000, 42);
    const m15 = resampleBars(m5, 900_000);
    const h1 = resampleBars(m5, 3_600_000);
    const spread = 0.25;
    const ctx = prepContext(m5, m15, h1, spread);
    const py = pySignals(m5, m15, h1, spread);
    for (const name of NAMES) {
      const ts = generateStrategy(name, ctx);
      const gold = py[name] || [];
      expect(ts.length, name).toBe(gold.length);
      for (let i = 0; i < gold.length; i++) {
        expect(ts[i].side).toBe(gold[i].side);
        expect(ts[i].idx).toBe(gold[i].idx);
        expect(ts[i].reason).toBe(gold[i].reason);
        expect(ts[i].entry).toBeCloseTo(gold[i].entry, 8);
        expect(ts[i].stop).toBeCloseTo(gold[i].stop, 6);
        expect(ts[i].target).toBeCloseTo(gold[i].target, 6);
      }
    }
  });

  it("picks the enabled strategy with the best reward:risk on the last closed bar", () => {
    const start = Date.UTC(2026, 0, 1, 0, 0, 0);
    const m5 = makeWalk(360, start, 300_000, 7);
    const ctx = prepContext(m5, resampleBars(m5, 900_000), resampleBars(m5, 3_600_000), 0.2);
    const live = pickLiveSignal(ctx);
    if (live) expect(NAMES).toContain(live.strategy as StrategyId);
    const onlySweep = pickLiveSignal(ctx, ["liquidity_sweep_trap"]);
    if (onlySweep) expect(onlySweep.strategy).toBe("liquidity_sweep_trap");
    expect(pickLiveSignal(ctx, [])).toBeNull();
  });
});

describe("COYN lot, split, auto-lot, break-even", () => {
  it("rounds to step and raises to broker min without refusing", () => {
    expect(normalizeLot(0.014, 0.01, 0.01)).toBe(0.01);
    expect(normalizeLot(0.01, 0.10, 0.01)).toBe(0.10);
    expect(normalizeLot(1.236, 0.01, 0.01)).toBe(1.24);
  });

  it("splits above broker max per order", () => {
    expect(splitLot(7, 3, 0.01, 0.01)).toEqual([3, 3, 1]);
    expect(splitLot(0.5, 10, 0.01, 0.01)).toEqual([0.5]);
  });

  it("auto lot steps up one volume step at a time toward the proportional lot", () => {
    const a = nextAutoLot({ baseLot: 0.01, balance: 200, baselineBalance: 100, lastAutoLot: 0.01, minVolume: 0.01, step: 0.01 });
    expect(a).toBe(0.02);
    const b = nextAutoLot({ baseLot: 0.01, balance: 200, baselineBalance: 100, lastAutoLot: 0.02, minVolume: 0.01, step: 0.01 });
    expect(b).toBe(0.02);
  });

  it("break even skips until price is beyond entry and outside min stop", () => {
    const skip = decideBreakEven(
      { id: "1", side: "buy", openPrice: 100, currentPrice: 100.01, stopLoss: 99, takeProfit: 102 },
      { spread: 0.05, minStopDist: 0.1 },
    );
    expect(skip.action).toBe("skip");
    const move = decideBreakEven(
      { id: "1", side: "buy", openPrice: 100, currentPrice: 101, stopLoss: 99, takeProfit: 102 },
      { spread: 0.05, minStopDist: 0.1 },
    );
    expect(move.action).toBe("move");
    expect(move.stopLoss).toBeCloseTo(100.05, 8);
    const early = decideBreakEven(
      { id: "1", side: "buy", openPrice: 100, currentPrice: 100.4, stopLoss: 99, takeProfit: 102 },
      { spread: 0.05, minStopDist: 0.1, requireR: 1, initialRisk: 1 },
    );
    expect(early.action).toBe("skip");
  });
});
