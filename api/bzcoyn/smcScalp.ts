/**
 * SMC scalper from the user's stack:
 * 15M bias (structure + 200 EMA) → 5M liquidity sweep → 1M FVG + 9/21 EMA trigger.
 * Session: London open 10:00–12:00 SAST or London–NY 15:00–19:00 SAST.
 */
import type { Candle } from "./indicators";
import { tw, tickwireConfig, type TwCandle } from "./tickwire";
import { cachedLoad } from "./cache";

export type SmcSide = "buy" | "sell" | null;

export interface SmcSignal {
  direction: SmcSide;
  reason: string;
  limitPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  inZone: boolean;
}

function ema(values: number[], period: number): number[] {
  const out: number[] = [];
  const k = 2 / (period + 1);
  let prev = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[i] : values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function mapCandle(c: TwCandle): Candle {
  return { timeMs: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close, spread: c.spread ?? 0 };
}

async function loadTf(symbol: string, tf: "15m" | "5m" | "1m", count: number): Promise<Candle[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(
    `tw:candles:${id}:${symbol}:${tf}`,
    12_000,
    () => tw.candles(id, symbol, tf, count, 6_000).then((rows) => rows.map(mapCandle).sort((a, b) => a.timeMs - b.timeMs)),
    { timeoutMs: 7_000, staleForMs: 45_000 },
  ).then((all) => all.filter((c) => Number.isFinite(c.timeMs)).slice(-count)).catch(() => [] as Candle[]);
}

/** SAST = UTC+2. Allowed windows: 10:00–12:00 and 15:00–19:00. */
export function inSmcSession(now = new Date()): boolean {
  const sast = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const mins = sast.getUTCHours() * 60 + sast.getUTCMinutes();
  const london = mins >= 10 * 60 && mins < 12 * 60;
  const overlap = mins >= 15 * 60 && mins < 19 * 60;
  return london || overlap;
}

function bias15(bars: Candle[]): SmcSide {
  if (bars.length < 30) return null;
  const closes = bars.map((b) => b.close);
  const e200 = ema(closes, Math.min(200, closes.length));
  const last = bars[bars.length - 1];
  const recent = bars.slice(-8);
  let hh = 0, hl = 0, lh = 0, ll = 0;
  for (let i = 1; i < recent.length; i++) {
    if (recent[i].high > recent[i - 1].high) hh++;
    if (recent[i].low > recent[i - 1].low) hl++;
    if (recent[i].high < recent[i - 1].high) lh++;
    if (recent[i].low < recent[i - 1].low) ll++;
  }
  const above = last.close > e200[e200.length - 1];
  if (hh >= 3 && hl >= 2 && above) return "buy";
  if (lh >= 3 && ll >= 2 && !above) return "sell";
  return null;
}

function findFvg(bars: Candle[], side: SmcSide): { edge: number; stop: number } | null {
  if (!side || bars.length < 5) return null;
  for (let i = bars.length - 3; i >= Math.max(2, bars.length - 12); i--) {
    const a = bars[i - 2], c = bars[i];
    if (side === "buy" && a.high < c.low) return { edge: c.low, stop: Math.min(a.low, bars[i - 1].low) };
    if (side === "sell" && a.low > c.high) return { edge: c.high, stop: Math.max(a.high, bars[i - 1].high) };
  }
  return null;
}

function swept(bars: Candle[], side: SmcSide): boolean {
  if (!side || bars.length < 10) return false;
  const look = bars.slice(-12, -1);
  const last = bars[bars.length - 1];
  const hi = Math.max(...look.map((b) => b.high));
  const lo = Math.min(...look.map((b) => b.low));
  if (side === "buy") return last.low < lo && last.close > lo;
  return last.high > hi && last.close < hi;
}

function emaCross(bars: Candle[], side: SmcSide): boolean {
  if (!side || bars.length < 25) return false;
  const closes = bars.map((b) => b.close);
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const i = closes.length - 1;
  return side === "buy" ? e9[i] > e21[i] : e9[i] < e21[i];
}

export async function computeSmcLive(
  symbol: string,
  bid: number,
  ask: number,
  tickSize: number,
  digits: number,
): Promise<SmcSignal> {
  if (!inSmcSession()) {
    return { direction: null, reason: "Outside SMC session (10–12 or 15–19 SAST)", limitPrice: null, stopLoss: null, takeProfit: null, inZone: false };
  }
  const [m15, m5, m1] = await Promise.all([
    loadTf(symbol, "15m", 80),
    loadTf(symbol, "5m", 60),
    loadTf(symbol, "1m", 40),
  ]);
  const direction = bias15(m15);
  if (!direction) return { direction: null, reason: "No 15M bias", limitPrice: null, stopLoss: null, takeProfit: null, inZone: false };
  if (!swept(m5, direction)) return { direction, reason: `15M ${direction}, waiting for 5M sweep`, limitPrice: null, stopLoss: null, takeProfit: null, inZone: false };
  const fvg = findFvg(m1, direction);
  if (!fvg) return { direction, reason: `Sweep seen, no 1M FVG yet`, limitPrice: null, stopLoss: null, takeProfit: null, inZone: false };
  if (!emaCross(m1, direction)) return { direction, reason: "FVG present, 9/21 not aligned", limitPrice: null, stopLoss: null, takeProfit: null, inZone: false };

  const mid = (bid + ask) / 2;
  const risk = Math.max(Math.abs(fvg.edge - fvg.stop), tickSize * 20);
  const stopLoss = direction === "buy" ? fvg.stop - tickSize * 2 : fvg.stop + tickSize * 2;
  const takeProfit = direction === "buy" ? fvg.edge + risk * 1.5 : fvg.edge - risk * 1.5;
  const near = Math.max((ask - bid) * 2, tickSize * 15);
  const inZone = direction === "buy" ? ask <= fvg.edge + near : bid >= fvg.edge - near;
  return {
    direction,
    reason: `SMC ${direction} · 15M bias + 5M sweep + 1M FVG`,
    limitPrice: Number(fvg.edge.toFixed(digits)),
    stopLoss: Number(stopLoss.toFixed(digits)),
    takeProfit: Number(takeProfit.toFixed(digits)),
    inZone,
  };
}
