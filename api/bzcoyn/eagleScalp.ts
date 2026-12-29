/**
 * Eagle Way scalping engine — pure, deterministic, unit-testable.
 * Source rules: Eagle Way PDF (Bacardi Fx) + the 3 Eagle Way walkthrough videos.
 *
 * - Horizontal sensitivity rectangles from 2+ genuinely separated touches (never one wick cluster).
 * - Top-down zones: D1 -> H4 -> H1 -> M15 -> M5, weighted to recent zones and HTF confluence.
 * - Respect: touch the rectangle and close back out (close above for buy, close below for sell),
 *   then a second closed candle confirms by breaking the reaction candle's high/low.
 * - Disrespect: close decisively through the rectangle and confirm with the next close or a held retest.
 * - Stop sits beyond the rectangle; if too wide we SKIP (never drag SL inside the zone).
 * - Target: 1.5R, capped before the next opposing rectangle so we hop out at the next zone (>=1.2R room).
 * - Scalp management: per-position R multiples, break-even + ATR trail, time exit. No baskets, no martingale.
 */
import { atrSeries, type Candle } from "./indicators";

export type Side = "buy" | "sell";
export type HtfBias = "buy" | "sell" | "range";
export type EagleKind = "respect" | "disrespect" | "retest";
export type ZoneTf = "D1" | "H4" | "H1" | "M15" | "M5";

export interface Zone {
  id: string;
  low: number;
  high: number;
  touches: number;
  timeframe: ZoneTf;
  confluenceTfs: ZoneTf[];
  role: "high" | "low";
  weight: number;
  firstTouchMs: number;
  lastTouchMs: number;
}

export interface EagleSignalDraft {
  direction: Side;
  kind: EagleKind;
  zone: Zone;
  stop: number;
  reason: string;
}

export interface EagleSignal extends EagleSignalDraft {
  atr: number;
  candleTimeMs: number;
  bias: HtfBias;
  stopLoss: number;
  takeProfit: number;
  stopDistance: number;
  rewardRatio: number;
  zonePriceLow: number;
  zonePriceHigh: number;
}

export interface OrderPlanInput {
  side: Side;
  entry: number;
  point: number;
  digits: number;
  stopsLevel?: number | null;
  spread: number;
  atrM5: number;
  draft: EagleSignalDraft;
  zones: Zone[];
  tpStopMult?: number;
  maxStopAtrMult?: number;
  minRewardRatio?: number;
  symbolFloor?: number;
}

export interface OrderLevels {
  ok: boolean;
  error?: string;
  stopLoss: number;
  takeProfit: number;
  stopDistance: number;
  rewardRatio: number;
}

const TF_WEIGHT: Record<ZoneTf, number> = { D1: 40, H4: 32, H1: 24, M15: 14, M5: 10 };
const TF_ORDER: ZoneTf[] = ["D1", "H4", "H1", "M15", "M5"];

function roundDown(v: number, digits: number): number {
  const f = Math.pow(10, digits);
  return Math.floor(v * f + 1e-9) / f;
}
function roundUp(v: number, digits: number): number {
  const f = Math.pow(10, digits);
  return Math.ceil(v * f - 1e-9) / f;
}

/** Closed-pivot swing highs/lows (wing bars on each side must confirm). */
function pivotList(candles: Candle[], wing = 2): { index: number; price: number; kind: "high" | "low" }[] {
  const out: { index: number; price: number; kind: "high" | "low" }[] = [];
  for (let i = wing; i < candles.length - wing; i++) {
    const c = candles[i];
    let isHigh = true, isLow = true;
    for (let k = 1; k <= wing; k++) {
      if (c.high <= candles[i - k].high || c.high <= candles[i + k].high) isHigh = false;
      if (c.low >= candles[i - k].low || c.low >= candles[i + k].low) isLow = false;
    }
    if (isHigh) out.push({ index: i, price: c.high, kind: "high" });
    else if (isLow) out.push({ index: i, price: c.low, kind: "low" });
  }
  return out;
}

/**
 * Find horizontal rectangles from >=2 separated touches.
 * Touches closer than minSeparationBars merge into ONE plateau touch (so 4 bars of one
 * consolidation never count as 4 touches). Clusters keep touches chronological and tight.
 */
