/**
 * Setup grading for multi-order entries.
 * Does not change any strategy entry, SL, or TP rule.
 *
 * Confluence points (1 each):
 * 1. Two or more enabled strategies fire in the same direction on the same pair/bar.
 * 2. H1 trend agrees:
 *    Buy: latest closed H1 close > H1 EMA50 AND H1 EMA50 > previous H1 EMA50.
 *    Sell: latest closed H1 close < H1 EMA50 AND H1 EMA50 < previous H1 EMA50.
 *    H1 EMA50 is the same span EMA used elsewhere (adjust=False). Only closed H1 bars.
 * 3. Reward:risk of the chosen signal at the fill is >= 2.0
 *    (re-anchored TP distance / SL distance).
 *
 * Grades used for trading: A+ = 3 points, A = 2 points.
 * B (1 point) and C (0 points) are skipped and never open orders.
 * Default orders: A+ 4, A 3.
 */

import { emaSpan, type Bar, type Side, type SSignal } from "./syntxStrategies";

export type SetupGrade = "A+" | "A" | "B" | "C";

export interface GradeOrderMap {
  "A+": number;
  A: number;
}

export const DEFAULT_GRADE_ORDERS: GradeOrderMap = { "A+": 4, A: 3 };

export interface GradeResult {
  grade: SetupGrade;
  points: number;
  confluence: boolean;
  h1Agree: boolean;
  rrOk: boolean;
  rr: number;
  orders: number;
  reasons: string[];
}

export function parseGradeOrders(raw: unknown): GradeOrderMap {
  const src = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const one = (key: keyof GradeOrderMap) => {
    const n = Number(src[key]);
    if (!Number.isInteger(n) || n < 1) return DEFAULT_GRADE_ORDERS[key];
    return Math.min(n, 20);
  };
  return { "A+": one("A+"), A: one("A") };
}

export function gradeFromPoints(points: number): SetupGrade {
  if (points >= 3) return "A+";
  if (points === 2) return "A";
  if (points === 1) return "B";
  return "C";
}

export function h1TrendAgrees(h1: Bar[], side: Side): boolean {
  if (h1.length < 52) return false;
  const closes = h1.map((b) => b.close);
  const ema50 = emaSpan(closes, 50);
  const i = h1.length - 1;
  const close = closes[i];
  const now = ema50[i];
  const prev = ema50[i - 1];
  if (![close, now, prev].every((n) => Number.isFinite(n))) return false;
  if (side === "buy") return close > now && now > prev;
  return close < now && now < prev;
}

export function fillRewardRisk(side: Side, fill: number, stop: number, target: number): number {
  const sl = Math.abs(fill - stop);
  const tp = Math.abs(target - fill);
  if (!(sl > 0)) return 0;
  if (side === "buy" && !(stop < fill && target > fill)) return 0;
  if (side === "sell" && !(stop > fill && target < fill)) return 0;
  return tp / sl;
}

export function gradeSetup(opts: {
  side: Side;
  hits: SSignal[];
  h1: Bar[];
  fill: number;
  stop: number;
  target: number;
  multiOrder: boolean;
  gradeOrders: GradeOrderMap;
}): GradeResult {
  const sameDir = opts.hits.filter((h) => h.side === opts.side);
  const confluence = sameDir.length >= 2;
  const h1Agree = h1TrendAgrees(opts.h1, opts.side);
  const rr = fillRewardRisk(opts.side, opts.fill, opts.stop, opts.target);
  const rrOk = rr >= 2.0 - 1e-12;
  const points = (confluence ? 1 : 0) + (h1Agree ? 1 : 0) + (rrOk ? 1 : 0);
  const grade = gradeFromPoints(points);
  const mapped = grade === "A+" || grade === "A" ? (opts.gradeOrders[grade] || DEFAULT_GRADE_ORDERS[grade]) : 0;
  const orders = grade === "A+" || grade === "A" ? (opts.multiOrder ? mapped : 1) : 0;
  const reasons = [
    confluence ? `confluence ${sameDir.length} strategies` : "single strategy",
    h1Agree ? "H1 EMA50 trend agrees" : "H1 EMA50 trend does not agree",
    rrOk ? `R:R ${rr.toFixed(2)} >= 2` : `R:R ${rr.toFixed(2)} < 2`,
  ];
  return { grade, points, confluence, h1Agree, rrOk, rr, orders, reasons };
}

export function gradeComment(_grade?: SetupGrade): string {
  return "COYN POWER 1.0";
}

export function gradeFromComment(comment: string | null | undefined): SetupGrade | null {
  const c = (comment || "").trim();
  if (c.includes("A+")) return "A+";
  if (/\bA\b/.test(c) && !c.includes("POWER")) return "A";
  return null;
}

export function isTradableGrade(grade: SetupGrade): boolean {
  return grade === "A+" || grade === "A";
}
