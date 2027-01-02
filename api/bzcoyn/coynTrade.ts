/**
 * COYN lot sizing, order splitting, auto-lot stepping, and break-even helpers.
 * Broker min/step/max are applied so orders are accepted. User lot is otherwise used as typed.
 */

export const COYN_COMMENT = "COYN POWER 1.0";
export const COYN_MAGIC = 112233;
export const BREAK_EVEN_R = 1;

export const DEFAULT_TICKWIRE_ACCOUNT_ID = "5eebe6440cb0a7d299e970403bcfeeb0";

export const DEFAULT_WATCH_PAIRS = [
  "FXVOL20", "FXVOL60", "FLIPX4", "FLIPX5",
] as const;

export const SELECTABLE_PAIRS = [
  "FXVOL20", "FXVOL60", "FLIPX4", "FLIPX5",
] as const;

export const PAIR_LABELS: Record<string, string> = {
  FLIPX4: "FlipX 4",
  FLIPX5: "FlipX 5",
  FLIPX1: "FlipX 1",
  FXVOL20: "FX Vol 20",
  FXVOL60: "FX Vol 60",
  SFXVOL40: "SFX Vol 40",
  PAINX600: "PainX 600",
  GAINX600: "GainX 600",
};

/** Known Weltrade-Demo specs used only when the live symbol spec is missing a field. */
export const KNOWN_SPECS: Record<string, { minVolume: number; volumeStep: number; maxVolume: number; contractSize: number }> = {
  FLIPX1: { minVolume: 0.01, volumeStep: 0.01, maxVolume: 50, contractSize: 1 },
  FLIPX4: { minVolume: 0.01, volumeStep: 0.01, maxVolume: 30, contractSize: 1 },
  FLIPX5: { minVolume: 0.01, volumeStep: 0.01, maxVolume: 25, contractSize: 1 },
  FXVOL20: { minVolume: 0.01, volumeStep: 0.01, maxVolume: 10, contractSize: 1 },
  FXVOL60: { minVolume: 0.01, volumeStep: 0.01, maxVolume: 10, contractSize: 1 },
  SFXVOL40: { minVolume: 0.01, volumeStep: 0.01, maxVolume: 3, contractSize: 1 },
  PAINX600: { minVolume: 0.10, volumeStep: 0.01, maxVolume: 30, contractSize: 1 },
  GAINX600: { minVolume: 0.10, volumeStep: 0.01, maxVolume: 30, contractSize: 1 },
};

export function decimalsOf(step: number): number {
  const s = String(step);
  const i = s.indexOf(".");
  return i < 0 ? 0 : s.length - i - 1;
}

export function roundToStep(value: number, step: number): number {
  if (!(step > 0)) return value;
  const dec = decimalsOf(step);
  return Number((Math.round(value / step) * step).toFixed(dec));
}

export function floorToStep(value: number, step: number): number {
  if (!(step > 0)) return value;
  const dec = decimalsOf(step);
  return Number((Math.floor(value / step + 1e-9) * step).toFixed(dec));
}

/** Round to volume step and raise to broker min so the order is accepted. Never refuse a typed lot. */
export function normalizeLot(requested: number, minVolume: number, step: number): number {
  const min = minVolume > 0 ? minVolume : 0.01;
  const st = step > 0 ? step : 0.01;
  let lot = Number.isFinite(requested) && requested > 0 ? requested : min;
  lot = roundToStep(lot, st);
  if (lot < min) lot = min;
  return Number(lot.toFixed(decimalsOf(st)));
}

/** Split a lot into chunks at or below the broker max per order. */
export function splitLot(lot: number, maxVolume: number, minVolume: number, step: number): number[] {
  const max = maxVolume > 0 ? maxVolume : lot;
  const chunks: number[] = [];
  let left = lot;
  const st = step > 0 ? step : 0.01;
  while (left > 1e-12) {
    let chunk = Math.min(left, max);
    chunk = floorToStep(chunk, st);
    if (chunk < minVolume - 1e-12) {
      if (chunks.length) break;
      chunk = minVolume;
    }
    chunks.push(Number(chunk.toFixed(decimalsOf(st))));
    left = Number((left - chunk).toFixed(8));
    if (chunks.length > 500) break;
  }
  return chunks;
}

