/**
 * COYN Structure v1 — SNR + trendline + SMC + QML + Head & Shoulders.
 * Signals on the latest closed M5 bar. Context from M15 and H1.
 * Buy rules are the mirror of the sell rules in docs/COYN_STRUCTURE_SPEC.md.
 */
import { pivots, wilderAtr, type Bar, type Side } from "./syntxStrategies";

export interface StructureSignal {
  side: Side;
  idx: number;
  entry: number;
  stop: number;
  target: number;
  score: number;
  grade: "A+" | "A" | "B";
  trigger: string;
  reason: string;
  zoneLo: number;
  zoneHi: number;
  atr: number;
  strategy: "coyn_structure";
}

export function gradeFromScore(score: number): "A+" | "A" | "B" | null {
  if (score >= 4) return "A+";
  if (score === 3) return "A";
  if (score === 2) return "B";
  return null;
}

interface Swing {
  i: number;
  price: number;
  kind: "high" | "low";
  body: number;
}

const LEFT = 3;
const RIGHT = 3;

function swingsOf(bars: Bar[]): Swing[] {
  const h = bars.map((b) => b.high);
  const l = bars.map((b) => b.low);
  const { ph, pl } = pivots(h, l, LEFT, RIGHT);
  const out: Swing[] = [];
  for (let i = 0; i < bars.length; i++) {
    const p = i - RIGHT;
    const isHigh = Number.isFinite(ph[i]);
    const isLow = Number.isFinite(pl[i]);
    if (isHigh && isLow) continue; // flat bar is not a swing
    if (isHigh) out.push({ i: p, price: ph[i], kind: "high", body: Math.max(bars[p].open, bars[p].close) });
    if (isLow) out.push({ i: p, price: pl[i], kind: "low", body: Math.min(bars[p].open, bars[p].close) });
  }
  const sorted = out.sort((a, b) => a.i - b.i || (a.kind === "high" ? -1 : 1));
  const collapsed: Swing[] = [];
  for (const s of sorted) {
    const prev = collapsed[collapsed.length - 1];
    if (prev && prev.kind === s.kind && s.i - prev.i <= RIGHT) {
      const better = s.kind === "high" ? s.price >= prev.price : s.price <= prev.price;
      if (better) collapsed[collapsed.length - 1] = s;
    } else collapsed.push(s);
  }
  return collapsed;
}

function atrAt(bars: Bar[]): number[] {
  return wilderAtr(bars.map((b) => b.high), bars.map((b) => b.low), bars.map((b) => b.close), 14);
}

export function h1Bias(h1: Bar[]): "bear" | "bull" | "neutral" {
  if (h1.length < 20) return "neutral";
  const sw = swingsOf(h1);
  const highs = sw.filter((s) => s.kind === "high");
  const lows = sw.filter((s) => s.kind === "low");
  const close = h1[h1.length - 1].close;
  let bear = false;
  let bull = false;
  if (highs.length >= 2 && lows.length >= 2) {
    const lh = highs[highs.length - 1].price < highs[highs.length - 2].price;
    const ll = lows[lows.length - 1].price < lows[lows.length - 2].price;
    const hh = highs[highs.length - 1].price > highs[highs.length - 2].price;
    const hl = lows[lows.length - 1].price > lows[lows.length - 2].price;
    if (lh && ll) bear = true;
    if (hh && hl) bull = true;
  }
  // CHoCH: close through the last higher low (bear) or last lower high (bull).
  if (lows.length >= 2 && lows[lows.length - 1].price > lows[lows.length - 2].price && close < lows[lows.length - 1].price) bear = true;
  if (highs.length >= 2 && highs[highs.length - 1].price < highs[highs.length - 2].price && close > highs[highs.length - 1].price) bull = true;
  if (bear && !bull) return "bear";
  if (bull && !bear) return "bull";
  if (bear && bull) return close < h1[h1.length - 2].close ? "bear" : "bull";
  return "neutral";
}

function lineAt(i1: number, p1: number, i2: number, p2: number, i: number): number {
  if (i2 === i1) return p2;
  return p1 + ((p2 - p1) * (i - i1)) / (i2 - i1);
}