export function findZones(
  candles: Candle[],
  timeframe: ZoneTf,
  opts: { lookback?: number; maxWidthAtr?: number; minSeparationBars?: number; maxZones?: number } = {},
): Zone[] {
  const slice = candles.slice(-(opts.lookback ?? 150));
  if (slice.length < 15) return [];
  const a = atrSeries(slice, 14).at(-1);
  if (!a || !(a > 0)) return [];
  const wing = 2;
  const pivots = pivotList(slice, wing);
  const sep = opts.minSeparationBars ?? (timeframe === "M5" ? 6 : timeframe === "M15" ? 5 : 4);
  const maxWidth = (opts.maxWidthAtr ?? 1.1) * a;
  const pad = 0.07 * a;
  const found: (Zone & { kindKey: "high" | "low"; score: number })[] = [];

  for (const kindKey of ["high", "low"] as const) {
    const ps = pivots.filter((p) => p.kind === kindKey).sort((x, y) => x.price - y.price);
    const accepted: typeof found = [];
    const candidates: { low: number; high: number; touches: number; score: number; firstTouchMs: number; lastTouchMs: number; groupCenters: number }[] = [];
    for (const anchor of ps) {
      const members = ps.filter((p) => p.price >= anchor.price - 0.15 * a && p.price <= anchor.price + maxWidth);
      if (members.length < 2) continue;
      // Compress members into separated touch events in chronological order.
      const groups: { minP: number; maxP: number; firstIdx: number; lastIdx: number; sumP: number; n: number }[] = [];
      for (const m of [...members].sort((x, y) => x.index - y.index)) {
        const g = groups[groups.length - 1];
        if (g && m.index - g.lastIdx < sep) {
          g.minP = Math.min(g.minP, m.price); g.maxP = Math.max(g.maxP, m.price);
          g.lastIdx = m.index; g.sumP += m.price; g.n += 1;
        } else {
          groups.push({ minP: m.price, maxP: m.price, firstIdx: m.index, lastIdx: m.index, sumP: m.price, n: 1 });
        }
      }
      if (groups.length < 2) continue;
      const low = Math.max(0, Math.min(...groups.map((g) => g.minP)) - pad);
      const high = Math.max(...groups.map((g) => g.maxP)) + pad;
      const width = high - low;
      if (width <= 0 || width > maxWidth) continue;
      // Distinct touches should not all happen in one tiny burst at the start of history.
      const firstIdx = groups[0].firstIdx, lastIdx = groups[groups.length - 1].lastIdx;
      const spanBars = lastIdx - firstIdx;
      const ageBars = slice.length - 1 - lastIdx;
      const touches = groups.length;
      const score = touches * 12 + TF_WEIGHT[timeframe] - (width / a) * 5 - ageBars * 0.08 - Math.max(0, spanBars - 40) * 0.03;
      candidates.push({ low, high, touches, score, firstTouchMs: slice[firstIdx].timeMs, lastTouchMs: slice[lastIdx].timeMs, groupCenters: groups.reduce((s, g) => s + g.sumP / g.n, 0) / groups.length });
    }
    candidates.sort((x, y) => y.score - x.score);
    for (const c of candidates) {
      if (accepted.length >= (opts.maxZones ?? 5)) break;
      // Non-max suppression among same-kind clusters that sit on the same price band.
      const dup = accepted.some((z) => Math.abs((z.low + z.high) / 2 - (c.low + c.high) / 2) <= Math.max(z.high - z.low, c.high - c.low) * 0.6);
      if (dup) continue;
      const z: Zone & { kindKey: "high" | "low"; score: number } = {
        id: `${timeframe}-${kindKey}-${c.low.toFixed(5)}-${c.high.toFixed(5)}`,
        low: c.low, high: c.high, touches: c.touches, timeframe,
        confluenceTfs: [timeframe], role: kindKey, weight: c.score,
        firstTouchMs: c.firstTouchMs, lastTouchMs: c.lastTouchMs,
        kindKey, score: c.score,
      };
      accepted.push(z);
      found.push(z);
    }
  }
  return found.sort((x, y) => y.score - x.score).slice(0, (opts.maxZones ?? 5) + 2).map(({ kindKey: _k, score: _s, ...rest }) => rest);
}

/** Merge overlapping zones across timeframes into a confluence zone map, strongest first. */
export function buildZoneMap(
  input: { d1?: Candle[]; h4?: Candle[]; h1?: Candle[]; m15?: Candle[]; m5?: Candle[] },
  maxZones = 10,
): Zone[] {
  const raw: Zone[] = [
    ...findZones(input.d1 || [], "D1", { lookback: 150, maxWidthAtr: 1.2, maxZones: 5 }),
    ...findZones(input.h4 || [], "H4", { lookback: 150, maxWidthAtr: 1.2, maxZones: 5 }),
    ...findZones(input.h1 || [], "H1", { lookback: 160, maxWidthAtr: 1.15, maxZones: 5 }),
    ...findZones(input.m15 || [], "M15", { lookback: 140, maxWidthAtr: 1.1, maxZones: 5 }),
    ...findZones(input.m5 || [], "M5", { lookback: 130, maxWidthAtr: 1.05, maxZones: 4 }),
  ].sort((a, b) => b.weight - a.weight);

  const merged: Zone[] = [];
  for (const z of raw) {
    const hit = merged.find((m) => {
      const overlap = Math.min(m.high, z.high) - Math.max(m.low, z.low);
      return overlap > 0.35 * Math.min(m.high - m.low, z.high - z.low);
    });
    if (!hit) {
      merged.push({ ...z, confluenceTfs: [...z.confluenceTfs] });
      continue;
    }
    const w = hit.high - hit.low, zw = z.high - z.low;
    // Keep union unless it would bloat a tight zone into a very wide one.
    if (Math.max(hit.high, z.high) - Math.min(hit.low, z.low) <= Math.max(w, zw) * 1.6) {
      hit.low = Math.min(hit.low, z.low);
      hit.high = Math.max(hit.high, z.high);
    }
    hit.touches = Math.max(hit.touches, z.touches);
    hit.weight += Math.round(z.weight * 0.45);
    hit.confluenceTfs = TF_ORDER.filter((t) => hit.confluenceTfs.includes(t) || z.confluenceTfs.includes(t));
    hit.lastTouchMs = Math.max(hit.lastTouchMs, z.lastTouchMs);
    hit.id = `${hit.timeframe}+${hit.confluenceTfs.join("+")}-${hit.low.toFixed(5)}-${hit.high.toFixed(5)}`;
  }
  return merged.sort((a, b) => b.weight - a.weight || b.lastTouchMs - a.lastTouchMs).slice(0, maxZones);
}