/**
 * Auto lot: proportional to balance from the user's base lot, then stepped.
 * Never jumps more than one volume step above the last used auto lot.
 * Never sizes below the user's base lot. No extra max-lot cap.
 */
export function nextAutoLot(opts: {
  baseLot: number;
  balance: number;
  baselineBalance: number;
  lastAutoLot: number | null;
  minVolume: number;
  step: number;
}): number {
  const base = normalizeLot(opts.baseLot, opts.minVolume, opts.step);
  const baseline = opts.baselineBalance > 0 ? opts.baselineBalance : opts.balance;
  const ratio = baseline > 0 && opts.balance > 0 ? opts.balance / baseline : 1;
  const proportional = normalizeLot(base * Math.max(ratio, 1), opts.minVolume, opts.step);
  const last = opts.lastAutoLot != null && opts.lastAutoLot > 0 ? opts.lastAutoLot : base;
  const steppedCap = normalizeLot(last + (opts.step > 0 ? opts.step : 0.01), opts.minVolume, opts.step);
  const next = Math.min(proportional, Math.max(base, steppedCap));
  return normalizeLot(Math.max(next, base), opts.minVolume, opts.step);
}

export function brokerMinStopDistance(point: number, tickSize: number, stopsLevel: number | null | undefined, spread: number): number {
  const pt = point > 0 ? point : 0.01;
  const tick = tickSize > 0 ? tickSize : pt;
  const level = (stopsLevel || 0) * pt;
  return Math.max(level, tick, spread);
}

export function widenStopToBrokerMin(side: "buy" | "sell", fill: number, stop: number, minDist: number): number {
  const dist = Math.abs(fill - stop);
  if (dist >= minDist) return stop;
  return side === "buy" ? fill - minDist : fill + minDist;
}

export interface BePosition {
  id: string;
  side: "buy" | "sell";
  openPrice: number;
  currentPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
}

export interface BeDecision {
  id: string;
  action: "move" | "skip";
  stopLoss?: number;
  reason: string;
}

/**
 * Break-even SL = entry ± buffer (spread). Skip when price is not beyond entry
 * or the new SL would sit inside the broker min stop distance.
 * Automatic BE waits until unrealized move is at least +1R.
 */
export function accountProtectLock(opts: {
  baselineEquity: number;
  equity: number;
  travelledToTp1?: number | null;
}): { active: boolean; lockFrac: number; reason: string } {
  const progress = opts.travelledToTp1;
  if (progress != null && progress >= 1) return { active: true, lockFrac: 0.35, reason: "TP1 reached" };
  if (progress != null && progress >= 0.5) return { active: true, lockFrac: 0, reason: "halfway to TP1" };
  if (!(opts.baselineEquity > 0) || !(opts.equity > 0)) return { active: false, lockFrac: 0, reason: "no baseline" };
  const ratio = opts.equity / opts.baselineEquity;
  if (ratio >= 2 && progress != null && progress >= 0.4) return { active: true, lockFrac: 0.25, reason: "account doubled and trade is in profit" };
  if (ratio >= 1.5 && progress != null && progress >= 0.5) return { active: true, lockFrac: 0.15, reason: "account growth with TP1 progress" };
  return { active: false, lockFrac: 0, reason: "protect not armed" };
}

export function tp1Progress(side: "buy" | "sell", entry: number, price: number | null, tp1: number | null | undefined): number | null {
  if (price == null || tp1 == null || !Number.isFinite(tp1)) return null;
  const span = side === "buy" ? tp1 - entry : entry - tp1;
  if (!(span > 0)) return null;
  const moved = side === "buy" ? price - entry : entry - price;
  return moved / span;
}