/** Origin swing of the broken M5 trendline. Sell: the first low of the rising line. Buy: the first high of the falling line. */
export function brokenTrendlineOrigin(bars: Bar[], side: Side, last: number): number | null {
  const line = side === "sell" ? risingSellLine(bars, last) : fallingBuyLine(bars, last);
  return line?.origin ?? null;
}

function fairValueGaps(bars: Bar[], side: Side, last: number): Array<{ lo: number; hi: number }> {
  const gaps: Array<{ lo: number; hi: number }> = [];
  for (let i = Math.max(2, last - 60); i <= last; i++) {
    if (side === "sell" && bars[i - 2].low > bars[i].high) gaps.push({ lo: bars[i].high, hi: bars[i - 2].low });
    if (side === "buy" && bars[i - 2].high < bars[i].low) gaps.push({ lo: bars[i - 2].high, hi: bars[i].low });
  }
  return gaps;
}

function overlapsGap(zoneLo: number, zoneHi: number, gaps: Array<{ lo: number; hi: number }>): boolean {
  return gaps.some((g) => zoneLo <= g.hi && zoneHi >= g.lo);
}

function htfZoneRespected(bars: Bar[], side: Side): boolean {
  if (bars.length < 20) return false;
  const last = bars.length - 1;
  const sw = swingsOf(bars);
  if (side === "sell") {
    const highs = sw.filter((s) => s.kind === "high");
    if (highs.length < 2) return false;
    const prev = highs[highs.length - 2];
    const zone = highs[highs.length - 1];
    let swept = false;
    for (let i = prev.i + 1; i <= last; i++) {
      if (bars[i].high > prev.price && bars[i].close < prev.price) swept = true;
    }
    if (!swept) return false;
    for (let i = zone.i + 1; i <= last; i++) {
      if (bars[i].high >= zone.body && bars[i].close < zone.body) return true;
    }
    return false;
  }
  const lows = sw.filter((s) => s.kind === "low");
  if (lows.length < 2) return false;
  const prev = lows[lows.length - 2];
  const zone = lows[lows.length - 1];
  let swept = false;
  for (let i = prev.i + 1; i <= last; i++) {
    if (bars[i].low < prev.price && bars[i].close > prev.price) swept = true;
  }
  if (!swept) return false;
  for (let i = zone.i + 1; i <= last; i++) {
    if (bars[i].low <= zone.body && bars[i].close > zone.body) return true;
  }
  return false;
}

function risingSellLine(bars: Bar[], last: number): { origin: number; broken: boolean } | null {
  const lows = swingsOf(bars).filter((s) => s.kind === "low" && s.i <= last - RIGHT);
  for (let n = lows.length - 1; n >= 1; n--) {
    const a = lows[n - 1];
    const b = lows[n];
    if (!(b.price > a.price) || b.i <= a.i) continue;
    let respected = false;
    let brokenAt = -1;
    for (let i = b.i + 1; i <= last; i++) {
      const line = lineAt(a.i, a.price, b.i, b.price, i);
      if (bars[i].close > line) respected = true;
      if (respected && bars[i].close < line) { brokenAt = i; break; }
    }
    if (brokenAt >= 0 && last - brokenAt <= 60) return { origin: a.price, broken: true };
  }
  return null;
}

function fallingBuyLine(bars: Bar[], last: number): { origin: number; broken: boolean } | null {
  const highs = swingsOf(bars).filter((s) => s.kind === "high" && s.i <= last - RIGHT);
  for (let n = highs.length - 1; n >= 1; n--) {
    const a = highs[n - 1];
    const b = highs[n];
    if (!(b.price < a.price) || b.i <= a.i) continue;
    let respected = false;
    let brokenAt = -1;
    for (let i = b.i + 1; i <= last; i++) {
      const line = lineAt(a.i, a.price, b.i, b.price, i);
      if (bars[i].close < line) respected = true;
      if (respected && bars[i].close > line) { brokenAt = i; break; }
    }
    if (brokenAt >= 0 && last - brokenAt <= 60) return { origin: a.price, broken: true };
  }
  return null;
}

function trendlineBroken(bars: Bar[], side: Side, last: number): boolean {
  return side === "sell" ? Boolean(risingSellLine(bars, last)?.broken) : Boolean(fallingBuyLine(bars, last)?.broken);
}

