/**
 * Eagle Way scalping strategy (pure functions + live helper).
 *
 * Higher timeframe (H1) sets direction only (continuation).
 * M15 / M5 mark the zones where price has touched.
 * When price is near a zone in the trend direction, place a limit order
 * (BUY LIMIT below / SELL LIMIT above) so the entry waits for the retest.
 * Stop goes beyond the zone. Target is a short scalp (next swing or fixed R).
 *
 * No HFT stop-flip. No mixed strategies.
 */
import type { Candle } from "./indicators";
import { tw, tickwireConfig, type TwCandle } from "./tickwire";
import { cachedLoad } from "./cache";

export type EagleSide = "buy" | "sell" | null;

export interface EagleZone {
  side: "buy" | "sell";
  price: number;       // zone price (demand low or supply high)
  strength: number;    // how many touches / how recent
}

export interface EagleSignal {
  direction: EagleSide;
  reason: string;
  zone: EagleZone | null;
  limitPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  atr: number;
}

function atr(bars: Candle[], period = 14): number {
  if (bars.length < 2) return 0;
  let sum = 0;
  const start = Math.max(1, bars.length - period);
  for (let i = start; i < bars.length; i++) {
    const c = bars[i], p = bars[i - 1].close;
    sum += Math.max(c.high - c.low, Math.abs(c.high - p), Math.abs(c.low - p));
  }
  return sum / Math.min(period, bars.length - 1) || 0;
}

/** Simple H1 trend: higher highs + higher lows = up, opposite = down. */
export function higherTimeframeTrend(h1: Candle[]): EagleSide {
  if (h1.length < 8) return null;
  const recent = h1.slice(-6);
  let hh = 0, hl = 0, lh = 0, ll = 0;
  for (let i = 1; i < recent.length; i++) {
    if (recent[i].high > recent[i - 1].high) hh++;
    if (recent[i].low > recent[i - 1].low) hl++;
    if (recent[i].high < recent[i - 1].high) lh++;
    if (recent[i].low < recent[i - 1].low) ll++;
  }
  if (hh >= 3 && hl >= 2) return "buy";
  if (lh >= 3 && ll >= 2) return "sell";
  const avg = recent.reduce((s, c) => s + c.close, 0) / recent.length;
  const last = recent[recent.length - 1].close;
  if (last > avg * 1.001) return "buy";
  if (last < avg * 0.999) return "sell";
  return null;
}

/** Find recent swing lows (demand) and highs (supply) on M5 or M15. */
export function findZones(bars: Candle[], lookback = 30): EagleZone[] {
  const zones: EagleZone[] = [];
  const start = Math.max(2, bars.length - lookback);
  for (let i = start; i < bars.length - 2; i++) {
    const b = bars[i];
    if (b.low < bars[i - 1].low && b.low < bars[i + 1].low && b.low <= bars[i - 2].low) {
      zones.push({ side: "buy", price: b.low, strength: 1 });
    }
    if (b.high > bars[i - 1].high && b.high > bars[i + 1].high && b.high >= bars[i - 2].high) {
      zones.push({ side: "sell", price: b.high, strength: 1 });
    }
  }
  const merged: EagleZone[] = [];
  for (const z of zones) {
    const near = merged.find((m) => m.side === z.side && Math.abs(m.price - z.price) / z.price < 0.0015);
    if (near) {
      near.price = (near.price + z.price) / 2;
      near.strength += 1;
    } else {
      merged.push({ ...z });
    }
  }
  return merged.sort((a, b) => b.strength - a.strength).slice(0, 4);
}

export interface EagleInput {
  h1: Candle[];
  m15: Candle[];
  m5: Candle[];
  bid: number;
  ask: number;
  point: number;
  tickSize: number;
  digits: number;
  stopsLevelPoints?: number | null;
}

function roundToTick(price: number, tickSize: number, digits: number, mode: "up" | "down" | "nearest" = "nearest"): number {
  const ts = tickSize > 0 ? tickSize : Math.pow(10, -digits);
  const q = price / ts;
  const n = mode === "up" ? Math.ceil(q - 1e-7) : mode === "down" ? Math.floor(q + 1e-7) : Math.round(q);
  return Number((n * ts).toFixed(digits));
}