/** HTF bias from D1/H4/H1 structure + H1 EMA trend. Neutral chop is "range", never a free pass to trade blind. */
export function computeHtfBias(d1: Candle[], h4: Candle[], h1: Candle[]): HtfBias {
  const struct = (cs: Candle[]): number => {
    if (cs.length < 24) return 0;
    const s = pivotList(cs.slice(-90), 2);
    const hs = s.filter((x) => x.kind === "high").slice(-2);
    const ls = s.filter((x) => x.kind === "low").slice(-2);
    let v = 0;
    if (hs.length === 2 && ls.length === 2) {
      if (hs[1].price > hs[0].price && ls[1].price >= ls[0].price) v = 2;
      else if (hs[1].price < hs[0].price && ls[1].price <= ls[0].price) v = -2;
    }
    return v;
  };
  let score = struct(h1) * 2 + struct(h4) * 2 + struct(d1);
  if (h1.length >= 55) {
    const cl = h1.map((c) => c.close);
    const ema = (vals: number[], p: number) => {
      const k = 2 / (p + 1); let e = vals.slice(0, p).reduce((a, b) => a + b, 0) / p;
      for (let i = p; i < vals.length; i++) e = vals[i] * k + e * (1 - k);
      return e;
    };
    const e20 = ema(cl, 20), e50 = ema(cl, 50);
    if (e20 > e50 && h1[h1.length - 1].close > e20) score += 3;
    else if (e20 < e50 && h1[h1.length - 1].close < e20) score -= 3;
  }
  if (score >= 5) return "buy";
  if (score <= -5) return "sell";
  return "range";
}

function hasHtfConfluence(z: Zone): boolean {
  return z.confluenceTfs.some((t) => t === "D1" || t === "H4" || t === "H1");
}

/**
 * Exact SL/TP from live entry quote. Stop stays beyond the rectangle (widened outward if broker minimum
 * stop distance requires it, NEVER pulled inside the zone). Target capped before next opposing rectangle.
 */
export function planEagleLevels(inp: OrderPlanInput): OrderLevels {
  const { side, entry, point, digits, draft, zones } = inp;
  const atr = inp.atrM5;
  if (!(entry > 0) || !(atr > 0) || !(point > 0)) return { ok: false, stopLoss: 0, takeProfit: 0, stopDistance: 0, rewardRatio: 0, error: "Invalid price or ATR." };
  const spread = Math.max(0, inp.spread || 0);
  const minStopDist = Math.max((inp.stopsLevel || 0) * point * 1.25, point * 12, spread * 3.5, 0.55 * atr, inp.symbolFloor || 0);
  const maxStopDist = (inp.maxStopAtrMult ?? 2.8) * atr;
  const minRR = inp.minRewardRatio ?? 1.2;
  const tpMult = inp.tpStopMult ?? 1.5;
  const z = draft.zone;
  const zPad = Math.max(0.12 * atr, spread * 1.5);

  let slRaw: number;
  if (side === "buy") {
    slRaw = Math.min(draft.stop, z.low) - 0; // draft.stop already includes touch wick + pad
    let sl = Math.min(slRaw, entry - minStopDist);
    // Guarantee stop remains below the rectangle bottom even after widening.
    sl = Math.min(sl, z.low - Math.max(0.05 * atr, point * 5));
    const sd = entry - sl;
    if (sd > maxStopDist + 1e-9) return { ok: false, stopLoss: sl, takeProfit: 0, stopDistance: sd, rewardRatio: 0, error: `Zone stop too wide (${sd.toFixed(digits)} > ${maxStopDist.toFixed(digits)})` };
    const opp = zones.filter((oz) => oz.low > z.high + zPad).sort((a, b) => a.low - b.low)[0];
    const rawTp = entry + tpMult * sd;
    let tp = rawTp;
    if (opp) {
      const oppEdge = opp.low - Math.max(0.06 * atr, spread);
      if (oppEdge < tp) tp = oppEdge;
    }
    tp = roundUp(tp, digits);
    sl = roundDown(sl, digits);
    const sdFinal = entry - sl, tpDist = tp - entry;
    if (sdFinal <= 0 || tpDist <= 0) return { ok: false, stopLoss: sl, takeProfit: tp, stopDistance: sdFinal, rewardRatio: 0, error: "Opposing rectangle overlaps entry — no scalp room" };
    const rr = tpDist / sdFinal;
    if (tpDist < minStopDist * 1.2 || rr < minRR - 1e-6) {
      return { ok: false, stopLoss: sl, takeProfit: tp, stopDistance: sdFinal, rewardRatio: rr, error: `Next rectangle leaves ${rr.toFixed(2)}R room (need ${minRR}R)` };
    }
    return { ok: true, stopLoss: sl, takeProfit: tp, stopDistance: sdFinal, rewardRatio: rr };
  }

  slRaw = Math.max(draft.stop, z.high) + 0;
  let sl = Math.max(slRaw, entry + minStopDist);
  sl = Math.max(sl, z.high + Math.max(0.05 * atr, point * 5));
  let sd = sl - entry;
  if (sd > maxStopDist + 1e-9) return { ok: false, stopLoss: sl, takeProfit: 0, stopDistance: sd, rewardRatio: 0, error: `Zone stop too wide (${sd.toFixed(digits)} > ${maxStopDist.toFixed(digits)})` };
  const opp = zones.filter((oz) => oz.high < z.low - zPad).sort((a, b) => b.high - a.high)[0];
  const rawTp = entry - tpMult * sd;
  let tp = rawTp;
  if (opp) {
    const oppEdge = opp.high + Math.max(0.06 * atr, spread);
    if (oppEdge > tp) tp = oppEdge;
  }
  tp = roundDown(tp, digits);
  sl = roundUp(sl, digits);
  sd = sl - entry;
  const tpDist = entry - tp;
  if (sd <= 0 || tpDist <= 0) return { ok: false, stopLoss: sl, takeProfit: tp, stopDistance: sd, rewardRatio: 0, error: "Opposing rectangle overlaps entry — no scalp room" };
  const rr = tpDist / sd;
  if (tpDist < minStopDist * 1.2 || rr < minRR - 1e-6) {
    return { ok: false, stopLoss: sl, takeProfit: tp, stopDistance: sd, rewardRatio: rr, error: `Next rectangle leaves ${rr.toFixed(2)}R room (need ${minRR}R)` };
  }
  return { ok: true, stopLoss: sl, takeProfit: tp, stopDistance: sd, rewardRatio: rr };
}