interface Zone { lo: number; hi: number; level: number; kind: "res" | "sup" }

function snrZones(m5: Bar[], m15: Bar[], atr: number, last: number): Zone[] {
  const zones: Zone[] = [];
  const from = Math.max(0, last - 288);
  const add = (bars: Bar[], offsetBars: Bar[]) => {
    for (const s of swingsOf(bars)) {
      const t = bars[s.i]?.timeMs;
      const m5i = offsetBars.findIndex((b) => b.timeMs === t);
      if (m5i >= 0 && m5i < from) continue;
      const half = 0.15 * atr;
      if (s.kind === "high") zones.push({ lo: s.body - half, hi: s.body + half, level: s.body, kind: "res" });
      else zones.push({ lo: s.body - half, hi: s.body + half, level: s.body, kind: "sup" });
    }
  };
  add(m5, m5);
  add(m15, m5);
  // Flip: support closed below becomes resistance, and the reverse.
  for (const z of zones) {
    for (let i = from; i <= last; i++) {
      if (z.kind === "sup" && m5[i].close < z.lo) z.kind = "res";
      else if (z.kind === "res" && m5[i].close > z.hi) z.kind = "sup";
    }
  }
  return zones;
}

function overlaps(zoneLo: number, zoneHi: number, zones: Zone[], kind: "res" | "sup"): boolean {
  return zones.some((z) => z.kind === kind && zoneLo <= z.hi && zoneHi >= z.lo);
}

function sweptHigh(bars: Bar[], last: number): boolean {
  const highs = swingsOf(bars).filter((s) => s.kind === "high" && s.i < last);
  if (!highs.length) return false;
  const recent = highs[highs.length - 1];
  for (let i = Math.max(recent.i + 1, last - 12); i <= last; i++) {
    if (bars[i].high > recent.price && bars[i].close < recent.price) return true;
  }
  return false;
}

function sweptLow(bars: Bar[], last: number): boolean {
  const lows = swingsOf(bars).filter((s) => s.kind === "low" && s.i < last);
  if (!lows.length) return false;
  const recent = lows[lows.length - 1];
  for (let i = Math.max(recent.i + 1, last - 12); i <= last; i++) {
    if (bars[i].low < recent.price && bars[i].close > recent.price) return true;
  }
  return false;
}

interface Trigger {
  kind: "QML" | "H&S" | "inverse H&S" | "CHoCH" | "BOS";
  side: Side;
  zoneLo: number;
  zoneHi: number;
  level: number;
  extreme: number;
}

function qmlTriggers(bars: Bar[], atr: number, last: number): Trigger[] {
  const sw = swingsOf(bars).filter((s) => s.i <= last);
  const out: Trigger[] = [];
  for (let n = 0; n + 3 < sw.length; n++) {
    const a = sw[n], b = sw[n + 1], c = sw[n + 2], d = sw[n + 3];
    if (a.kind === "high" && b.kind === "low" && c.kind === "high" && d.kind === "low" && c.price > a.price && bars[d.i].close < b.price && last - d.i <= 60 && last > d.i) {
      const half = 0.25 * atr;
      out.push({ kind: "QML", side: "sell", zoneLo: a.price - half, zoneHi: a.price + half, level: a.price, extreme: a.price + half });
    }
    if (a.kind === "low" && b.kind === "high" && c.kind === "low" && d.kind === "high" && c.price < a.price && bars[d.i].close > b.price && last - d.i <= 60 && last > d.i) {
      const half = 0.25 * atr;
      out.push({ kind: "QML", side: "buy", zoneLo: a.price - half, zoneHi: a.price + half, level: a.price, extreme: a.price - half });
    }
  }
  return out;
}

