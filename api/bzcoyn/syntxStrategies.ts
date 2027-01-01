/**
 * Exact TypeScript port of the five SyntX tools from strategies_syntx.py:
 * alchemist_msnr, failure_wave_scalp, crt_candle_range, trendline_break_pocket,
 * liquidity_sweep_trap. Signals on closed M5 bars. Do not invent rules.
 */

export type Side = "buy" | "sell";

export interface Bar {
  timeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface SSignal {
  side: Side;
  idx: number;
  entry: number;
  stop: number;
  target: number;
  reason: string;
  strategy: string;
}

export interface StrategyContext {
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  n: number;
  times: number[];
  atr5: number[];
  ema21: number[];
  ema50: number[];
  rsi14: number[];
  ph5: number[];
  pl5: number[];
  spread: number;
  h1_bias: number[];
  h1_high: number[];
  h1_low: number[];
  h1_prev_h: number[];
  h1_prev_l: number[];
  crt_bull: boolean[];
  crt_bear: boolean[];
  atr15: number[];
  m15_hi: number[];
  m15_lo: number[];
}

export const STRATEGY_IDS = [
  "alchemist_msnr",
  "failure_wave_scalp",
  "crt_candle_range",
  "trendline_break_pocket",
  "liquidity_sweep_trap",
] as const;
export type StrategyId = (typeof STRATEGY_IDS)[number];

export const STRATEGY_LABELS: Record<StrategyId, string> = {
  alchemist_msnr: "Alchemist MSNR",
  failure_wave_scalp: "Failure Wave",
  crt_candle_range: "Candle Range Theory",
  trendline_break_pocket: "Trendline Break",
  liquidity_sweep_trap: "Liquidity Sweep",
};

const NAN = Number.NaN;

function isNan(x: number): boolean {
  return !Number.isFinite(x);
}

/** pandas Series.ewm(..., adjust=False).mean() */
export function ewmAdjustFalse(arr: number[], alpha: number): number[] {
  const out = new Array<number>(arr.length);
  if (!arr.length) return out;
  out[0] = arr[0];
  const rest = 1 - alpha;
  for (let i = 1; i < arr.length; i++) out[i] = alpha * arr[i] + rest * out[i - 1];
  return out;
}

export function emaSpan(arr: number[], n: number): number[] {
  return ewmAdjustFalse(arr, 2 / (n + 1));
}

/** M5 Wilder ATR(14): pandas ewm(alpha=1/n, adjust=False) of true range. */
export function wilderAtr(h: number[], l: number[], c: number[], n = 14): number[] {
  const tr = new Array<number>(c.length);
  for (let i = 0; i < c.length; i++) {
    const pc = i === 0 ? c[0] : c[i - 1];
    tr[i] = Math.max(h[i] - l[i], Math.abs(h[i] - pc), Math.abs(l[i] - pc));
  }
  return ewmAdjustFalse(tr, 1 / n);
}

export function rsiWilder(c: number[], n = 14): number[] {
  const up: number[] = [];
  const dn: number[] = [];
  for (let i = 0; i < c.length; i++) {
    const d = i === 0 ? 0 : c[i] - c[i - 1];
    up.push(Math.max(d, 0));
    dn.push(Math.max(-d, 0));
  }
  const upE = ewmAdjustFalse(up, 1 / n);
  const dnE = ewmAdjustFalse(dn, 1 / n);
  return upE.map((u, i) => {
    const rs = dnE[i] > 1e-12 ? u / dnE[i] : 100;
    return 100 - 100 / (1 + rs);
  });
}

/** Zero-lookahead confirmed fractal pivots: pivot at p is only known at bar p + right. */
export function pivots(h: number[], l: number[], left = 3, right = 3): { ph: number[]; pl: number[] } {
  const n = h.length;
  const ph = new Array<number>(n).fill(NAN);
  const pl = new Array<number>(n).fill(NAN);
  for (let i = left + right; i < n; i++) {
    const p = i - right;
    let maxH = -Infinity;
    let minL = Infinity;
    for (let k = p - left; k <= p + right; k++) {
      if (h[k] > maxH) maxH = h[k];
      if (l[k] < minL) minL = l[k];
    }
    if (h[p] === maxH) ph[i] = h[p];
    if (l[p] === minL) pl[i] = l[p];
  }
  return { ph, pl };
}

function rollingMax(arr: number[], window: number, minPeriods: number): number[] {
  const out = new Array<number>(arr.length).fill(NAN);
  for (let i = 0; i < arr.length; i++) {
    const from = Math.max(0, i - window + 1);
    const count = i - from + 1;
    if (count < minPeriods) continue;
    let m = -Infinity;
    for (let k = from; k <= i; k++) if (arr[k] > m) m = arr[k];
    out[i] = m;
  }
  return out;
}

function rollingMin(arr: number[], window: number, minPeriods: number): number[] {
  const out = new Array<number>(arr.length).fill(NAN);
  for (let i = 0; i < arr.length; i++) {
    const from = Math.max(0, i - window + 1);
    const count = i - from + 1;
    if (count < minPeriods) continue;
    let m = Infinity;
    for (let k = from; k <= i; k++) if (arr[k] < m) m = arr[k];
    out[i] = m;
  }
  return out;
}

function bfill(arr: number[]): number[] {
  const out = arr.slice();
  let next = NAN;
  for (let i = out.length - 1; i >= 0; i--) {
    if (!isNan(out[i])) next = out[i];
    else if (!isNan(next)) out[i] = next;
  }
  return out;
}

/** Align closed HTF bars onto M5 timestamps with zero lookahead (close_t = open + tf). */
function alignHtf<T>(m5Times: number[], htfTimes: number[], tfMs: number, values: T[], fill: T): T[] {
  const closeT = htfTimes.map((t) => t + tfMs);
  const out = new Array<T>(m5Times.length);
  let j = -1;
  for (let i = 0; i < m5Times.length; i++) {
    const t = m5Times[i];
    while (j + 1 < closeT.length && closeT[j + 1] <= t) j += 1;
    out[i] = j >= 0 ? values[j] : fill;
  }
  return out;
}

export function resampleBars(bars: Bar[], tfMs: number): Bar[] {
  const map = new Map<number, Bar>();
  for (const b of bars) {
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

export function prepContext(m5: Bar[], m15: Bar[], h1: Bar[], spread: number): StrategyContext {
  const o = m5.map((b) => b.open);
  const h = m5.map((b) => b.high);
  const l = m5.map((b) => b.low);
  const c = m5.map((b) => b.close);
  const times = m5.map((b) => b.timeMs);
  const atr5 = wilderAtr(h, l, c, 14);
  const ema21 = emaSpan(c, 21);
  const ema50 = emaSpan(c, 50);
  const rsi14 = rsiWilder(c, 14);
  const { ph: ph5, pl: pl5 } = pivots(h, l, 3, 3);

  const h1c = h1.map((b) => b.close);
  const h1h = h1.map((b) => b.high);
  const h1l = h1.map((b) => b.low);
  const h1Times = h1.map((b) => b.timeMs);
  const ema20 = emaSpan(h1c, 20);
  const ema50h = emaSpan(h1c, 50);
  const prevH = h1h.map((_, i) => (i === 0 ? NAN : h1h[i - 1]));
  const prevL = h1l.map((_, i) => (i === 0 ? NAN : h1l[i - 1]));
  const crtBull = h1.map((b, i) => i > 0 && b.low < prevL[i] && b.close > prevL[i]);
  const crtBear = h1.map((b, i) => i > 0 && b.high > prevH[i] && b.close < prevH[i]);

  const h1Ema20 = alignHtf(times, h1Times, 3_600_000, ema20, NAN);
  const h1Ema50 = alignHtf(times, h1Times, 3_600_000, ema50h, NAN);
  const h1_bias = h1Ema20.map((v, i) => (v > h1Ema50[i] ? 1 : -1));

  const m15h = m15.map((b) => b.high);
  const m15l = m15.map((b) => b.low);
  const m15c = m15.map((b) => b.close);
  const m15Times = m15.map((b) => b.timeMs);
  const atr15raw = wilderAtr(m15h, m15l, m15c, 14);
  const rollHi = rollingMax(m15h, 20, 5);
  const rollLo = rollingMin(m15l, 20, 5);

  return {
    o, h, l, c, n: c.length, times,
    atr5, ema21, ema50, rsi14, ph5, pl5, spread,
    h1_bias,
    h1_high: alignHtf(times, h1Times, 3_600_000, h1h, NAN),
    h1_low: alignHtf(times, h1Times, 3_600_000, h1l, NAN),
    h1_prev_h: alignHtf(times, h1Times, 3_600_000, prevH, NAN),
    h1_prev_l: alignHtf(times, h1Times, 3_600_000, prevL, NAN),
    crt_bull: alignHtf(times, h1Times, 3_600_000, crtBull, false),
    crt_bear: alignHtf(times, h1Times, 3_600_000, crtBear, false),
    atr15: bfill(alignHtf(times, m15Times, 900_000, atr15raw, NAN)),
    m15_hi: bfill(alignHtf(times, m15Times, 900_000, rollHi, NAN)),
    m15_lo: bfill(alignHtf(times, m15Times, 900_000, rollLo, NAN)),
  };
}

export function validSl(entry: number, stop: number, atr: number, spread: number): boolean {
  const d = Math.abs(entry - stop);
  const minD = Math.max(spread * 2.5, atr * 0.6);
  const maxD = atr * 4.5;
  return minD <= d && d <= maxD;
}

function maxSlice(arr: number[], from: number, to: number): number {
  let m = -Infinity;
  for (let i = from; i < to; i++) if (arr[i] > m) m = arr[i];
  return m;
}
function minSlice(arr: number[], from: number, to: number): number {
  let m = Infinity;
  for (let i = from; i < to; i++) if (arr[i] < m) m = arr[i];
  return m;
}

export function generateStrategy(name: StrategyId, ctx: StrategyContext, opts: { live?: boolean } = {}): SSignal[] {
  const { o, h, l, c, n } = ctx;
  const atr = ctx.atr5, ema21 = ctx.ema21, ph = ctx.ph5, pl = ctx.pl5, sp = ctx.spread;
  const sigs: SSignal[] = [];
  const minGap = 6;
  let lastI = -100;
  const endPad = opts.live ? 0 : 2;

  const emit = (i: number, side: Side, stop: number, rr = 2.0, tpOverride: number | null = null, reason = "") => {
    if (i - lastI < minGap || i >= n - endPad) return;
    const entry = c[i];
    if (side === "buy" && stop >= entry) return;
    if (side === "sell" && stop <= entry) return;
    if (!validSl(entry, stop, atr[i], sp)) return;
    const dist = Math.abs(entry - stop);
    let tp = tpOverride != null ? tpOverride : (side === "buy" ? entry + rr * dist : entry - rr * dist);
    if (side === "buy" && tp <= entry + 1.2 * dist) tp = entry + rr * dist;
    if (side === "sell" && tp >= entry - 1.2 * dist) tp = entry - rr * dist;
    sigs.push({ side, idx: i, entry, stop, target: tp, reason: reason || name, strategy: name });
    lastI = i;
  };

  if (name === "trendline_break_pocket") {
    const shPts: Array<[number, number]> = [];
    const slPts: Array<[number, number]> = [];
    let pending: { side: Side; target: number; exp: number } | null = null;
    for (let i = 30; i < n - endPad; i++) {
      if (!isNan(ph[i])) {
        shPts.push([i - 3, ph[i]]);
        if (shPts.length > 5) shPts.shift();
      }
      if (!isNan(pl[i])) {
        slPts.push([i - 3, pl[i]]);
        if (slPts.length > 5) slPts.shift();
      }
      if (shPts.length >= 2 && shPts[shPts.length - 1][1] < shPts[shPts.length - 2][1]) {
        const [x1, y1] = shPts[shPts.length - 2];
        const [x2, y2] = shPts[shPts.length - 1];
        if (x2 > x1) {
          const tlNow = y2 + (y2 - y1) * (i - x2) / (x2 - x1);
          if (c[i] > tlNow && c[i] > y2 && c[i - 1] <= y2) {
            pending = { side: "buy", target: maxSlice(h, Math.max(0, i - 3), i + 1), exp: i + 18 };
          }
        }
      }
      if (slPts.length >= 2 && slPts[slPts.length - 1][1] > slPts[slPts.length - 2][1]) {
        const [x1, y1] = slPts[slPts.length - 2];
        const [x2, y2] = slPts[slPts.length - 1];
        if (x2 > x1) {
          const tlNow = y2 + (y2 - y1) * (i - x2) / (x2 - x1);
          if (c[i] < tlNow && c[i] < y2 && c[i - 1] >= y2) {
            pending = { side: "sell", target: minSlice(l, Math.max(0, i - 3), i + 1), exp: i + 18 };
          }
        }
      }
      if (pending != null) {
        if (i > pending.exp) {
          pending = null;
          continue;
        }
        if (pending.side === "buy") {
          pending.target = Math.max(pending.target, h[i]);
          if (l[i] <= ema21[i] * 1.0005 && c[i] > o[i] && c[i] >= ema21[i] * 0.9995) {
            const tpDist = pending.target - c[i];
            if (tpDist >= Math.max(atr[i] * 1.4, sp * 5)) {
              const slPx = c[i] - 0.5 * tpDist;
              emit(i, "buy", slPx, 2.0, pending.target, "ali_crooks_tl_21ema");
              pending = null;
            }
          }
        } else {
          pending.target = Math.min(pending.target, l[i]);
          if (h[i] >= ema21[i] * 0.9995 && c[i] < o[i] && c[i] <= ema21[i] * 1.0005) {
            const tpDist = c[i] - pending.target;
            if (tpDist >= Math.max(atr[i] * 1.4, sp * 5)) {
              const slPx = c[i] + 0.5 * tpDist;
              emit(i, "sell", slPx, 2.0, pending.target, "ali_crooks_tl_21ema");
              pending = null;
            }
          }
        }
      }
    }
  } else if (name === "crt_candle_range") {
    const cb = ctx.crt_bull, cs = ctx.crt_bear;
    const h1h = ctx.h1_high, h1l = ctx.h1_low;
    for (let i = 25; i < n - endPad; i++) {
      if (cb[i] && c[i] > o[i] && (c[i] - o[i]) >= 0.6 * atr[i]) {
        const slPx = Math.min(l[i], l[i - 1]) - 0.25 * atr[i];
        const tpPx = !isNan(h1h[i]) && h1h[i] > c[i] + 1.5 * (c[i] - slPx) ? h1h[i] : null;
        emit(i, "buy", slPx, 2.0, tpPx, "crt_h1_bull_sweep");
      } else if (cs[i] && c[i] < o[i] && (o[i] - c[i]) >= 0.6 * atr[i]) {
        const slPx = Math.max(h[i], h[i - 1]) + 0.25 * atr[i];
        const tpPx = !isNan(h1l[i]) && h1l[i] < c[i] - 1.5 * (slPx - c[i]) ? h1l[i] : null;
        emit(i, "sell", slPx, 2.0, tpPx, "crt_h1_bear_sweep");
      }
    }
  } else if (name === "alchemist_msnr") {
    const shList: number[] = [];
    const slList: number[] = [];
    for (let i = 30; i < n - endPad; i++) {
      if (!isNan(ph[i])) {
        shList.push(ph[i]);
        if (shList.length > 4) shList.shift();
      }
      if (!isNan(pl[i])) {
        slList.push(pl[i]);
        if (slList.length > 4) slList.shift();
      }
      if (slList.length >= 2 && slList[slList.length - 1] > slList[slList.length - 2]) {
        const idm = slList[slList.length - 1], snr = slList[slList.length - 2];
        if (l[i] < idm && l[i] <= snr + 0.4 * atr[i] && c[i] > snr && c[i] > o[i]) {
          emit(i, "buy", Math.min(l[i], snr) - 0.25 * atr[i], 2.0, null, "msnr_lit_bull");
        }
      }
      if (shList.length >= 2 && shList[shList.length - 1] < shList[shList.length - 2]) {
        const idm = shList[shList.length - 1], snr = shList[shList.length - 2];
        if (h[i] > idm && h[i] >= snr - 0.4 * atr[i] && c[i] < snr && c[i] < o[i]) {
          emit(i, "sell", Math.max(h[i], snr) + 0.25 * atr[i], 2.0, null, "msnr_lit_bear");
        }
      }
    }
  } else if (name === "liquidity_sweep_trap") {
    for (let i = 25; i < n - endPad; i++) {
      const prevHi = maxSlice(h, i - 20, i);
      const prevLo = minSlice(l, i - 20, i);
      const barRng = Math.max(h[i] - l[i], 1e-9);
      const loWick = Math.min(o[i], c[i]) - l[i];
      const hiWick = h[i] - Math.max(o[i], c[i]);
      if (l[i] < prevLo && c[i] > prevLo && loWick / barRng >= 0.45) {
        emit(i, "buy", l[i] - 0.25 * atr[i], 2.0, null, "liq_sweep_bull");
      } else if (h[i] > prevHi && c[i] < prevHi && hiWick / barRng >= 0.45) {
        emit(i, "sell", h[i] + 0.25 * atr[i], 2.0, null, "liq_sweep_bear");
      }
    }
  } else if (name === "failure_wave_scalp") {
    for (let i = 55; i < n - endPad; i++) {
      const hi4h = maxSlice(h, i - 48, i - 6);
      const lo4h = minSlice(l, i - 48, i - 6);
      if (h[i - 1] >= hi4h - 0.3 * atr[i] && c[i] < o[i] && c[i] < l[i - 1] && c[i] < hi4h) {
        emit(i, "sell", Math.max(h[i], h[i - 1], hi4h) + 0.25 * atr[i], 2.0, null, "failure_wave_m_top");
      } else if (l[i - 1] <= lo4h + 0.3 * atr[i] && c[i] > o[i] && c[i] > h[i - 1] && c[i] > lo4h) {
        emit(i, "buy", Math.min(l[i], l[i - 1], lo4h) - 0.25 * atr[i], 2.0, null, "failure_wave_w_bot");
      }
    }
  }

  return sigs;
}

export function rewardRisk(sig: SSignal): number {
  const sl = Math.abs(sig.entry - sig.stop);
  const tp = Math.abs(sig.target - sig.entry);
  return sl > 0 ? tp / sl : 0;
}

/** Tie-break when reward:risk is equal. Not a priority: R:R is always compared first. */
export const STRATEGY_TIEBREAK: StrategyId[] = [
  "alchemist_msnr",
  "failure_wave_scalp",
  "crt_candle_range",
  "trendline_break_pocket",
  "liquidity_sweep_trap",
];

/**
 * Live decision on the latest closed M5 bar for the strategies enabled on this pair.
 * If several enabled strategies fire, take the strongest reward:risk.
 * Equal R:R uses STRATEGY_TIEBREAK order.
 */
/** MSNR first when it fires. Otherwise the other enabled tools, best reward:risk. Liquidity Sweep stays off unless explicitly enabled. */
export function pickStructuredSignal(ctx: StrategyContext, enabled: readonly StrategyId[]): SSignal | null {
  if (ctx.n < 60) return null;
  const last = ctx.n - 1;
  if (enabled.includes("alchemist_msnr")) {
    const msnr = generateStrategy("alchemist_msnr", ctx, { live: true }).filter((s) => s.idx === last);
    if (msnr.length) return msnr[msnr.length - 1];
  }
  const rest = enabled.filter((id) => id !== "alchemist_msnr" && id !== "liquidity_sweep_trap");
  const ordered: StrategyId[] = ["trendline_break_pocket", "failure_wave_scalp", "crt_candle_range"];
  const hits: SSignal[] = [];
  for (const name of ordered) {
    if (!(rest as readonly string[]).includes(name)) continue;
    const found = generateStrategy(name, ctx, { live: true }).filter((s) => s.idx === last);
    if (found.length) hits.push(found[found.length - 1]);
  }
  if (!hits.length) return null;
  hits.sort((a, b) => rewardRisk(b) - rewardRisk(a));
  const trend = hits.find((h) => h.strategy === "trendline_break_pocket");
  return trend && rewardRisk(trend) >= rewardRisk(hits[0]) - 1e-12 ? trend : hits[0];
}

export function pickLiveSignal(ctx: StrategyContext, enabled: readonly StrategyId[] = STRATEGY_IDS): SSignal | null {
  if (ctx.n < 60) return null;
  const last = ctx.n - 1;
  const names = STRATEGY_TIEBREAK.filter((id) => enabled.includes(id));
  if (!names.length) return null;

  const hits: SSignal[] = [];
  for (const name of names) {
    const found = generateStrategy(name, ctx, { live: true }).filter((s) => s.idx === last);
    if (found.length) hits.push(found[found.length - 1]);
  }
  if (!hits.length) return null;
  hits.sort((a, b) => {
    const d = rewardRisk(b) - rewardRisk(a);
    if (Math.abs(d) > 1e-12) return d;
    return STRATEGY_TIEBREAK.indexOf(a.strategy as StrategyId) - STRATEGY_TIEBREAK.indexOf(b.strategy as StrategyId);
  });
  return hits[0];
}

/** All enabled-strategy signals on the latest closed M5 bar. Does not change entry/SL/TP. */
export function liveHitsOnLastBar(ctx: StrategyContext, enabled: readonly StrategyId[] = STRATEGY_IDS): SSignal[] {
  if (ctx.n < 60) return [];
  const last = ctx.n - 1;
  const hits: SSignal[] = [];
  for (const name of STRATEGY_TIEBREAK.filter((id) => enabled.includes(id))) {
    const found = generateStrategy(name, ctx, { live: true }).filter((s) => s.idx === last);
    if (found.length) hits.push(found[found.length - 1]);
  }
  return hits;
}

/** Re-anchor SL/TP distances from the signal close onto the actual fill. */
export function reanchorStops(sig: SSignal, fill: number): { stop: number; target: number; slDist: number; tpDist: number } {
  const slDist = Math.abs(sig.entry - sig.stop);
  const tpDist = Math.abs(sig.target - sig.entry);
  if (sig.side === "buy") return { stop: fill - slDist, target: fill + tpDist, slDist, tpDist };
  return { stop: fill + slDist, target: fill - tpDist, slDist, tpDist };
}