export interface EagleEvaluation {
  signal: EagleSignal | null;
  note: string;
  bias: HtfBias;
  support: Zone | null;
  resistance: Zone | null;
  zones: Zone[];
  atrM5: number | null;
}

/** Pure Eagle Way signal on closed candles only. Latest closed M1 bar must be the confirming candle. */
export function evaluateEagleSignal(inp: {
  m1: Candle[]; m5: Candle[]; zones: Zone[]; bias: HtfBias;
  point?: number; digits?: number; spreadPrice?: number; stopsLevel?: number | null;
  tpStopMult?: number; maxStopAtrMult?: number; minRewardRatio?: number;
}): EagleEvaluation {
  const { m1, m5, zones, bias } = inp;
  const last = m1[m1.length - 1];
  const price = last ? last.close : 0;
  const support = zones.filter((z) => z.high <= price).sort((a, b) => b.high - a.high)[0] || null;
  const resistance = zones.filter((z) => z.low >= price).sort((a, b) => a.low - b.low)[0] || null;
  const empty = (note: string): EagleEvaluation => ({ signal: null, note, bias, support, resistance, zones: zones.slice(0, 6), atrM5: null });
  if (m1.length < 20 || m5.length < 25) return empty("Warming up closed M1/M5 candles");
  const atrM5 = atrSeries(m5, 14).at(-1);
  const atrM1 = atrSeries(m1, 14).at(-1);
  if (!atrM5 || !atrM1 || atrM5 <= 0 || atrM1 <= 0) return empty("Waiting for valid ATR");
  if (!zones.length) return { ...empty("No 2-touch rectangle zones on recent candles yet"), atrM5 };

  const n = m1.length;
  const b = m1[n - 1];
  const barRange = b.high - b.low;
  const spreadEst = Math.max(0, inp.spreadPrice ?? last.spread ?? 0, b.spread || 0, atrM1 * 0.05);
  if (barRange > 4 * atrM1) return { ...empty("Skipping oversized news-spike candle on M1"), atrM5 };

  const point = inp.point ?? (price > 500 ? 0.01 : 0.00001);
  const digits = inp.digits ?? Math.max(0, Math.round(-Math.log10(point)));
  const approxEntry = (side: Side) => (side === "buy" ? b.close + spreadEst : b.close);
  const nearTol = 0.45 * atrM5;
  const recentWindow = m1.slice(-6);
  const recentLow = Math.min(...recentWindow.map((c) => c.low));
  const recentHigh = Math.max(...recentWindow.map((c) => c.high));

  interface Match { draft: EagleSignalDraft; touchTime: number }
  const matches: Match[] = [];

  for (const z of zones) {
    // Recent M1 price must have interacted with this rectangle.
    if (recentLow > z.high + nearTol || recentHigh < z.low - nearTol) continue;

    // Respect BUY: came from above (prev close > zone top), dipped into zone, closed back above it, then second close above reaction high.
    if (bias !== "sell") {
      for (let ri = n - 4; ri <= n - 2; ri++) {
        const r = m1[ri], prior = m1[ri - 1];
        if (prior.close > z.high && r.low <= z.high && r.low >= z.low - nearTol && r.close > z.high && b.timeMs > r.timeMs && b.close > r.high && b.close > b.open) {
          const stop = Math.min(z.low, r.low) - Math.max(0.12 * atrM5, spreadEst);
          matches.push({ touchTime: r.timeMs, draft: { direction: "buy", kind: "respect", zone: z, stop, reason: `Eagle Way respect BUY · ${z.confluenceTfs.join("/")} rectangle ${z.low.toFixed(digits)}–${z.high.toFixed(digits)} (${z.touches} touches) rejected; M1 closed above zone and above reaction high` } });
          break;
        }
      }
    }
    // Respect SELL: came from below (prev close < zone bottom), rallied into zone, closed back below it, then second close below reaction low.
    if (bias !== "buy") {
      for (let ri = n - 4; ri <= n - 2; ri++) {
        const r = m1[ri], prior = m1[ri - 1];
        if (prior.close < z.low && r.high >= z.low && r.high <= z.high + nearTol && r.close < z.low && b.timeMs > r.timeMs && b.close < r.low && b.close < b.open) {
          const stop = Math.max(z.high, r.high) + Math.max(0.12 * atrM5, spreadEst);
          matches.push({ touchTime: r.timeMs, draft: { direction: "sell", kind: "respect", zone: z, stop, reason: `Eagle Way respect SELL · ${z.confluenceTfs.join("/")} rectangle ${z.low.toFixed(digits)}–${z.high.toFixed(digits)} (${z.touches} touches) rejected; M1 closed below zone and below reaction low` } });
          break;
        }
      }
    }
    // Disrespect BUY: prior close <= zone top, break close decisively above, then held close / retest.
    if (bias === "buy" || (bias === "range" && hasHtfConfluence(z))) {
      for (let bi = n - 6; bi <= n - 2; bi++) {
        if (bi < 1) continue;
        const br = m1[bi], prev = m1[bi - 1];
        const brkBuf = Math.max(0.1 * atrM5, spreadEst * 0.5);
        const rangeBr = br.high - br.low || 1;
        if (prev.close <= z.high && br.close > z.high + brkBuf && br.close > br.open && (br.close - br.low) / rangeBr >= 0.55) {
          const stop = Math.min(z.low, ...m1.slice(bi - 1, n).map((c) => c.low)) - Math.max(0.1 * atrM5, spreadEst);
          // Retest of broken rectangle held above it?
          const retest = m1.slice(bi + 1, n - 1).some((c) => c.low <= z.high + nearTol * 0.5 && c.close > z.high);
          const confirmed = retest ? b.close > z.high && b.close > b.open : b.close > br.close && b.close > z.high + brkBuf && b.close > b.open;
          if (confirmed) {
            matches.push({ touchTime: br.timeMs, draft: { direction: "buy", kind: retest ? "retest" : "disrespect", zone: z, stop, reason: retest ? `Eagle Way retest BUY · ${z.confluenceTfs.join("/")} rectangle broke and held on retest; M1 confirming close` : `Eagle Way disrespect BUY · ${z.confluenceTfs.join("/")} rectangle broken and held above on two M1 closes` } });
            break;
          }
        }
      }
    }
    // Disrespect SELL mirror.
    if (bias === "sell" || (bias === "range" && hasHtfConfluence(z))) {
      for (let bi = n - 6; bi <= n - 2; bi++) {
        if (bi < 1) continue;
        const br = m1[bi], prev = m1[bi - 1];
        const brkBuf = Math.max(0.1 * atrM5, spreadEst * 0.5);
        const rangeBr = br.high - br.low || 1;
        if (prev.close >= z.low && br.close < z.low - brkBuf && br.close < br.open && (br.high - br.close) / rangeBr >= 0.55) {
          const stop = Math.max(z.high, ...m1.slice(bi - 1, n).map((c) => c.high)) + Math.max(0.1 * atrM5, spreadEst);
          const retest = m1.slice(bi + 1, n - 1).some((c) => c.high >= z.low - nearTol * 0.5 && c.close < z.low);
          const confirmed = retest ? b.close < z.low && b.close < b.open : b.close < br.close && b.close < z.low - brkBuf && b.close < b.open;
          if (confirmed) {
            matches.push({ touchTime: br.timeMs, draft: { direction: "sell", kind: retest ? "retest" : "disrespect", zone: z, stop, reason: retest ? `Eagle Way retest SELL · ${z.confluenceTfs.join("/")} rectangle broke and held on retest; M1 confirming close` : `Eagle Way disrespect SELL · ${z.confluenceTfs.join("/")} rectangle broken and held below on two M1 closes` } });
            break;
          }
        }
      }
    }
  }

  // Validate geometry & opposing-zone room through the single order-level planner.
  let roomNote = "";
  const valid: { sig: EagleSignal; rank: number }[] = [];
  for (const m of matches) {
    const entryEst = approxEntry(m.draft.direction);
    // Do not chase a candle that has already travelled far from the rectangle.
    const edgeDist = m.draft.direction === "buy" ? entryEst - m.draft.zone.high : m.draft.zone.low - entryEst;
    if (edgeDist > 2.2 * atrM5) { roomNote = "Reaction already extended >2.2 ATR from zone; waiting for a fresh touch"; continue; }
    const lv = planEagleLevels({
      side: m.draft.direction, entry: entryEst, point, digits, stopsLevel: inp.stopsLevel, spread: spreadEst,
      atrM5, draft: m.draft, zones, tpStopMult: inp.tpStopMult, maxStopAtrMult: inp.maxStopAtrMult, minRewardRatio: inp.minRewardRatio,
    });
    if (!lv.ok) { roomNote = lv.error || roomNote; continue; }
    const s: EagleSignal = {
      ...m.draft, atr: atrM5, candleTimeMs: b.timeMs, bias,
      stopLoss: lv.stopLoss, takeProfit: lv.takeProfit, stopDistance: lv.stopDistance, rewardRatio: lv.rewardRatio,
      zonePriceLow: m.draft.zone.low, zonePriceHigh: m.draft.zone.high,
    };
    valid.push({ sig: s, rank: m.draft.zone.weight + Math.min(lv.rewardRatio, 3) * 4 + m.touchTime / 1e13 });
  }
  if (valid.length) {
    valid.sort((x, y) => y.rank - x.rank);
    return { signal: valid[0].sig, note: valid[0].sig.reason, bias, support, resistance, zones: zones.slice(0, 6), atrM5 };
  }
  const supTxt = support ? `S ${support.low.toFixed(digits)}–${support.high.toFixed(digits)}` : "S —";
  const resTxt = resistance ? `R ${resistance.low.toFixed(digits)}–${resistance.high.toFixed(digits)}` : "R —";
  return { signal: null, note: roomNote || `Bias ${bias} · watching ${zones.length} rectangles (${supTxt}, ${resTxt}) · no confirmed M1 trigger`, bias, support, resistance, zones: zones.slice(0, 6), atrM5 };
}

