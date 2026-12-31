/**
 * BZCOYN stop-and-flip strategy core (pure functions, no broker/DB/LLM calls).
 *
 * Both the live Tickwire robot (`flipBot.ts`) and the tick-level backtest
 * (`scripts/backtest-flip.ts`) execute decisions from `planFlipActions`, so
 * backtest behaviour matches live behaviour.
 *
 * Strategy rules:
 * - Flat (and momentum arms it): place BUY STOP above price and SELL STOP below it.
 * - `orders` legs per side all sit at the SAME openPrice (no grid, no martingale).
 * - One direction triggers -> cancel leftover entry stops on that side; keep only
 *   the open direction and `orders` opposite pending stops at the flip level.
 * - Position SL and the opposite pending stop sit at the same trailing flip price
 *   (BUY SL and SELL STOP both trigger on Bid; SELL SL and BUY STOP both on Ask),
 *   so MT5 closes the old trade and opens the reverse at the broker without waiting
 *   for a REST round trip. The bot reconciles counts, hedges and failures from the
 *   broker's live positions and orders.
 * - Trailing stop never moves backwards and can cross entry to lock profit.
 */
import type { Candle } from "./indicators";

export type FlipMode = "scalp" | "hft";

export interface MomentumOptions {
  minKer: number;
  minBodyAtr: number;
  maxChaseAtr: number;
  maxBarRangeAtr: number;
  breakLookback: number;
  chopWindow: number;
  maxSpreadPrice: number;
}

export interface MomentumResult {
  direction: "buy" | "sell" | null;
  ker: number;
  atr: number;
  bodyAtr: number;
  spreadPrice: number;
  emaGapAtr: number;
  breakUp: boolean;
  breakDown: boolean;
  reason: string;
}

export interface FlipTuneParams {
  pairGapMult?: number;
  initStopMult?: number;
  trailMult?: number;
  spreadMult?: number;
  minKerMult?: number;
  trailStepMult?: number;
  rearmMult?: number;
}

/** Tuned multipliers applied to live defaults (`tuning: undefined` everywhere uses this). `{}` = untuned 1x base. */
export const LIVE_FLIP_TUNE: FlipTuneParams = { minKerMult: 1, trailStepMult: 1 };

export function tunedFlipDistances(
  base: "XAUUSD" | "BTCUSD", mode: FlipMode, atr: number, point: number, tickSize: number,
  stopsLevelPoints: number | null | undefined, spreadPrice: number, orders: number, tp?: FlipTuneParams,
): FlipDistances {
  const params = tp === undefined ? LIVE_FLIP_TUNE : tp;
  const d = computeFlipDistances({ base, mode, atr, point, tickSize, stopsLevelPoints, spreadPrice, orders });
  const pairGap = d.pairGap * (params.pairGapMult ?? 1);
  const maxSpreadPrice = d.maxSpreadPrice * (params.spreadMult ?? 1);
  return {
    ...d,
    pairGap, pairHalfGap: pairGap / 2,
    initStopDist: d.initStopDist * (params.initStopMult ?? 1),
    trailDist: d.trailDist * (params.trailMult ?? 1),
    trailStep: Math.max(tickSize * 5, d.trailStep * (params.trailStepMult ?? 1)),
    rearmDelayMs: d.rearmDelayMs * (params.rearmMult ?? 1),
    maxSpreadPrice,
    momentumOpts: { ...d.momentumOpts, maxSpreadPrice, minKer: d.momentumOpts.minKer * (params.minKerMult ?? 1) },
  };
}