function hsTriggers(bars: Bar[], atr: number, last: number): Trigger[] {
  const sw = swingsOf(bars).filter((s) => s.i <= last);
  const out: Trigger[] = [];
  const highs = sw.filter((s) => s.kind === "high");
  const lows = sw.filter((s) => s.kind === "low");
  for (let n = 0; n + 2 < highs.length; n++) {
    const ls = highs[n], head = highs[n + 1], rs = highs[n + 2];
    if (!(head.price > ls.price && rs.price < head.price)) continue;
    const leftLow = lows.filter((x) => x.i > ls.i && x.i < head.i).sort((x, y) => x.price - y.price)[0];
    const rightLow = lows.filter((x) => x.i > head.i && x.i < rs.i).sort((x, y) => x.price - y.price)[0];
    if (!leftLow || !rightLow) continue;
    const neckAtRs = lineAt(leftLow.i, leftLow.price, rightLow.i, rightLow.price, rs.i);
    const shoulderBand = 0.35 * (head.price - neckAtRs);
    if (Math.abs(rs.price - ls.price) > shoulderBand) continue;
    let broke = -1;
    for (let i = rs.i + 1; i <= last; i++) {
      const neck = lineAt(leftLow.i, leftLow.price, rightLow.i, rightLow.price, i);
      if (bars[i].close < neck) { broke = i; break; }
    }
    if (broke < 0 || broke === last || last - broke > 60) continue; // retest only, within 60 bars of the break
    const half = 0.25 * atr;
    const neckNow = lineAt(leftLow.i, leftLow.price, rightLow.i, rightLow.price, last);
    out.push({ kind: "H&S", side: "sell", zoneLo: Math.min(rs.price, neckNow) - half, zoneHi: Math.max(rs.price, neckNow) + half, level: neckNow, extreme: rs.price });
  }
  for (let n = 0; n + 2 < lows.length; n++) {
    const ls = lows[n], head = lows[n + 1], rs = lows[n + 2];
    if (!(head.price < ls.price && rs.price > head.price)) continue;
    const leftHigh = highs.filter((x) => x.i > ls.i && x.i < head.i).sort((x, y) => y.price - x.price)[0];
    const rightHigh = highs.filter((x) => x.i > head.i && x.i < rs.i).sort((x, y) => y.price - x.price)[0];
    if (!leftHigh || !rightHigh) continue;
    const neckAtRs = lineAt(leftHigh.i, leftHigh.price, rightHigh.i, rightHigh.price, rs.i);
    const shoulderBand = 0.35 * (neckAtRs - head.price);
    if (Math.abs(rs.price - ls.price) > shoulderBand) continue;
    let broke = -1;
    for (let i = rs.i + 1; i <= last; i++) {
      const neck = lineAt(leftHigh.i, leftHigh.price, rightHigh.i, rightHigh.price, i);
      if (bars[i].close > neck) { broke = i; break; }
    }
    if (broke < 0 || broke === last || last - broke > 60) continue;
    const half = 0.25 * atr;
    const neckNow = lineAt(leftHigh.i, leftHigh.price, rightHigh.i, rightHigh.price, last);
    out.push({ kind: "inverse H&S", side: "buy", zoneLo: Math.min(rs.price, neckNow) - half, zoneHi: Math.max(rs.price, neckNow) + half, level: neckNow, extreme: rs.price });
  }
  return out;
}

function lastOppositeCandle(bars: Bar[], brk: number, bullish: boolean): number {
  // The order block is the last opposite candle before the break, not the break candle itself.
  for (let i = brk - 1; i >= Math.max(0, brk - 12); i--) {
    if (bullish ? bars[i].close > bars[i].open : bars[i].close < bars[i].open) return i;
  }
  return -1;
}

function firstCloseBeyond(bars: Bar[], from: number, last: number, level: number, below: boolean): number {
  for (let i = from; i <= last; i++) {
    if (below ? bars[i].close < level : bars[i].close > level) return i;
  }
  return -1;
}

/**
 * CHoCH is a change of character: a close through the swing that was protecting the trend.
 * Bearish: close below the latest higher low. Bullish: close above the latest lower high.
 * A liquidity sweep is a separate event and is not required for the CHoCH itself.
 */