export interface ScalpSizeResult {
  ok: boolean;
  volume: number;
  risk: number;
  riskBudget: number;
  minLotRisk: number;
  error?: string;
}

/** Risk-based lot size capped by a strict lot ceiling; min lot only when its SL risk is within allowance. */
export function sizeScalpPosition(p: {
  equity: number; minVolume: number; volumeStep: number; maxVolume: number;
  tickSize: number; tickValue: number; stopDistance: number;
  maxLotCap?: number; riskPerTradePct?: number; minLotMaxRiskPct?: number;
}): ScalpSizeResult {
  const maxCap = p.maxLotCap ?? 0.01;
  const riskPct = p.riskPerTradePct ?? 1;
  const minLotMaxPct = p.minLotMaxRiskPct ?? 1.5;
  const riskBudget = p.equity * (riskPct / 100);
  const lossPerLot = p.stopDistance > 0 && p.tickSize > 0 && p.tickValue > 0 ? (p.stopDistance / p.tickSize) * p.tickValue : NaN;
  const minLotRisk = Number.isFinite(lossPerLot) ? lossPerLot * p.minVolume : NaN;
  if (!p.equity || !(lossPerLot > 0) || !Number.isFinite(lossPerLot)) {
    return { ok: false, volume: 0, risk: 0, riskBudget, minLotRisk: Number.isFinite(minLotRisk) ? minLotRisk : 0, error: "Cannot size lot: invalid stop distance or broker tick value." };
  }
  const step = p.volumeStep > 0 ? p.volumeStep : 0.01;
  const cap = Math.min(maxCap, p.maxVolume > 0 ? p.maxVolume : maxCap);
  const dec = Math.max(0, (String(step).split(".")[1] || "").length);
  const raw = Math.min(cap, riskBudget / lossPerLot);
  const lot = Number((Math.floor(raw / step + 1e-9) * step).toFixed(dec));
  if (lot >= p.minVolume - 1e-9 && lot <= cap + 1e-9) {
    const risk = lossPerLot * lot;
    return { ok: true, volume: lot, risk: Number(risk.toFixed(2)), riskBudget: Number(riskBudget.toFixed(2)), minLotRisk: Number(minLotRisk.toFixed(2)) };
  }
  if (p.minVolume <= cap + 1e-9 && minLotRisk <= p.equity * (minLotMaxPct / 100) + 1e-9) {
    const v = Number(p.minVolume.toFixed(dec));
    return { ok: true, volume: v, risk: Number(minLotRisk.toFixed(2)), riskBudget: Number(riskBudget.toFixed(2)), minLotRisk: Number(minLotRisk.toFixed(2)) };
  }
  return { ok: false, volume: p.minVolume, risk: Number(minLotRisk.toFixed(2)), riskBudget: Number(riskBudget.toFixed(2)), minLotRisk: Number(minLotRisk.toFixed(2)), error: `Min-lot SL risk ${minLotRisk.toFixed(2)} exceeds ${minLotMaxPct}% scalp risk budget (${riskBudget.toFixed(2)})` };
}

