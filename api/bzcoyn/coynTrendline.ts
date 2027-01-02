/**
 * Deterministic CP Structure trendlines.
 * Anchors use confirmed swing wicks. Confirmation touches need candle-body or
 * close interaction. A wick-only tap is not a meaningful touch. Breakout needs
 * a candle-body close beyond the line. Lines are frozen at the anchors; later
 * bars cannot move historical anchors.
 */
import type { Bar, Side } from "./syntxStrategies";

export interface SwingPoint {
  i: number;
  price: number;
  kind: "high" | "low";
  body: number;
}

export interface TrendTouch {
  i: number;
  price: number;
  meaningful: boolean;
  wickOnly: boolean;
}

export interface Trendline {
  kind: "rising" | "falling";
  aIndex: number;
  bIndex: number;
  aPrice: number;
  bPrice: number;
  origin: number;
  secondTouch: number;
  touches: TrendTouch[];
  meaningfulTouches: number;
  brokenAt: number | null;
  respected: boolean;
}

export interface TargetPlan {
  tp1: number;
  tp2: number;
  tp1Source: "second-touch" | "liquidity";
  tp2Source: "origin";
  note: string;
}

const TOUCH_ATR = 0.18;

export function lineAt(i1: number, p1: number, i2: number, p2: number, i: number): number {
  if (i2 === i1) return p2;
  return p1 + ((p2 - p1) * (i - i1)) / (i2 - i1);
}

function bodyLo(bar: Bar): number {
  return Math.min(bar.open, bar.close);
}
function bodyHi(bar: Bar): number {
  return Math.max(bar.open, bar.close);
}

/** Body intersects the line, or the close sits on the line. Wick-only taps return false. */
export function isMeaningfulTouch(bar: Bar, line: number, atr: number): boolean {
  const tol = Math.max(atr * TOUCH_ATR, 1e-9);
  const lo = bodyLo(bar);
  const hi = bodyHi(bar);
  if (lo - tol <= line && hi + tol >= line) return true;
  return Math.abs(bar.close - line) <= tol;
}

export function isWickOnlyTap(bar: Bar, line: number, atr: number, side: "rising" | "falling"): boolean {
  if (isMeaningfulTouch(bar, line, atr)) return false;
  if (side === "rising") return bar.low <= line + atr * TOUCH_ATR && bodyLo(bar) > line + atr * TOUCH_ATR;
  return bar.high >= line - atr * TOUCH_ATR && bodyHi(bar) < line - atr * TOUCH_ATR;
}

function collectTouches(bars: Bar[], line: Trendline, last: number, atr: number): TrendTouch[] {
  const out: TrendTouch[] = [];
  const from = line.aIndex;
  for (let i = from; i <= last; i++) {
    const px = lineAt(line.aIndex, line.aPrice, line.bIndex, line.bPrice, i);
    const meaningful = isMeaningfulTouch(bars[i], px, atr);
    const wickOnly = isWickOnlyTap(bars[i], px, atr, line.kind);
    if (meaningful || wickOnly) {
      out.push({ i, price: px, meaningful, wickOnly });
    }
  }
  return out;
}

function evaluateLine(
  bars: Bar[],
  kind: "rising" | "falling",
  a: SwingPoint,
  b: SwingPoint,
  last: number,
  atr: number,
): Trendline | null {
  if (b.i <= a.i) return null;
  if (kind === "rising" && !(b.price > a.price)) return null;
  if (kind === "falling" && !(b.price < a.price)) return null;
  const draft: Trendline = {
    kind,
    aIndex: a.i,
    bIndex: b.i,
    aPrice: a.price,
    bPrice: b.price,
    origin: a.price,
    secondTouch: b.price,
    touches: [],
    meaningfulTouches: 0,
    brokenAt: null,
    respected: false,
  };
  const touches = collectTouches(bars, draft, last, atr);
  const meaningful = touches.filter((t) => t.meaningful);
  if (meaningful.length < 2) return null;
  let respected = false;
  let brokenAt: number | null = null;
  for (let i = b.i + 1; i <= last; i++) {
    const px = lineAt(a.i, a.price, b.i, b.price, i);
    if (kind === "rising") {
      if (bars[i].close > px) respected = true;
      if (respected && bars[i].close < px) { brokenAt = i; break; }
    } else {
      if (bars[i].close < px) respected = true;
      if (respected && bars[i].close > px) { brokenAt = i; break; }
    }
  }
  return {
    ...draft,
    touches,
    meaningfulTouches: meaningful.length,
    brokenAt,
    respected,
    secondTouch: b.price,
  };
}