function chochTriggers(bars: Bar[], last: number): Trigger[] {
  const sw = swingsOf(bars).filter((s) => s.i <= last);
  const out: Trigger[] = [];
  const highs = sw.filter((s) => s.kind === "high");
  const lows = sw.filter((s) => s.kind === "low");
  for (let h = 1; h < lows.length; h++) {
    const prev = lows[h - 1];
    const hl = lows[h];
    if (!(hl.price > prev.price)) continue;
    const brk = firstCloseBeyond(bars, hl.i + 1, last, hl.price, true);
    if (brk < 0 || brk === last || last - brk > 60) continue;
    const ob = lastOppositeCandle(bars, brk, true);
    if (ob < 0) continue;
    out.push({ kind: "CHoCH", side: "sell", zoneLo: bars[ob].low, zoneHi: bars[ob].high, level: bars[ob].high, extreme: bars[ob].high });
  }
  for (let h = 1; h < highs.length; h++) {
    const prev = highs[h - 1];
    const lh = highs[h];
    if (!(lh.price < prev.price)) continue;
    const brk = firstCloseBeyond(bars, lh.i + 1, last, lh.price, false);
    if (brk < 0 || brk === last || last - brk > 60) continue;
    const ob = lastOppositeCandle(bars, brk, false);
    if (ob < 0) continue;
    out.push({ kind: "CHoCH", side: "buy", zoneLo: bars[ob].low, zoneHi: bars[ob].high, level: bars[ob].low, extreme: bars[ob].low });
  }
  return out;
}

/**
 * BOS is continuation: price closes beyond the swing in the direction of the current trend.
 * Bearish BOS breaks a lower low. Bullish BOS breaks a higher high.
 */
function bosTriggers(bars: Bar[], last: number): Trigger[] {
  const sw = swingsOf(bars).filter((s) => s.i <= last);
  const out: Trigger[] = [];
  const highs = sw.filter((s) => s.kind === "high");
  const lows = sw.filter((s) => s.kind === "low");
  for (let h = 1; h < lows.length; h++) {
    const prev = lows[h - 1];
    const ll = lows[h];
    if (!(ll.price < prev.price)) continue;
    const brk = firstCloseBeyond(bars, ll.i + 1, last, ll.price, true);
    if (brk < 0 || brk === last || last - brk > 60) continue;
    const ob = lastOppositeCandle(bars, brk, true);
    if (ob < 0) continue;
    out.push({ kind: "BOS", side: "sell", zoneLo: bars[ob].low, zoneHi: bars[ob].high, level: bars[ob].high, extreme: bars[ob].high });
  }
  for (let h = 1; h < highs.length; h++) {
    const prev = highs[h - 1];
    const hh = highs[h];
    if (!(hh.price > prev.price)) continue;
    const brk = firstCloseBeyond(bars, hh.i + 1, last, hh.price, false);
    if (brk < 0 || brk === last || last - brk > 60) continue;
    const ob = lastOppositeCandle(bars, brk, false);
    if (ob < 0) continue;
    out.push({ kind: "BOS", side: "buy", zoneLo: bars[ob].low, zoneHi: bars[ob].high, level: bars[ob].low, extreme: bars[ob].low });
  }
  return out;
}

function inZone(bar: Bar, t: Trigger): boolean {
  return bar.high >= t.zoneLo && bar.low <= t.zoneHi;
}

function fmt(n: number): string {
  return n >= 1000 ? n.toFixed(0) : n.toFixed(2);
}