export interface ScalpExitDecision {
  action: "hold" | "close" | "modify";
  stopLoss?: number;
  reason?: string;
}

/**
 * Per-position R-multiple scalp exit. Never widens SL, never removes SL, closes stagnant/max-hold scalps
 * so a scalp never turns into a multi-hour swing trade. R is reconstructed from original TP distance.
 */
export function evaluateScalpExit(p: {
  isSell: boolean; openPrice: number; currentPrice: number; stopLoss: number | null; takeProfit: number | null;
  netProfit: number; ageMs: number; atrM1: number; spreadPrice: number; minStopDist: number; point: number; digits: number;
  timeExitMinutes?: number; maxHoldMinutes?: number; tpStopMult?: number; earlyProfitMinutes?: number;
}): ScalpExitDecision {
  const timeExitMin = p.timeExitMinutes ?? 20;
  const maxHoldMin = p.maxHoldMinutes ?? Math.max(35, timeExitMin * 2);
  const ageMin = p.ageMs / 60_000;
  if (ageMin >= maxHoldMin) return { action: "close", reason: `Max scalp hold ${Math.round(maxHoldMin)}m reached` };

  const tp = p.takeProfit || 0;
  const rUnit = tp > 0 ? Math.abs(tp - p.openPrice) / (p.tpStopMult ?? 1.5) : p.stopLoss ? Math.abs(p.openPrice - p.stopLoss) : 0;
  if (!(rUnit > 0) || !(p.atrM1 > 0)) return { action: "hold" };
  const move = p.isSell ? p.openPrice - p.currentPrice : p.currentPrice - p.openPrice;
  const rNow = move / rUnit;

  if (ageMin >= timeExitMin && rNow < 0.35) return { action: "close", reason: `Scalp time exit after ${timeExitMin}m (${rNow.toFixed(2)}R, stalled)` };

  const costBuf = Math.max(p.spreadPrice * 1.2, rUnit * 0.04, p.point * 5);
  let candidate = p.isSell ? Infinity : -Infinity;
  if (rNow >= 0.75) {
    const be = p.isSell ? p.openPrice - costBuf : p.openPrice + costBuf;
    candidate = p.isSell ? Math.min(candidate, be) : Math.max(candidate, be);
  }
  if (rNow >= 1.0) {
    const trailD = Math.max(1.2 * p.atrM1, p.minStopDist * 1.3, p.spreadPrice * 4);
    const atrSl = p.isSell ? p.currentPrice + trailD : p.currentPrice - trailD;
    const lockHalf = p.isSell ? p.openPrice - 0.5 * move : p.openPrice + 0.5 * move;
    const best = p.isSell ? Math.min(atrSl, lockHalf) : Math.max(atrSl, lockHalf);
    candidate = p.isSell ? Math.min(candidate, best) : Math.max(candidate, best);
  }
  if (!Number.isFinite(candidate)) return { action: "hold" };
  // Keep broker minimum distance from current price without ever loosening the stop.
  const bounded = p.isSell ? Math.max(candidate, p.currentPrice + p.minStopDist) : Math.min(candidate, p.currentPrice - p.minStopDist);
  const newSl = Number((p.isSell ? roundUp(bounded, p.digits) : roundDown(bounded, p.digits)).toFixed(p.digits));
  if (!(newSl > 0)) return { action: "hold" };
  if (p.stopLoss != null && p.stopLoss > 0) {
    const tighter = p.isSell ? newSl < p.stopLoss - p.point : newSl > p.stopLoss + p.point;
    if (!tighter) return { action: "hold" };
  }
  // Never move SL to the wrong side of current price.
  if (p.isSell && newSl <= p.currentPrice) return { action: "hold" };
  if (!p.isSell && newSl >= p.currentPrice) return { action: "hold" };
  return { action: "modify", stopLoss: newSl, reason: rNow >= 1 ? `ATR trail (R ${rNow.toFixed(2)})` : "Break-even lock" };
}

