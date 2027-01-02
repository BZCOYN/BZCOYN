/**
 * Multi-timeframe bias for the desk. Display only. Does not place orders.
 * Uses the same swing / CHoCH read as COYN Structure H1 bias.
 * Tickwire candles are 5m, 15m and 1h, so M30 is built from M5, and H4 and D from H1.
 */
import { h1Bias } from "./coynStructure";
import type { Bar } from "./syntxStrategies";

export type TfBias = "bull" | "bear";
export type TfName = "D" | "H4" | "H1" | "M30" | "M15" | "M5" | "M1";

export const TF_ORDER: TfName[] = ["D", "H4", "H1", "M30", "M15", "M5", "M1"];

export function timeframeBias(bars: Bar[]): TfBias | null {
  if (bars.length < 8) return null;
  const bias = h1Bias(bars);
  if (bias === "bull" || bias === "bear") return bias;
  const last = bars[bars.length - 1].close;
  const earlier = bars[Math.max(0, bars.length - 9)].close;
  if (last > earlier) return "bull";
  if (last < earlier) return "bear";
  return null;
}

export function resample(bars: Bar[], tfMs: number): Bar[] {
  const map = new Map<number, Bar>();
  for (const b of bars) {
    if (!Number.isFinite(b.timeMs)) continue;
    const key = Math.floor(b.timeMs / tfMs) * tfMs;
    const cur = map.get(key);
    if (!cur) map.set(key, { timeMs: key, open: b.open, high: b.high, low: b.low, close: b.close });
    else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
    }
  }
  return [...map.values()].sort((a, b) => a.timeMs - b.timeMs);
}

export function framesFromBars(m5: Bar[], m15: Bar[], h1: Bar[], m1: Bar[] = []): Record<TfName, TfBias | null> {
  return {
    D: timeframeBias(resample(h1, 86_400_000)),
    H4: timeframeBias(resample(h1, 4 * 3_600_000)),
    H1: timeframeBias(h1),
    M30: timeframeBias(resample(m5, 30 * 60_000)),
    M15: timeframeBias(m15),
    M5: timeframeBias(m5),
    M1: timeframeBias(m1),
  };
}

export function emptyFrames(): Record<TfName, TfBias | null> {
  return { D: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null };
}
