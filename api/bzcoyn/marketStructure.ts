/**
 * Higher-timeframe structure gate. Does not change strategy entry, SL, or TP.
 * Structure First: uptrend = higher highs and higher lows; downtrend = lower highs and lower lows.
 * NJAT: HTF swing points frame the trade. Buy only in an uptrend. Sell only in a downtrend.
 * Range (neither) means skip.
 */
import { pivots, type Bar } from "./syntxStrategies";

export type StructureBias = "bull" | "bear" | "range";

export function h1Structure(h1: Bar[]): { bias: StructureBias; note: string } {
  if (h1.length < 20) return { bias: "range", note: "not enough H1 bars to read structure" };
  const h = h1.map((b) => b.high);
  const l = h1.map((b) => b.low);
  const { ph, pl } = pivots(h, l, 3, 3);
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = 0; i < h1.length; i++) {
    if (Number.isFinite(ph[i])) highs.push(ph[i]);
    if (Number.isFinite(pl[i])) lows.push(pl[i]);
  }
  if (highs.length < 2 || lows.length < 2) return { bias: "range", note: "H1 has not printed two swing highs and two swing lows" };
  const hh = highs[highs.length - 1] > highs[highs.length - 2];
  const hl = lows[lows.length - 1] > lows[lows.length - 2];
  const lh = highs[highs.length - 1] < highs[highs.length - 2];
  const ll = lows[lows.length - 1] < lows[lows.length - 2];
  if (hh && hl) return { bias: "bull", note: "H1 structure is higher high and higher low" };
  if (lh && ll) return { bias: "bear", note: "H1 structure is lower high and lower low" };
  return { bias: "range", note: "H1 structure is mixed, not a clear HH/HL or LH/LL" };
}

export function structureAllows(side: "buy" | "sell", bias: StructureBias): boolean {
  if (side === "buy") return bias === "bull";
  return bias === "bear";
}