export function shouldEarlyProfitClose(ageMs: number, netProfit: number, timeExitMinutes: number): boolean {
  // Scalps never close just because they are +tiny after 90s; they close on SL/TP, BE/trail, stall or max hold.
  return ageMs >= timeExitMinutes * 60_000 && netProfit > 0;
}

export interface ScalpDayLock {
  date: string;
  startEquity: number | null;
  lossLocked: boolean;
  targetLocked: boolean;
  reason: string | null;
}

/** Johannesburg calendar date (YYYY-MM-DD) without importing DB modules. */
export function johannesburgDayKey(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/**
 * Persistent, latched daily loss/target lock. Resets on a new Johannesburg date, never mid-day on equity bounce.
 */
export function evaluateScalpDayLock(p: {
  now?: Date; startEquity: number | null; equity: number | null; target?: number; todayNet?: number | null;
  dailyLossPct?: number; existing?: ScalpDayLock | null;
}): ScalpDayLock {
  const today = johannesburgDayKey(p.now);
  const lossPct = p.dailyLossPct ?? 3;
  const fresh = !p.existing || p.existing.date !== today
    ? { date: today, startEquity: p.startEquity, lossLocked: false, targetLocked: false, reason: null as string | null }
    : { ...p.existing, startEquity: p.existing.startEquity ?? p.startEquity };
  if (fresh.lossLocked || fresh.targetLocked) return fresh;
  if (p.equity != null && fresh.startEquity && fresh.startEquity > 0 && lossPct > 0) {
    const dd = ((fresh.startEquity - p.equity) / fresh.startEquity) * 100;
    if (dd >= lossPct) return { ...fresh, lossLocked: true, reason: `Daily loss limit reached (${dd.toFixed(2)}% from day-start equity). Robot locked until Johannesburg midnight.` };
  }
  if (p.target && p.target > 0 && p.todayNet != null && p.todayNet >= p.target) {
    return { ...fresh, targetLocked: true, reason: `Daily target reached (+${p.todayNet.toFixed(2)} >= ${p.target}). Robot locked until tomorrow.` };
  }
  return fresh;
}

export interface EagleBacktestTrade {
  side: Side; kind: EagleKind; entryTimeMs: number; exitTimeMs: number;
  entryPrice: number; exitPrice: number; initialSl: number; stopLoss: number; takeProfit: number;
  netPoints: number; netCurrency: number | null; exitReason: string;
}

/** Deterministic historical simulation using ONLY candles closed at each decision time (no lookahead). */
export function runEagleScalpBacktest(p: {
  m1: Candle[]; m5: Candle[]; m15?: Candle[]; h1: Candle[]; h4: Candle[]; d1: Candle[];
  point: number; digits: number; spreadPrice: number; tickValuePerPricePerUnit?: number | null;
  lotSize?: number; tpStopMult?: number; timeExitMinutes?: number; maxHoldMinutes?: number; commissionPerLot?: number;
  maxTrades?: number;
}): { trades: EagleBacktestTrade[]; netCurrency: number | null; wins: number; winRatePct: number | null } {
  const m1 = [...p.m1].sort((a, b) => a.timeMs - b.timeMs);
  const m5 = [...p.m5].sort((a, b) => a.timeMs - b.timeMs);
  const m15 = [...(p.m15 || [])].sort((a, b) => a.timeMs - b.timeMs);
  const h1 = [...p.h1].sort((a, b) => a.timeMs - b.timeMs), h4 = [...p.h4].sort((a, b) => a.timeMs - b.timeMs), d1 = [...p.d1].sort((a, b) => a.timeMs - b.timeMs);
  const closedBefore = (arr: Candle[], spanMs: number, tMs: number) => arr.filter((c) => c.timeMs + spanMs <= tMs);
  const trades: EagleBacktestTrade[] = [];
  const lot = p.lotSize ?? 0.01;
  let open: { side: Side; kind: EagleKind; entryTimeMs: number; entry: number; initialSl: number; sl: number; tp: number; atrM1: number } | null = null;
  let lastCandle = -1, cooldownUntil = 0;

  for (let i = 30; i < m1.length; i++) {
    const bar = m1[i];
    if (open) {
      const isSell = open.side === "sell";
      let exit: number | null = null, reason = "";
      // Stop first on ambiguous bars (conservative).
      if (!isSell && bar.low <= open.sl) { exit = Math.min(bar.open, open.sl); reason = "stop"; }
      else if (!isSell && bar.high >= open.tp) { exit = open.tp; reason = "target"; }
      else if (isSell && bar.high >= open.sl) { exit = Math.max(bar.open, open.sl); reason = "stop"; }
      else if (isSell && bar.low <= open.tp) { exit = open.tp; reason = "target"; }
      if (exit !== null) {
        const effExit = isSell ? exit + p.spreadPrice : exit;
        const netP = isSell ? open.entry - effExit : effExit - open.entry;
        const comm = p.commissionPerLot ? (p.commissionPerLot * lot) : 0;
        const netCur = p.tickValuePerPricePerUnit != null ? netP * p.tickValuePerPricePerUnit * lot - comm : null;
        trades.push({ side: open.side, kind: open.kind, entryTimeMs: open.entryTimeMs, exitTimeMs: bar.timeMs, entryPrice: open.entry, initialSl: open.initialSl, exitPrice: Number(effExit.toFixed(p.digits)), stopLoss: open.sl, takeProfit: open.tp, netPoints: netP / p.point, netCurrency: netCur != null ? Number(netCur.toFixed(2)) : null, exitReason: reason });
        open = null; cooldownUntil = i + 3;
        continue;
      }
      const atrM1 = atrSeries(m1.slice(Math.max(0, i - 40), i + 1), 14).at(-1) || open.atrM1;
      const curPrice = isSell ? bar.close + p.spreadPrice : bar.close;
      const dec = evaluateScalpExit({ isSell, openPrice: open.entry, currentPrice: curPrice, stopLoss: open.sl, takeProfit: open.tp, netProfit: netPApprox(isSell, open.entry, curPrice, lot, p.tickValuePerPricePerUnit), ageMs: bar.timeMs - open.entryTimeMs, atrM1, spreadPrice: p.spreadPrice, minStopDist: p.spreadPrice * 3.5, point: p.point, digits: p.digits, timeExitMinutes: p.timeExitMinutes, maxHoldMinutes: p.maxHoldMinutes, tpStopMult: p.tpStopMult });
      if (dec.action === "modify" && dec.stopLoss) open.sl = dec.stopLoss;
      else if (dec.action === "close") {
        const exitEff = curPrice;
        const netP = isSell ? open.entry - exitEff : exitEff - open.entry;
        const comm = p.commissionPerLot ? (p.commissionPerLot * lot) : 0;
        const netCur = p.tickValuePerPricePerUnit != null ? netP * p.tickValuePerPricePerUnit * lot - comm : null;
        trades.push({ side: open.side, kind: open.kind, entryTimeMs: open.entryTimeMs, exitTimeMs: bar.timeMs, entryPrice: open.entry, initialSl: open.initialSl, exitPrice: Number(exitEff.toFixed(p.digits)), stopLoss: open.sl, takeProfit: open.tp, netPoints: netP / p.point, netCurrency: netCur != null ? Number(netCur.toFixed(2)) : null, exitReason: dec.reason || "time" });
        open = null; cooldownUntil = i + 3;
      }
      continue;
    }
    if (i < cooldownUntil || i + 1 >= m1.length) continue;
    const tClose = bar.timeMs + 60_000; // close time of bar i = open time of bar i+1
    // Recompute zone map only on new closed M5 bars for speed and realism.
    const m5Closed = closedBefore(m5, 300_000, tClose);
    const lastM5Time = m5Closed[m5Closed.length - 1]?.timeMs ?? 0;
    const sigKey = lastM5Time; // evaluate only once per closed M5 bar (M1 confirmation inside still latest closed M1)
    if (sigKey === lastCandle) continue;
    lastCandle = sigKey;
    const m1Slice = m1.slice(0, i + 1);
    const zones = buildZoneMap({
      d1: closedBefore(d1, 86_400_000, tClose), h4: closedBefore(h4, 14_400_000, tClose),
      h1: closedBefore(h1, 3_600_000, tClose), m15: closedBefore(m15, 900_000, tClose), m5: m5Closed,
    }, 8);
    const bias = computeHtfBias(closedBefore(d1, 86_400_000, tClose), closedBefore(h4, 14_400_000, tClose), closedBefore(h1, 3_600_000, tClose));
    const ev = evaluateEagleSignal({ m1: m1Slice, m5: m5Closed, zones, bias, point: p.point, digits: p.digits, spreadPrice: p.spreadPrice, tpStopMult: p.tpStopMult });
    if (!ev.signal) continue;
    // Re-validate levels at next bar open (no entry at stale close).
    const next = m1[i + 1];
    const entry = ev.signal.direction === "buy" ? next.open + p.spreadPrice : next.open;
    const lv = planEagleLevels({ side: ev.signal.direction, entry, point: p.point, digits: p.digits, spread: p.spreadPrice, atrM5: ev.signal.atr, draft: ev.signal, zones, tpStopMult: p.tpStopMult });
    if (!lv.ok) continue;
    open = { side: ev.signal.direction, kind: ev.signal.kind, entryTimeMs: next.timeMs, entry, initialSl: lv.stopLoss, sl: lv.stopLoss, tp: lv.takeProfit, atrM1: atrSeries(m1Slice.slice(-40), 14).at(-1) || ev.signal.atr };
    // Entry bar itself is checked SL-first on the next loop iteration (conservative).
    if (trades.length >= (p.maxTrades ?? 200)) break;
  }
  const netCurrency = trades.length && trades.every((t) => t.netCurrency !== null) ? Number(trades.reduce((s, t) => s + (t.netCurrency || 0), 0).toFixed(2)) : null;
  const wins = trades.filter((t) => t.netPoints > 0).length;
  return { trades, netCurrency, wins, winRatePct: trades.length ? Number(((wins / trades.length) * 100).toFixed(1)) : null };
}

function netPApprox(isSell: boolean, entry: number, cur: number, lot: number, perUnit?: number | null): number {
  const diff = isSell ? entry - cur : cur - entry;
  return perUnit ? diff * perUnit * lot : diff;
}