export function detectCoynStructure(m5: Bar[], m15: Bar[], h1: Bar[], spread: number, pairLabel: string, m30: Bar[] = []): StructureSignal | null {
  if (m5.length < 80) return null;
  const last = m5.length - 1;
  const atrs = atrAt(m5);
  const atr = atrs[last];
  if (!(atr > 0)) return null;
  const bias = h1Bias(h1.length >= 20 ? h1 : m5);
  const bar = m5[last];
  const zones = snrZones(m5, m15, atr, last);
  const triggers = [...qmlTriggers(m5, atr, last), ...hsTriggers(m5, atr, last), ...chochTriggers(m5, last), ...bosTriggers(m5, last)];

  const scored: StructureSignal[] = [];
  for (const side of ["sell", "buy"] as Side[]) {
    if (side === "sell" && bias === "bull") continue;
    if (side === "buy" && bias === "bear") continue;
    const mine = triggers.filter((t) => t.side === side && inZone(bar, t));
    if (!mine.length) continue;
    const bearishClose = bar.close < bar.open;
    const bullishClose = bar.close > bar.open;
    if (side === "sell" && !bearishClose) continue;
    if (side === "buy" && !bullishClose) continue;

    const kinds = [...new Set(mine.map((t) => t.kind))];
    let score = 0;
    const bits: string[] = [];
    if ((side === "sell" && bias === "bear") || (side === "buy" && bias === "bull")) {
      score += 1;
      bits.push(side === "sell" ? "H1 bearish" : "H1 bullish");
    }
    if (trendlineBroken(m5, side, last)) {
      score += 1;
      bits.push("trendline broken");
    }
    const zLo = Math.min(...mine.map((t) => t.zoneLo));
    const zHi = Math.max(...mine.map((t) => t.zoneHi));
    if (overlaps(zLo, zHi, zones, side === "sell" ? "res" : "sup")) {
      score += 1;
      bits.push(side === "sell" ? "SNR resistance" : "SNR support");
    }
    if (kinds.length >= 2) {
      score += 1;
      bits.push("second trigger");
    }
    if (side === "sell" ? sweptHigh(m5, last) : sweptLow(m5, last)) {
      score += 1;
      bits.push("liquidity sweep");
    }
    if (htfZoneRespected(m15, side)) {
      score += 1;
      bits.push(side === "sell" ? "M15 supply respected after sweep" : "M15 demand respected after sweep");
    }
    if (htfZoneRespected(m30, side)) {
      score += 1;
      bits.push(side === "sell" ? "M30 supply respected after sweep" : "M30 demand respected after sweep");
    }
    const grade = gradeFromScore(score);
    if (!grade) continue;

    const gaps = fairValueGaps(m5, side, last);
    const mix = mine.filter((t) => (t.kind === "CHoCH" || t.kind === "BOS") && overlapsGap(t.zoneLo, t.zoneHi, gaps));
    const entryPool = mix.length ? mix : mine;
    const primary = entryPool[0];
    if (mix.length) bits.push("order block overlaps fair value gap");

    const entry = bar.close;
    const above = entryPool.filter((t) => side === "sell" ? t.zoneHi > entry : t.zoneLo < entry);
    const pool = above.length ? above : entryPool;
    const nearest = side === "sell"
      ? pool.reduce((best, t) => (t.zoneHi < best.zoneHi ? t : best))
      : pool.reduce((best, t) => (t.zoneLo > best.zoneLo ? t : best));
    const stop = side === "sell" ? nearest.zoneHi + 0.15 * atr : nearest.zoneLo - 0.15 * atr;
    const risk = Math.abs(entry - stop);
    const minRisk = Math.max(2.5 * spread, 0.6 * atr);
    if (!(risk > 0) || risk < minRisk || risk > 4.5 * atr) continue;
    if (side === "sell" && !(stop > entry)) continue;
    if (side === "buy" && !(stop < entry)) continue;

    const origin = brokenTrendlineOrigin(m5, side, last);
    if (origin == null) continue;
    if (side === "sell" && !(origin < entry)) continue;
    if (side === "buy" && !(origin > entry)) continue;
    const reward = Math.abs(entry - origin);
    if (reward < 1.5 * risk) continue;
    const target = origin;

    const levelWord = side === "sell" ? "resistance" : "support";
    const reason = `${side.toUpperCase()} ${pairLabel} · ${grade}: ${primary.kind} retest at ${fmt(primary.level)} ${levelWord}. ${bits.join(", ")}. Score ${score}. SL ${fmt(stop)} beyond the nearest retested zone. TP ${fmt(target)} at the trendline origin.`;
    scored.push({ side, idx: last, entry, stop, target, score, grade, trigger: primary.kind, reason, zoneLo: nearest.zoneLo, zoneHi: nearest.zoneHi, atr, strategy: "coyn_structure" });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  return scored[0];
}

/** One re-entry: price is back in the same zone and the closed bar rejects it. */
export function reentryRejection(bar: Bar, side: Side, zoneLo: number, zoneHi: number): boolean {
  const touched = bar.high >= zoneLo && bar.low <= zoneHi;
  if (!touched) return false;
  return side === "sell" ? bar.close < bar.open : bar.close > bar.open;
}