/** Latest valid rising support (sell context) or falling resistance (buy context). */
export function findTrendline(
  bars: Bar[],
  swings: SwingPoint[],
  side: Side,
  last: number,
  atr: number,
  right = 3,
): Trendline | null {
  const kind: "rising" | "falling" = side === "sell" ? "rising" : "falling";
  const pts = swings.filter((s) => s.kind === (kind === "rising" ? "low" : "high") && s.i <= last - right);
  let best: Trendline | null = null;
  for (let n = pts.length - 1; n >= 1; n--) {
    const line = evaluateLine(bars, kind, pts[n - 1], pts[n], last, atr);
    if (!line) continue;
    if (!best) best = line;
    if (line.brokenAt != null && last - line.brokenAt <= 60) return line;
  }
  return best;
}

export function brokenTrendline(
  bars: Bar[],
  swings: SwingPoint[],
  side: Side,
  last: number,
  atr: number,
): Trendline | null {
  const line = findTrendline(bars, swings, side, last, atr);
  if (!line || line.brokenAt == null) return null;
  if (last - line.brokenAt > 60) return null;
  return line;
}

function nearestLiquidity(
  swings: SwingPoint[],
  side: Side,
  entry: number,
  minDist: number,
): number | null {
  if (side === "sell") {
    const lows = swings.filter((s) => s.kind === "low" && s.price < entry - minDist).sort((a, b) => b.price - a.price);
    return lows[0]?.price ?? null;
  }
  const highs = swings.filter((s) => s.kind === "high" && s.price > entry + minDist).sort((a, b) => a.price - b.price);
  return highs[0]?.price ?? null;
}

/**
 * TP1 = second qualifying trendline touch, or a nearby identified liquidity
 * swing if that touch is too close. TP2 = original trendline anchor.
 * Sell: TP1/TP2 sit below entry. Buy: they sit above entry.
 */
export function planTrendTargets(opts: {
  side: Side;
  entry: number;
  risk: number;
  line: Trendline;
  swings: SwingPoint[];
  atr: number;
  spread: number;
}): TargetPlan | null {
  const { side, entry, risk, line, swings, atr, spread } = opts;
  if (!(risk > 0)) return null;
  const minTp1 = Math.max(0.8 * risk, 2.5 * spread, 0.25 * atr);
  let tp1 = line.secondTouch;
  let tp1Source: TargetPlan["tp1Source"] = "second-touch";
  const tp1Dist = side === "sell" ? entry - tp1 : tp1 - entry;
  if (!(tp1Dist >= minTp1)) {
    const liq = nearestLiquidity(swings, side, entry, minTp1);
    if (liq == null) return null;
    tp1 = liq;
    tp1Source = "liquidity";
  }
  const tp2 = line.origin;
  if (side === "sell" && !(tp1 < entry && tp2 < tp1)) {
    if (!(tp2 < entry) || !(Math.abs(entry - tp2) >= 1.5 * risk)) return null;
    if (!(tp1 < entry)) return null;
  }
  if (side === "buy" && !(tp1 > entry && tp2 > tp1)) {
    if (!(tp2 > entry) || !(Math.abs(tp2 - entry) >= 1.5 * risk)) return null;
    if (!(tp1 > entry)) return null;
  }
  const tp2Dist = Math.abs(entry - tp2);
  if (tp2Dist < 1.5 * risk) return null;
  if (side === "sell" && !(tp2 < entry)) return null;
  if (side === "buy" && !(tp2 > entry)) return null;
  const note = tp1Source === "second-touch"
    ? `TP1 ${tp1} at the second trendline touch. TP2 ${tp2} at the trendline origin.`
    : `TP1 ${tp1} at a nearby liquidity swing because the second touch was too close. TP2 ${tp2} at the trendline origin.`;
  return { tp1, tp2, tp1Source, tp2Source: "origin", note };
}

/** Half the lot, floored to the volume step. Null when a split would break broker min lot. */
export function partialCloseVolume(lot: number, minVolume: number, step: number): number | null {
  const st = step > 0 ? step : 0.01;
  const min = minVolume > 0 ? minVolume : 0.01;
  if (!(lot > min + 1e-12)) return null;
  const half = Math.floor((lot / 2) / st + 1e-9) * st;
  const closeVol = Number(half.toFixed(8));
  const remain = Number((lot - closeVol).toFixed(8));
  if (closeVol + 1e-12 < min || remain + 1e-12 < min) return null;
  return closeVol;
}