export function decideProfitLock(
  pos: BePosition,
  opts: { spread: number; minStopDist: number; lockFrac: number },
): BeDecision {
  const entry = pos.openPrice;
  const price = pos.currentPrice;
  if (price == null || !Number.isFinite(price) || !(opts.lockFrac > 0)) return { id: pos.id, action: "skip", reason: "protect not armed" };
  const move = pos.side === "buy" ? price - entry : entry - price;
  if (!(move > 0)) return { id: pos.id, action: "skip", reason: "price not beyond entry" };
  const lock = Math.max(opts.spread, move * opts.lockFrac);
  const sl = pos.side === "buy" ? entry + lock : entry - lock;
  if (pos.side === "buy") {
    if (price - sl < opts.minStopDist) return { id: pos.id, action: "skip", reason: "within min stop distance" };
    if (pos.stopLoss != null && pos.stopLoss >= sl - 1e-12) return { id: pos.id, action: "skip", reason: "SL already locked" };
    return { id: pos.id, action: "move", stopLoss: sl, reason: "profit lock" };
  }
  if (sl - price < opts.minStopDist) return { id: pos.id, action: "skip", reason: "within min stop distance" };
  if (pos.stopLoss != null && pos.stopLoss > 0 && pos.stopLoss <= sl + 1e-12) return { id: pos.id, action: "skip", reason: "SL already locked" };
  return { id: pos.id, action: "move", stopLoss: sl, reason: "profit lock" };
}

export function decideBreakEven(
  pos: BePosition,
  opts: { spread: number; minStopDist: number; requireR?: number; initialRisk?: number | null },
): BeDecision {
  const entry = pos.openPrice;
  const price = pos.currentPrice;
  if (!Number.isFinite(entry) || entry <= 0) return { id: pos.id, action: "skip", reason: "missing entry" };
  if (price == null || !Number.isFinite(price)) return { id: pos.id, action: "skip", reason: "missing price" };

  const be = pos.side === "buy" ? entry + Math.max(opts.spread, 0) : entry - Math.max(opts.spread, 0);

  if (pos.side === "buy") {
    if (!(price > entry)) return { id: pos.id, action: "skip", reason: "price not beyond entry" };
    if (opts.requireR != null && opts.requireR > 0) {
      const risk = opts.initialRisk && opts.initialRisk > 0 ? opts.initialRisk : (pos.stopLoss != null ? Math.abs(entry - pos.stopLoss) : 0);
      if (!(risk > 0) || price - entry < opts.requireR * risk) {
        return { id: pos.id, action: "skip", reason: `move is under +${opts.requireR}R` };
      }
    }
    if (price - be < opts.minStopDist) return { id: pos.id, action: "skip", reason: "within min stop distance" };
    if (pos.stopLoss != null && pos.stopLoss >= be - 1e-12) return { id: pos.id, action: "skip", reason: "SL already at or beyond break even" };
    return { id: pos.id, action: "move", stopLoss: be, reason: "break even" };
  }

  if (!(price < entry)) return { id: pos.id, action: "skip", reason: "price not beyond entry" };
  if (opts.requireR != null && opts.requireR > 0) {
    const risk = opts.initialRisk && opts.initialRisk > 0 ? opts.initialRisk : (pos.stopLoss != null ? Math.abs(pos.stopLoss - entry) : 0);
    if (!(risk > 0) || entry - price < opts.requireR * risk) {
      return { id: pos.id, action: "skip", reason: `move is under +${opts.requireR}R` };
    }
  }
  if (be - price < opts.minStopDist) return { id: pos.id, action: "skip", reason: "within min stop distance" };
  if (pos.stopLoss != null && pos.stopLoss > 0 && pos.stopLoss <= be + 1e-12) return { id: pos.id, action: "skip", reason: "SL already at or beyond break even" };
  return { id: pos.id, action: "move", stopLoss: be, reason: "break even" };
}

export function isCoynPosition(p: { comment?: string | null; magic?: number | null }): boolean {
  if (p.magic === COYN_MAGIC) return true;
  const c = (p.comment || "").trim();
  return c === COYN_COMMENT || c.startsWith("COYN");
}