export interface FlipDistances {
  pairGap: number;
  pairHalfGap: number;
  initStopDist: number;
  trailDist: number;
  trailStep: number;
  minStopDist: number;
  maxSpreadPrice: number;
  trailCooldownMs: number;
  pendCooldownMs: number;
  rearmDelayMs: number;
  pairPatienceMs: number;
  momentumOpts: MomentumOptions;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function roundTick(price: number, tickSize: number, digits: number, mode: "up" | "down" | "nearest" = "nearest"): number {
  const ts = tickSize > 0 ? tickSize : Math.pow(10, -digits);
  const q = price / ts;
  const n = mode === "up" ? Math.ceil(q - 1e-7) : mode === "down" ? Math.floor(q + 1e-7) : Math.round(q);
  return Number((n * ts).toFixed(digits));
}

/** Broker minimum distance in price for SL/pending placement (stops level, spread and tick buffer). */
export function brokerMinStopDist(point: number, tickSize: number, stopsLevelPoints: number | null | undefined, spreadPrice: number): number {
  const tick = tickSize > 0 ? tickSize : point;
  return Math.max((stopsLevelPoints || 0) * point * 1.15 + tick, spreadPrice * 1.05, tick * 20);
}

/**
 * Distances are chosen for XAUUSD in gold dollars (matching the 0.6–1.2 pair spacing and
 * ~0.30 flip distance from the brief) and scaled by ATR for BTCUSD. Every distance is also
 * bounded from below by broker stops level and current spread so orders are not rejected.
 */
export const goldStopRange = { min: 25, max: 70 };
export function setGoldStopRange(min: number, max: number) { goldStopRange.min = min; goldStopRange.max = max; }
export function computeFlipDistances(p: {
  base: "XAUUSD" | "BTCUSD"; mode: FlipMode; atr: number; point: number; tickSize: number;
  stopsLevelPoints?: number | null; spreadPrice: number; orders: number; minLot?: number;
}): FlipDistances {
  const isGold = p.base === "XAUUSD";
  const atr = Number.isFinite(p.atr) && p.atr > 0 ? p.atr : (isGold ? 0.9 : 60);
  const brokerMin = brokerMinStopDist(p.point, p.tickSize, p.stopsLevelPoints, p.spreadPrice);
  const legFactor = Math.max(1, p.orders);

  if (isGold) {
    // 25 to 70 points. Quiet candle uses 25, a bigger candle steps to 30, 50, then 70.
    const pt = 0.01;
    const atrPts = atr / pt;
    const lo = goldStopRange.min, hi = goldStopRange.max;
    const stopPts = atrPts < 20 ? lo : atrPts < 35 ? Math.round(lo + (hi - lo) * 0.15) : atrPts < 55 ? Math.round(lo + (hi - lo) * 0.55) : hi;
    const pairGap = Math.max(25 * pt, 2 * brokerMin + p.spreadPrice);
    const initStopDist = Math.max(stopPts * pt, brokerMin + p.spreadPrice);
    const trailDist = Math.max(15 * pt, brokerMin * 0.5);
    const maxSpreadPrice = Math.min(0.35, Math.max(0.3, 0.25 * atr));
    return {
      pairGap, pairHalfGap: pairGap / 2, initStopDist, trailDist,
      trailStep: Math.max(p.tickSize * 5, 0.05),
      minStopDist: brokerMin, maxSpreadPrice,
      trailCooldownMs: (p.mode === "hft" ? 50 : 600) * Math.max(1, legFactor * 0.5),
      pendCooldownMs: (p.mode === "hft" ? 50 : 700) * Math.max(1, legFactor * 0.5),
      rearmDelayMs: p.mode === "hft" ? 400 : 1200,
      pairPatienceMs: p.mode === "hft" ? 12000 : 20000,
      momentumOpts: {
        minKer: p.mode === "hft" ? 0.05 : 0.12,
        minBodyAtr: p.mode === "hft" ? 0.05 : 0.15,
        maxChaseAtr: p.mode === "hft" ? 6.0 : 2.0, maxBarRangeAtr: 4.5, breakLookback: 8, chopWindow: 6,
        maxSpreadPrice,
      },
    };
  }

  // BTCUSD: tight scalp distances. A wide ATR was leaving the stop thousands of points away.
  const pairGap = Math.max(8, Math.min(20, 0.25 * atr), 2 * brokerMin + p.spreadPrice);
  const initStopDist = Math.max(10, Math.min(25, 0.3 * atr), brokerMin + p.spreadPrice);
  const trailDist = Math.max(5, Math.min(12, 0.12 * atr), brokerMin);
  const maxSpreadPrice = Math.min(25, Math.max(8, 0.28 * atr));
  return {
    pairGap, pairHalfGap: pairGap / 2, initStopDist, trailDist,
    trailStep: Math.max(p.tickSize * 5, atr * 0.03),
    minStopDist: brokerMin, maxSpreadPrice,
    trailCooldownMs: (p.mode === "hft" ? 50 : 700) * Math.max(1, legFactor * 0.5),
    pendCooldownMs: (p.mode === "hft" ? 50 : 800) * Math.max(1, legFactor * 0.5),
    rearmDelayMs: p.mode === "hft" ? 600 : 1500,
    pairPatienceMs: p.mode === "hft" ? 12000 : 20000,
    momentumOpts: {
      minKer: p.mode === "hft" ? 0.05 : 0.12,
      minBodyAtr: p.mode === "hft" ? 0.05 : 0.15,
      maxChaseAtr: p.mode === "hft" ? 6.0 : 2.0, maxBarRangeAtr: 4.5, breakLookback: 8, chopWindow: 6,
      maxSpreadPrice,
    },
  };
}

/**
 * M1 momentum read that reacts on the FORMING candle (not just closed bars).
 * Detects long impulse candles, fast directional movement and breaks of recent
 * highs/lows; rejects chop (low Kaufman efficiency ratio), wide spread and
 * late/exhausted extensions far from EMA21 or vertical spike bars.
 */
export function computeMomentumSignal(closedM1: Candle[], forming: Candle | null, bid: number, ask: number, o: MomentumOptions): MomentumResult {
  const spreadPrice = Math.max(0, ask - bid);
  const n = closedM1.length;
  if (n < Math.max(20, o.breakLookback + 4)) {
    return { direction: null, ker: 0, atr: 0, bodyAtr: 0, spreadPrice, emaGapAtr: 0, breakUp: false, breakDown: false, reason: "warming up M1 candles" };
  }
  // True range ATR(14) on closed bars (simple average of last 14 TRs is stable and allocation-light).
  let trSum = 0;
  for (let i = n - 14; i < n; i++) {
    const c = closedM1[i], pc = closedM1[i - 1].close;
    trSum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  const atr = Math.max(trSum / 14, spreadPrice, 1e-6);
  const mid = (bid + ask) / 2;

  // EMA9 / EMA21 in one allocation-free pass over last 60 closed closes plus live forming close.
  const startIdx = Math.max(0, n - 60);
  const liveClose = forming ? forming.close : mid;
  const k9 = 2 / 10, k21 = 2 / 22;
  let e9 = closedM1[startIdx].close, e21 = e9;
  for (let i = startIdx + 1; i < n; i++) {
    const c = closedM1[i].close;
    e9 += (c - e9) * k9; e21 += (c - e21) * k21;
  }
  e9 += (liveClose - e9) * k9; e21 += (liveClose - e21) * k21;

  const win = o.chopWindow;
  let path = 0;
  for (let i = n - win; i < n; i++) path += Math.abs(closedM1[i].close - closedM1[i - 1].close);
  if (forming) path += Math.abs(liveClose - closedM1[n - 1].close);
  const change = Math.abs(liveClose - closedM1[Math.max(0, n - win)].close);
  const ker = path > 0 ? clamp(change / path, 0, 1) : 0;

  const fOpen = forming ? forming.open : closedM1[n - 1].close;
  const fHigh = forming ? Math.max(forming.high, mid) : Math.max(closedM1[n - 1].high, mid);
  const fLow = forming ? Math.min(forming.low, mid) : Math.min(closedM1[n - 1].low, mid);
  const body = liveClose - fOpen;
  const bodyAtr = Math.abs(body) / atr;
  const rangeAtr = (fHigh - fLow) / atr;
  const closePos = fHigh > fLow ? (liveClose - fLow) / (fHigh - fLow) : 0.5;

  let hi = -Infinity, lo = Infinity;
  for (let i = n - o.breakLookback; i < n; i++) { hi = Math.max(hi, closedM1[i].high); lo = Math.min(lo, closedM1[i].low); }
  const breakUp = mid > hi || (forming != null && fHigh > hi && liveClose > hi - 0.05 * atr);
  const breakDown = mid < lo || (forming != null && fLow < lo && liveClose < lo + 0.05 * atr);

  const emaGapAtr = Math.abs(mid - e21) / atr;
  // 2-cent tolerance avoids float noise rejecting an exact-cap spread (e.g. 0.3000000000001 > 0.30).
  if (spreadPrice > o.maxSpreadPrice + 0.02) {
    return { direction: null, ker, atr, bodyAtr, spreadPrice, emaGapAtr, breakUp, breakDown, reason: `spread too wide ($${spreadPrice.toFixed(3)})` };
  }
  if (rangeAtr > o.maxBarRangeAtr) {
    return { direction: null, ker, atr, bodyAtr, spreadPrice, emaGapAtr, breakUp, breakDown, reason: `spike bar ${rangeAtr.toFixed(1)}× ATR (news/chase guard)` };
  }
  if (emaGapAtr > o.maxChaseAtr) {
    return { direction: null, ker, atr, bodyAtr, spreadPrice, emaGapAtr, breakUp, breakDown, reason: `move extended ${emaGapAtr.toFixed(1)} ATR from EMA21 (late entry guard)` };
  }

  const bullBreak = breakUp && closePos >= 0.5 && ker >= o.minKer;
  const bearBreak = breakDown && closePos <= 0.5 && ker >= o.minKer;
  const bullImpulse = body > 0 && bodyAtr >= o.minBodyAtr && closePos >= 0.55 && ker >= o.minKer;
  const bearImpulse = body < 0 && bodyAtr >= o.minBodyAtr && closePos <= 0.45 && ker >= o.minKer;

  const c1 = closedM1[n - 1], c2 = closedM1[n - 2];
  const twoUp = c1.close > c1.open && c2.close > c2.open;
  const twoDown = c1.close < c1.open && c2.close < c2.open;
  if (bullBreak || bullImpulse) {
    return { direction: "buy", ker, atr, bodyAtr, spreadPrice, emaGapAtr, breakUp, breakDown, reason: twoUp ? "2 candles up" : (bullBreak ? `bullish break ${hi.toFixed(2)}` : "bullish impulse") };
  }
  if (bearBreak || bearImpulse) {
    return { direction: "sell", ker, atr, bodyAtr, spreadPrice, emaGapAtr, breakUp, breakDown, reason: twoDown ? "2 candles down" : (bearBreak ? `bearish break ${lo.toFixed(2)}` : "bearish impulse") };
  }
  return {
    direction: null, ker, atr, bodyAtr, spreadPrice, emaGapAtr, breakUp, breakDown,
    reason: ker < o.minKer
      ? `ranging · sitting out (efficiency ${ker.toFixed(2)})`
      : "waiting for a breakout of the range",
  };
}

/** Compute ATR, tuned distances and momentum signal once so backtest and planner use identical values. */
export function momentumAndDistances(base: "XAUUSD" | "BTCUSD", mode: FlipMode, closedM1: Candle[], forming: Candle | null, bid: number, ask: number, orders: number, point: number, tickSize: number, stopsLevelPoints?: number | null, tp?: FlipTuneParams): { momentum: MomentumResult; dist: FlipDistances } {
  const spreadPrice = Math.max(0, ask - bid);
  const n = closedM1.length;
  let trSum = 0;
  for (let i = Math.max(1, n - 14); i < n; i++) {
    const c = closedM1[i], pc = closedM1[i - 1].close;
    trSum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  const count = n > 1 ? Math.min(14, n - 1) : 1;
  const atr = n > 1 ? Math.max(trSum / count, spreadPrice, 1e-6) : Math.max(spreadPrice * 4, 0.8);
  const dist = tunedFlipDistances(base, mode, atr, point, tickSize, stopsLevelPoints, spreadPrice, orders, tp);
  return { momentum: computeMomentumSignal(closedM1, forming, bid, ask, dist.momentumOpts), dist };
}

/** Shared wrapper so live bot and backtest compute M1 momentum identically from closed + forming bars. */
export function computeBaseMomentum(base: "XAUUSD" | "BTCUSD", mode: FlipMode, closedM1: Candle[], forming: Candle | null, bid: number, ask: number, orders: number, point: number, tickSize: number, stopsLevelPoints?: number | null): MomentumResult {
  return momentumAndDistances(base, mode, closedM1, forming, bid, ask, orders, point, tickSize, stopsLevelPoints).momentum;
}

export interface PairLevels { buyStop: number; sellStop: number; buySl: number; sellSl: number }

/** Flat stop pair: BUY STOP above ask, SELL STOP below bid, symmetric half-gap around mid, plus protective SL on each. */
export function planInitialPairLevels(bid: number, ask: number, tickSize: number, digits: number, minStopDist: number, pairHalfGap: number, initStopDist: number): PairLevels {
  const mid = (bid + ask) / 2;
  const buyStop = roundTick(Math.max(mid + pairHalfGap, ask + minStopDist), tickSize, digits, "up");
  const sellStop = roundTick(Math.min(mid - pairHalfGap, bid - minStopDist), tickSize, digits, "down");
  const buySl = roundTick(buyStop - Math.max(initStopDist, minStopDist), tickSize, digits, "down");
  const sellSl = roundTick(sellStop + Math.max(initStopDist, minStopDist), tickSize, digits, "up");
  return { buyStop, sellStop, buySl, sellSl };
}

/** Protective SL for a newly placed opposite pending stop (must be on the far side of its openPrice). */
export function pendingLegStopLoss(orderSide: "buy" | "sell", openPrice: number, tickSize: number, digits: number, minStopDist: number, initStopDist: number): number {
  const dist = Math.max(initStopDist, minStopDist);
  return orderSide === "buy"
    ? roundTick(openPrice - dist, tickSize, digits, "down")
    : roundTick(openPrice + dist, tickSize, digits, "up");
}

/**
 * Shared monotonic flip SL for all legs of one open direction.
 * Uses the highest existing leg SL (BUY) / lowest existing leg SL (SELL) as the floor
 * so the returned common level can never loosen ANY leg, and every leg can be set to
 * the exact same SL. Never moves back; can cross entry to lock profit.
 */
export function nextCommonFlipStop(
  side: "buy" | "sell",
  currentStops: (number | null)[],
  entryRef: number,
  bid: number,
  ask: number,
  trailDist: number,
  minStopDist: number,
  initStopDist: number,
  tickSize: number,
  digits: number,
  spreadPrice = 0,
): number {
  const minD = Math.max(minStopDist, tickSize);
  // Stage 1: lock at entry as soon as the move covers a tiny amount (spread or 2 ticks).
  // Stage 2: once further in profit, trail tighter than the normal trailDist.
  const cover = Math.max(spreadPrice * 1.2, tickSize * 2);
  if (side === "buy") {
    const profit = bid - entryRef;
    const be = profit >= cover ? entryRef : entryRef - initStopDist;
    const activeTrail = profit > cover * 2 ? trailDist * 0.6 : trailDist;
    const floor = Math.max(...currentStops.map((sl) => (sl != null && sl > 0 ? sl : be)), be);
    const common = Math.min(Math.max(floor, bid - activeTrail), bid - minD);
    return roundTick(Math.max(tickSize, common), tickSize, digits, "down");
  }
  const profit = entryRef - ask;
  const be = profit >= cover ? entryRef : entryRef + initStopDist;
  const activeTrail = profit > cover * 2 ? trailDist * 0.6 : trailDist;
  const ceiling = Math.min(...currentStops.map((sl) => (sl != null && sl > 0 ? sl : be)), be);
  const common = Math.max(Math.min(ceiling, ask + activeTrail), ask + minD);
  return roundTick(common, tickSize, digits, "up");
}

export interface FlipLegView { id: string; side: "buy" | "sell"; volume: number; openPrice: number; stopLoss: number | null }
export interface FlipPendingView { id: string; side: "buy" | "sell"; openPrice: number; volume: number; botOwned: boolean }

export type FlipAction =
  | { kind: "cancel_pending"; orderId: string }
  | { kind: "close_position"; positionId: string; reason: string }
  | { kind: "modify_sl"; positionId: string; stopLoss: number }
  | { kind: "modify_pending"; orderId: string; openPrice: number; stopLoss: number }
  | { kind: "place_pending"; side: "buy" | "sell"; openPrice: number; stopLoss: number; volume: number; slot: number; generation: number };

export interface FlipSymbolState {
  side: "buy" | "sell" | null;
  pairGeneration: number;
  lastSlModifyAt: number;
  lastPendModifyAt: number;
  lastPairPlaceAt: number;
  cooldownUntil: number;
  disarmSince: number | null;
  recentPlacements: { side: "buy" | "sell"; openPrice: number; volume: number; at: number; slotKey: string }[];
  placeBlockUntil: number;
}

export function initialFlipSymbolState(): FlipSymbolState {
  return { side: null, pairGeneration: 1, lastSlModifyAt: 0, lastPendModifyAt: 0, lastPairPlaceAt: 0, cooldownUntil: 0, disarmSince: null, recentPlacements: [], placeBlockUntil: 0 };
}

export interface FlipPlannerInput {
  now: number;
  base: "XAUUSD" | "BTCUSD";
  mode: FlipMode;
  lotSize: number;
  orders: number;
  bid: number;
  ask: number;
  point: number;
  tickSize: number;
  digits: number;
  stopsLevelPoints?: number | null;
  marketOpen: boolean;
  quoteFresh: boolean;
  positions: FlipLegView[];
  pendingOrders: FlipPendingView[];
  momentum: MomentumResult;
  useMomentumFilter: boolean;
  aiBlockArming: boolean;
  hardPauseReason: string | null;
  sizingError: string | null;
  /** False on pairs not selected for trading: manage open SL but never arm fresh pairs. */
  allowArm?: boolean;
  /** Backtest comparison flag: skip the wide-spread arming filter. */
  ignoreSpreadFilter?: boolean;
  tuning?: FlipTuneParams;
  atr: number;
  state: FlipSymbolState;
}

export interface FlipPlanResult { actions: FlipAction[]; status: string; logText?: string; logKind?: "info" | "trade" | "skip" | "error" }

/**
 * Pure state machine: decides actions from the broker's current positions and pending orders.
 * Execution layer runs actions sequentially (cancels/closes first) and enforces the trade rate budget.
 */
export function planFlipActions(input: FlipPlannerInput): FlipPlanResult {
  const s = input.state;
  const now = input.now;
  const actions: FlipAction[] = [];
  const { orders } = input;
  const point = input.point || input.tickSize;
  const spreadPrice = Math.max(0, input.ask - input.bid);

  // Keep only recent unconfirmed placements for read-after-write protection (2.5s window).
  s.recentPlacements = s.recentPlacements.filter((r) => now - r.at < 2500);

  const buys = input.positions.filter((p) => p.side === "buy");
  const sells = input.positions.filter((p) => p.side === "sell");
  const ownPend = input.pendingOrders.filter((o) => o.botOwned);
  // Drop recent-placement markers once the broker's own order list shows them (prevents double counting).
  for (const o of ownPend) {
    const idx = s.recentPlacements.findIndex((r) => r.side === o.side && Math.abs(r.openPrice - o.openPrice) <= Math.max(point, input.tickSize) * 3);
    if (idx >= 0) s.recentPlacements.splice(idx, 1);
  }

  const cancelAllOwn = () => { for (const o of ownPend) actions.push({ kind: "cancel_pending", orderId: o.id }); };
  const riskLockReason = input.hardPauseReason || input.sizingError;

  // 1. Never leave both directions open: flatten symbol and cancel its bot pending orders.
  if (buys.length > 0 && sells.length > 0) {
    cancelAllOwn();
    for (const p of input.positions) actions.push({ kind: "close_position", positionId: p.id, reason: "both-direction cleanup" });
    const hedgeRearm = computeFlipDistances({ base: input.base, mode: input.mode, atr: input.momentum.atr || input.atr, point, tickSize: input.tickSize, stopsLevelPoints: input.stopsLevelPoints, spreadPrice, orders: input.orders }).rearmDelayMs;
    s.cooldownUntil = now + Math.max(3000, hedgeRearm * 2);
    s.recentPlacements = [];
    return { actions, status: "Cleaning both-direction exposure", logText: `Both BUY and SELL were open on ${input.base}; closed them and cancelled pending stops so only one direction can trade.`, logKind: "error" };
  }

  // 2. One direction open: manage trailing SL and the opposite stop-flip orders.
  if (buys.length > 0 || sells.length > 0) {
    const side: "buy" | "sell" = buys.length > 0 ? "buy" : "sell";
    const legs = side === "buy" ? buys : sells;
    const oppSide: "buy" | "sell" = side === "buy" ? "sell" : "buy";
    if (s.side !== side) { s.side = side; s.lastSlModifyAt = 0; s.lastPendModifyAt = 0; s.disarmSince = null; }
    const dist = tunedFlipDistances(input.base, input.mode, input.momentum.atr || input.atr, point, input.tickSize, input.stopsLevelPoints, spreadPrice, input.orders, input.tuning);

    // Cancel leftover entry stops on the SAME side as open position so they cannot add unplanned positions.
    for (const o of ownPend) if (o.side === side) actions.push({ kind: "cancel_pending", orderId: o.id });

    const entryRef = legs.reduce((a, p) => a + p.openPrice, 0) / legs.length;
    const commonSl = nextCommonFlipStop(
      side, legs.map((l) => l.stopLoss), entryRef, input.bid, input.ask,
      dist.trailDist, dist.minStopDist, dist.initStopDist, input.tickSize, input.digits, spreadPrice,
    );

    const missingSl = legs.some((l) => l.stopLoss == null || l.stopLoss <= 0);
    const basketImprove = side === "buy"
      ? commonSl - Math.max(...legs.map((l) => l.stopLoss ?? 0))
      : Math.min(...legs.map((l) => l.stopLoss ?? commonSl)) - commonSl;
    const cooldownOk = missingSl || now - s.lastSlModifyAt >= dist.trailCooldownMs;
    const slMoves: string[] = [];
    if (cooldownOk && (missingSl || basketImprove >= dist.trailStep - 1e-9)) {
      for (const l of legs) {
        const tighter = side === "buy" ? commonSl > (l.stopLoss ?? 0) + point * 0.5 : commonSl < (l.stopLoss ?? Infinity) - point * 0.5;
        if (l.stopLoss == null || tighter) {
          actions.push({ kind: "modify_sl", positionId: l.id, stopLoss: commonSl });
          slMoves.push(l.id);
        }
      }
      if (slMoves.length) s.lastSlModifyAt = now;
    }

    // Pending opposite stops at the flip level. Unmatched recent placements count as in-flight slots.
    const cancelIds = new Set(actions.filter((a): a is Extract<FlipAction, { kind: "cancel_pending" }> => a.kind === "cancel_pending").map((a) => a.orderId));
    let oppPend = ownPend.filter((o) => o.side === oppSide && o.volume > 0);
    // Cancel pending orders with wrong volume or surplus above configured `orders` (no spreading, exact basket size).
    for (const o of oppPend) if (Math.abs(o.volume - input.lotSize) > 1e-9) { actions.push({ kind: "cancel_pending", orderId: o.id }); cancelIds.add(o.id); }
    const validOpp = oppPend.filter((o) => !cancelIds.has(o.id));
    if (validOpp.length > orders) {
      for (const o of validOpp.slice(orders)) { actions.push({ kind: "cancel_pending", orderId: o.id }); cancelIds.add(o.id); }
    }
    const survivingOpp = oppPend.filter((o) => !cancelIds.has(o.id));

    const targetPend = commonSl;
    const recentUnmatched = s.recentPlacements.filter((r) => r.side === oppSide).length;
    const pendSl = pendingLegStopLoss(oppSide, targetPend, input.tickSize, input.digits, dist.minStopDist, dist.initStopDist);

    // Modify surviving opposite pending orders toward the flip level.
    const canModifyPend = !riskLockReason && input.marketOpen && now - s.lastPendModifyAt >= dist.pendCooldownMs;
    let modifiedAny = false;
    if (canModifyPend) {
      for (const o of survivingOpp) {
        if (Math.abs(o.openPrice - targetPend) >= dist.trailStep) {
          actions.push({ kind: "modify_pending", orderId: o.id, openPrice: targetPend, stopLoss: pendSl });
          modifiedAny = true;
        }
      }
      if (modifiedAny) s.lastPendModifyAt = now;
    }

    const coveredSlots = survivingOpp.length + recentUnmatched;
    const toPlace = !riskLockReason && input.marketOpen && input.quoteFresh && now >= s.cooldownUntil && now >= s.placeBlockUntil
      ? Math.max(0, orders - coveredSlots)
      : 0;
    for (let i = 0; i < toPlace; i++) {
      actions.push({ kind: "place_pending", side: oppSide, openPrice: targetPend, stopLoss: pendSl, volume: input.lotSize, slot: survivingOpp.length + i, generation: s.pairGeneration });
      s.recentPlacements.push({ side: oppSide, openPrice: targetPend, volume: input.lotSize, at: now, slotKey: `${s.pairGeneration}-opp-${i}-${now}` });
    }

    const reasonNote = riskLockReason ? ` · ${riskLockReason}` : slMoves.length ? ` · trail SL ${commonSl}` : "";
    return { actions, status: `${side.toUpperCase()} ${legs.length} open · flip stop ${commonSl} · ${oppSide === "sell" ? "SELL" : "BUY"} STOP ×${orders}${reasonNote}` };
  }

  // 3. Flat: cancel or arm the stop pair according to momentum, spread, news and risk gates.
  s.side = null;
  if (riskLockReason) {
    cancelAllOwn();
    return { actions, status: riskLockReason };
  }
  if (input.allowArm === false) {
    cancelAllOwn();
    return { actions, status: ownPend.length ? "Not selected · cancelling old pending stops" : "Not selected" };
  }
  if (!input.marketOpen) {
    cancelAllOwn();
    return { actions, status: "Market closed · pending stops cancelled" };
  }
  if (!input.quoteFresh) {
    return { actions, status: "Paused · stale quote (existing pair left on broker SL rules)" };
  }

  const dist = tunedFlipDistances(input.base, input.mode, input.momentum.atr || input.atr, point, input.tickSize, input.stopsLevelPoints, spreadPrice, input.orders, input.tuning);
  const spreadWide = !input.ignoreSpreadFilter && input.momentum.spreadPrice > dist.maxSpreadPrice + 0.02;
  if (spreadWide) {
    cancelAllOwn();
    return { actions, status: `Waiting · spread too wide ($${spreadPrice.toFixed(3)} > $${dist.maxSpreadPrice.toFixed(2)})` };
  }

  const mOk = input.useMomentumFilter ? input.momentum.direction !== null : true;
  const aiOk = !input.aiBlockArming;

  // Evaluate whether existing pending orders form a clean pair at valid levels.
  const buyOrders = ownPend.filter((o) => o.side === "buy");
  const sellOrders = ownPend.filter((o) => o.side === "sell");
  const hasBuyLevel = buyOrders.some((o) => o.openPrice > input.ask + point && o.volume > 0);
  const hasSellLevel = sellOrders.some((o) => o.openPrice < input.bid - point && o.volume > 0);
  const countsOk = buyOrders.length === orders && sellOrders.length === orders;
  const volsOk = ownPend.every((o) => Math.abs(o.volume - input.lotSize) <= 1e-9);
  // Account for recent placements not yet returned by GET /orders.
  const recentBuy = s.recentPlacements.filter((r) => r.side === "buy").length;
  const recentSell = s.recentPlacements.filter((r) => r.side === "sell").length;
  const effBuyCount = buyOrders.length + recentBuy;
  const effSellCount = sellOrders.length + recentSell;
  const pairClean = volsOk && ((countsOk && hasBuyLevel && hasSellLevel) || (effBuyCount === orders && effSellCount === orders && ownPend.length <= orders * 2));

  if (mOk && aiOk) {
    s.disarmSince = null;
    // A lone side is not a pair. Clear it so it cannot sit there alone.
    if (buyOrders.length > 0 && sellOrders.length === 0 && recentSell === 0) {
      for (const o of buyOrders) actions.push({ kind: "cancel_pending", orderId: o.id });
      return { actions, status: "Cleared a lone BUY STOP. Waiting for a pair.", logText: "Cleared a lone BUY STOP. A pair needs both sides.", logKind: "info" };
    }
    if (sellOrders.length > 0 && buyOrders.length === 0 && recentBuy === 0) {
      for (const o of sellOrders) actions.push({ kind: "cancel_pending", orderId: o.id });
      return { actions, status: "Cleared a lone SELL STOP. Waiting for a pair.", logText: "Cleared a lone SELL STOP. A pair needs both sides.", logKind: "info" };
    }
    if (pairClean) {
      // Stops follow price every tick. They do not freeze.
      const lv = planInitialPairLevels(input.bid, input.ask, input.tickSize, input.digits, dist.minStopDist, dist.pairHalfGap, dist.initStopDist);
      const canMove = now - s.lastPendModifyAt >= Math.min(dist.pendCooldownMs, 300);
      if (canMove) {
        let moved = false;
        for (const o of buyOrders) {
          if (Math.abs(o.openPrice - lv.buyStop) >= Math.min(dist.trailStep, input.tickSize * 2)) {
            actions.push({ kind: "modify_pending", orderId: o.id, openPrice: lv.buyStop, stopLoss: lv.buySl });
            moved = true;
          }
        }
        for (const o of sellOrders) {
          if (Math.abs(o.openPrice - lv.sellStop) >= Math.min(dist.trailStep, input.tickSize * 2)) {
            actions.push({ kind: "modify_pending", orderId: o.id, openPrice: lv.sellStop, stopLoss: lv.sellSl });
            moved = true;
          }
        }
        if (moved) s.lastPendModifyAt = now;
      }
      return { actions, status: `Armed · BUY STOP ${lv.buyStop.toFixed(input.digits)} / SELL STOP ${lv.sellStop.toFixed(input.digits)} · following price` };
    }
    if (now < s.cooldownUntil || now - s.lastPairPlaceAt < dist.rearmDelayMs || now < s.placeBlockUntil) {
      // Even in cooldown, trail the pair that is already out so it does not freeze.
      const lv = planInitialPairLevels(input.bid, input.ask, input.tickSize, input.digits, dist.minStopDist, dist.pairHalfGap, dist.initStopDist);
      if (now - s.lastPendModifyAt >= Math.min(dist.pendCooldownMs, 300)) {
        for (const o of buyOrders) if (Math.abs(o.openPrice - lv.buyStop) >= Math.min(dist.trailStep, input.tickSize * 2)) actions.push({ kind: "modify_pending", orderId: o.id, openPrice: lv.buyStop, stopLoss: lv.buySl });
        for (const o of sellOrders) if (Math.abs(o.openPrice - lv.sellStop) >= Math.min(dist.trailStep, input.tickSize * 2)) actions.push({ kind: "modify_pending", orderId: o.id, openPrice: lv.sellStop, stopLoss: lv.sellSl });
        if (actions.length) s.lastPendModifyAt = now;
      }
      return { actions, status: `Re-arm cooldown · following price · ${input.momentum.reason}` };
    }
    // Partial pair (e.g. one side rejected or still in flight): top up missing side instead of churning the healthy side.
    const keepBuy = buyOrders.filter((o) => Math.abs(o.volume - input.lotSize) <= 1e-9 && o.openPrice > input.ask + dist.minStopDist * 0.8);
    const keepSell = sellOrders.filter((o) => Math.abs(o.volume - input.lotSize) <= 1e-9 && o.openPrice < input.bid - dist.minStopDist * 0.8);
    if (keepBuy.length < orders || keepSell.length < orders || keepBuy.length + keepSell.length !== ownPend.length) {
      // Cancel only invalid or surplus orders first; fresh placement runs once broker state settles.
      if (keepBuy.length !== orders || keepSell.length !== orders) {
        const cancelIds = new Set<string>();
        for (const o of ownPend) if (!keepBuy.some((k) => k.id === o.id) && !keepSell.some((k) => k.id === o.id)) cancelIds.add(o.id);
        if (keepBuy.length > orders) for (const o of keepBuy.slice(orders)) cancelIds.add(o.id);
        if (keepSell.length > orders) for (const o of keepSell.slice(orders)) cancelIds.add(o.id);
        for (const id of cancelIds) actions.push({ kind: "cancel_pending", orderId: id });
        if (cancelIds.size > 0) return { actions, status: `Adjusting stop pair (cancel ${cancelIds.size} stale order(s))` };
      }
      const lv = planInitialPairLevels(input.bid, input.ask, input.tickSize, input.digits, dist.minStopDist, dist.pairHalfGap, dist.initStopDist);
      const buyLevel = keepBuy.length ? roundTick(keepBuy.reduce((a, o) => a + o.openPrice, 0) / keepBuy.length, input.tickSize, input.digits, "nearest") : lv.buyStop;
      const sellLevel = keepSell.length ? roundTick(keepSell.reduce((a, o) => a + o.openPrice, 0) / keepSell.length, input.tickSize, input.digits, "nearest") : lv.sellStop;
      const buySl2 = pendingLegStopLoss("buy", buyLevel, input.tickSize, input.digits, dist.minStopDist, dist.initStopDist);
      const sellSl2 = pendingLegStopLoss("sell", sellLevel, input.tickSize, input.digits, dist.minStopDist, dist.initStopDist);
      const needBuy = Math.max(0, orders - keepBuy.length - recentBuy);
      const needSell = Math.max(0, orders - keepSell.length - recentSell);
      if (needBuy === 0 && needSell === 0) return { actions, status: `Pair settling in broker view · ${input.momentum.reason}` };
      for (let i = 0; i < needBuy; i++) {
        actions.push({ kind: "place_pending", side: "buy", openPrice: buyLevel, stopLoss: buySl2, volume: input.lotSize, slot: keepBuy.length + i, generation: s.pairGeneration });
        s.recentPlacements.push({ side: "buy", openPrice: buyLevel, volume: input.lotSize, at: now, slotKey: `${s.pairGeneration}-tb-${i}-${now}` });
      }
      for (let i = 0; i < needSell; i++) {
        actions.push({ kind: "place_pending", side: "sell", openPrice: sellLevel, stopLoss: sellSl2, volume: input.lotSize, slot: keepSell.length + i, generation: s.pairGeneration });
        s.recentPlacements.push({ side: "sell", openPrice: sellLevel, volume: input.lotSize, at: now, slotKey: `${s.pairGeneration}-ts-${i}-${now}` });
      }
      s.lastPairPlaceAt = now;
      s.pairGeneration += 1;
      return {
        actions,
        status: `Topping up stop pair · BUY STOP ×${needBuy} / SELL STOP ×${needSell} missing`,
        logText: `Sending ${needBuy} BUY STOP and ${needSell} SELL STOP. Waiting for MT5 to confirm.`,
        logKind: "info",
      };
    }
    const lv = planInitialPairLevels(input.bid, input.ask, input.tickSize, input.digits, dist.minStopDist, dist.pairHalfGap, dist.initStopDist);
    for (let i = 0; i < orders; i++) {
      actions.push({ kind: "place_pending", side: "buy", openPrice: lv.buyStop, stopLoss: lv.buySl, volume: input.lotSize, slot: i, generation: s.pairGeneration });
      actions.push({ kind: "place_pending", side: "sell", openPrice: lv.sellStop, stopLoss: lv.sellSl, volume: input.lotSize, slot: i, generation: s.pairGeneration });
    }
    s.pairGeneration += 1;
    s.lastPairPlaceAt = now;
    for (let i = 0; i < orders; i++) {
      s.recentPlacements.push({ side: "buy", openPrice: lv.buyStop, volume: input.lotSize, at: now, slotKey: `${s.pairGeneration}-b-${i}` });
      s.recentPlacements.push({ side: "sell", openPrice: lv.sellStop, volume: input.lotSize, at: now, slotKey: `${s.pairGeneration}-s-${i}` });
    }
    return {
      actions,
      status: `Pair placed · BUY STOP ${lv.buyStop.toFixed(input.digits)} / SELL STOP ${lv.sellStop.toFixed(input.digits)} (${orders}×${input.lotSize} per side)`,
      logText: `Armed ${orders}×${input.lotSize} BUY STOP at ${lv.buyStop.toFixed(input.digits)} and ${orders}×${input.lotSize} SELL STOP at ${lv.sellStop.toFixed(input.digits)} (${input.momentum.reason}).`,
      logKind: "trade",
    };
  }

  // Filter says do not arm a new pair right now.
  if (ownPend.length > 0) {
    s.disarmSince = null;
    const lv = planInitialPairLevels(input.bid, input.ask, input.tickSize, input.digits, dist.minStopDist, dist.pairHalfGap, dist.initStopDist);
    if (now - s.lastPendModifyAt >= dist.pendCooldownMs) {
      let moved = false;
      for (const o of buyOrders) {
        if (Math.abs(o.openPrice - lv.buyStop) >= dist.trailStep) {
          actions.push({ kind: "modify_pending", orderId: o.id, openPrice: lv.buyStop, stopLoss: lv.buySl });
          moved = true;
        }
      }
      for (const o of sellOrders) {
        if (Math.abs(o.openPrice - lv.sellStop) >= dist.trailStep) {
          actions.push({ kind: "modify_pending", orderId: o.id, openPrice: lv.sellStop, stopLoss: lv.sellSl });
          moved = true;
        }
      }
      if (moved) s.lastPendModifyAt = now;
    }
    return { actions, status: "Stops live · following price" };
  }
  return { actions, status: !aiOk ? "Paused by Grok background filter (rules continue)" : `Waiting for M1 momentum · ${input.momentum.reason}` };
}

/**
 * Client-side token bucket for Tickwire's per-account trade bucket (10/sec refill, 20 burst).
 * Default settings leave headroom for manual closes and other keys: refill 8/sec,
 * capacity 16, non-urgent actions capped at 12 tokens so 4 urgent tokens are reserved.
 */
export class TradeTokenBucket {
  private tokens: number;
  private updatedAt: number;
  constructor(private capacity = 16, private refillPerSec = 8, private urgentReserve = 4, now = Date.now()) {
    this.tokens = capacity; this.updatedAt = now;
  }
  tryTake(priority: "normal" | "urgent" = "normal", now = Date.now()): boolean {
    if (now > this.updatedAt) {
      this.tokens = Math.min(this.capacity, this.tokens + ((now - this.updatedAt) / 1000) * this.refillPerSec);
      this.updatedAt = now;
    }
    const available = priority === "urgent" ? this.tokens : this.tokens - this.urgentReserve;
    if (available < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