/**
 * Eagle Way signal.
 * - Direction from H1.
 * - Zone from M15/M5 that price is approaching or touching.
 * - Limit order at the zone (BUY LIMIT below current for demand, SELL LIMIT above for supply).
 * - Stop beyond the zone.
 * - Short scalp target (~1.5R).
 */
export function eagleWaySignal(input: EagleInput): EagleSignal {
  const { h1, m15, m5, bid, ask, point, tickSize, digits, stopsLevelPoints } = input;
  const mid = (bid + ask) / 2;
  const atrVal = atr(m5.length > 10 ? m5 : m15, 14) || Math.max((ask - bid) * 3, point * 20);
  const trend = higherTimeframeTrend(h1);
  if (!trend) {
    return { direction: null, reason: "H1 trend not clear — waiting", zone: null, limitPrice: null, stopLoss: null, takeProfit: null, atr: atrVal };
  }

  const zones = [...findZones(m15, 40), ...findZones(m5, 50)];
  const relevant = zones.filter((z) => z.side === trend);
  if (!relevant.length) {
    return { direction: trend, reason: `H1 ${trend} but no clear zone yet`, zone: null, limitPrice: null, stopLoss: null, takeProfit: null, atr: atrVal };
  }

  let best: EagleZone | null = null;
  let bestDist = Infinity;
  for (const z of relevant) {
    const dist = Math.abs(mid - z.price);
    const approaching = trend === "buy" ? mid >= z.price && mid - z.price < atrVal * 1.8 : mid <= z.price && z.price - mid < atrVal * 1.8;
    if (approaching && dist < bestDist) {
      best = z;
      bestDist = dist;
    }
  }
  if (!best) {
    return { direction: trend, reason: `H1 ${trend}, zones exist but price not near one`, zone: null, limitPrice: null, stopLoss: null, takeProfit: null, atr: atrVal };
  }

  const minDist = Math.max((stopsLevelPoints || 0) * point * 1.1, (ask - bid) * 1.05, tickSize * 10);
  const buffer = Math.max(atrVal * 0.15, minDist);

  let limitPrice: number;
  let stopLoss: number;
  let takeProfit: number;

  if (trend === "buy") {
    limitPrice = roundToTick(Math.min(best.price + buffer * 0.3, mid - minDist), tickSize, digits, "down");
    stopLoss = roundToTick(best.price - buffer, tickSize, digits, "down");
    const risk = limitPrice - stopLoss;
    takeProfit = roundToTick(limitPrice + risk * 1.5, tickSize, digits, "up");
  } else {
    limitPrice = roundToTick(Math.max(best.price - buffer * 0.3, mid + minDist), tickSize, digits, "up");
    stopLoss = roundToTick(best.price + buffer, tickSize, digits, "up");
    const risk = stopLoss - limitPrice;
    takeProfit = roundToTick(limitPrice - risk * 1.5, tickSize, digits, "down");
  }

  return {
    direction: trend,
    reason: `Eagle Way ${trend} at zone ${best.price.toFixed(digits)} (H1 trend + M5/M15 zone)`,
    zone: best,
    limitPrice,
    stopLoss,
    takeProfit,
    atr: atrVal,
  };
}

function mapCandle(c: TwCandle): Candle {
  return { timeMs: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close, spread: c.spread ?? 0 };
}

async function loadTf(symbol: string, tf: "1h" | "15m" | "5m", count: number): Promise<Candle[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(
    `tw:candles:${id}:${symbol}:${tf}`,
    15_000,
    () => tw.candles(id, symbol, tf, count, 6_000).then((rows) => rows.map(mapCandle).sort((a, b) => a.timeMs - b.timeMs)),
    { timeoutMs: 7_000, staleForMs: 60_000 },
  ).then((all) => all.filter((c) => Number.isFinite(c.timeMs)).slice(-count)).catch(() => [] as Candle[]);
}

/** Load H1 + M15 + M5 and return the Eagle Way signal for the live bot. */
export async function computeEagleWayLive(
  symbol: string,
  bid: number,
  ask: number,
  point: number,
  tickSize: number,
  digits: number,
  stopsLevelPoints?: number | null,
): Promise<EagleSignal> {
  const [h1, m15, m5] = await Promise.all([
    loadTf(symbol, "1h", 30),
    loadTf(symbol, "15m", 60),
    loadTf(symbol, "5m", 80),
  ]);
  return eagleWaySignal({ h1, m15, m5, bid, ask, point, tickSize, digits, stopsLevelPoints });
}
