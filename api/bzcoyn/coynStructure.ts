/**
 * COYN Structure v1 — SNR + trendline + SMC + QML + Head & Shoulders.
 * Signals on closed M5 structure. M1 may confirm a retest after the M5 break.
 * Buy rules are the mirror of the sell rules in docs/COYN_STRUCTURE_SPEC.md.
 */
import { pivots, wilderAtr, type Bar, type Side } from "./syntxStrategies";
import {
  brokenTrendline, findTrendline, lineAt, planTrendTargets, type SwingPoint, type Trendline,
} from "./coynTrendline";

export interface ChartMark {
  kind: string;
  i: number;
  price: number;
  label: string;
}

export interface ChartZone {
  lo: number;
  hi: number;
  label: string;
}

export interface StructureOverlays {
  swings: Array<{ i: number; price: number; kind: "high" | "low" }>;
  trendline: Trendline | null;
  zones: ChartZone[];
  marks: ChartMark[];
}

export interface StructureSignal {
  side: Side;
  idx: number;
  entry: number;
  stop: number;
  target: number;
  tp1: number;
  tp2: number;
  score: number;
  grade: "A+" | "A";
  trigger: string;
  reason: string;
  zoneLo: number;
  zoneHi: number;
  atr: number;
  strategy: "coyn_structure";
  confirmations: string[];
  missing: string[];
  conflicts: string[];
  entryType: "market";
  stopReason: string;
  targetReason: string;
  overlays: StructureOverlays;
}

export interface StructureScan {
  signal: StructureSignal | null;
  rejectReason: string | null;
  waiting: string | null;
  overlays: StructureOverlays;
  grade: "A+" | "A" | "B" | null;
}

export function gradeFromScore(score: number): "A+" | "A" | "B" | null {
  if (score >= 5) return "A+";
  if (score >= 3) return "A";
  if (score === 2) return "B";
  return null;
}

const LEFT = 3;
const RIGHT = 3;

export function swingsOf(bars: Bar[]): SwingPoint[] {
  const h = bars.map((b) => b.high);
  const l = bars.map((b) => b.low);
  const { ph, pl } = pivots(h, l, LEFT, RIGHT);
  const out: SwingPoint[] = [];
  for (let i = 0; i < bars.length; i++) {
    const p = i - RIGHT;
    const isHigh = Number.isFinite(ph[i]);
    const isLow = Number.isFinite(pl[i]);
    if (isHigh && isLow) continue;
    if (isHigh) out.push({ i: p, price: ph[i], kind: "high", body: Math.max(bars[p].open, bars[p].close) });
    if (isLow) out.push({ i: p, price: pl[i], kind: "low", body: Math.min(bars[p].open, bars[p].close) });
  }
  const sorted = out.sort((a, b) => a.i - b.i || (a.kind === "high" ? -1 : 1));
  const collapsed: SwingPoint[] = [];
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
  if (lows.length >= 2 && lows[lows.length - 1].price > lows[lows.length - 2].price && close < lows[lows.length - 1].price) bear = true;
  if (highs.length >= 2 && highs[highs.length - 1].price < highs[highs.length - 2].price && close > highs[highs.length - 1].price) bull = true;
  if (bear && !bull) return "bear";
  if (bull && !bear) return "bull";
  if (bear && bull) return close < h1[h1.length - 2].close ? "bear" : "bull";
  return "neutral";
}

/** Origin swing of the broken M5 trendline. Sell: the first low of the rising line. Buy: the first high of the falling line. */
export function brokenTrendlineOrigin(bars: Bar[], side: Side, last: number): number | null {
  const atrs = atrAt(bars);
  const atr = atrs[last] || 0;
  const line = brokenTrendline(bars, swingsOf(bars), side, last, atr > 0 ? atr : 1);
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
    if (broke < 0 || broke === last || last - broke > 60) continue;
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

function emptyOverlays(): StructureOverlays {
  return { swings: [], trendline: null, zones: [], marks: [] };
}

function buildOverlays(m5: Bar[], last: number, atr: number, side: Side | null, triggers: Trigger[], zones: Zone[]): StructureOverlays {
  const sw = swingsOf(m5).filter((s) => s.i <= last);
  const line = side ? findTrendline(m5, sw, side, last, atr) : (findTrendline(m5, sw, "sell", last, atr) || findTrendline(m5, sw, "buy", last, atr));
  const marks: ChartMark[] = [];
  for (const s of sw.slice(-12)) marks.push({ kind: s.kind === "high" ? "swing-high" : "swing-low", i: s.i, price: s.price, label: s.kind === "high" ? "SH" : "SL" });
  if (line) {
    for (const t of line.touches.filter((x) => x.meaningful).slice(-6)) {
      marks.push({ kind: "touch", i: t.i, price: t.price, label: "Touch" });
    }
    if (line.brokenAt != null) {
      marks.push({ kind: "breakout", i: line.brokenAt, price: m5[line.brokenAt].close, label: "Break" });
    }
  }
  for (const t of triggers.slice(-6)) {
    marks.push({ kind: t.kind, i: last, price: t.level, label: t.kind });
  }
  return {
    swings: sw.slice(-16).map((s) => ({ i: s.i, price: s.price, kind: s.kind })),
    trendline: line,
    zones: zones.slice(-8).map((z) => ({ lo: z.lo, hi: z.hi, label: z.kind === "res" ? "Supply" : "Demand" })),
    marks,
  };
}

function independentScore(opts: {
  side: Side;
  bias: "bear" | "bull" | "neutral";
  lineBroken: boolean;
  structure: boolean;
  sweep: boolean;
  zone: boolean;
  pattern: boolean;
  htf: boolean;
}): { score: number; bits: string[]; missing: string[]; conflicts: string[] } {
  const bits: string[] = [];
  const missing: string[] = [];
  const conflicts: string[] = [];
  let score = 0;
  if ((opts.side === "sell" && opts.bias === "bear") || (opts.side === "buy" && opts.bias === "bull")) {
    score += 1;
    bits.push(opts.side === "sell" ? "H1 bearish" : "H1 bullish");
  } else if ((opts.side === "sell" && opts.bias === "bull") || (opts.side === "buy" && opts.bias === "bear")) {
    conflicts.push("H1 bias conflicts with the setup");
  } else missing.push("H1 bias is neutral");
  if (opts.lineBroken) {
    score += 1;
    bits.push("trendline broken on a candle close");
  } else missing.push("no confirmed trendline break");
  if (opts.structure) {
    score += 1;
    bits.push("CHoCH or BOS structure");
  } else missing.push("no CHoCH or BOS");
  if (opts.sweep) {
    score += 1;
    bits.push("liquidity sweep");
  } else missing.push("no liquidity sweep");
  if (opts.zone && (opts.structure || opts.sweep || opts.lineBroken)) {
    score += 1;
    bits.push(opts.side === "sell" ? "supply or SNR resistance" : "demand or SNR support");
  } else if (opts.zone) {
    missing.push("zone present without structure or liquidity");
  } else missing.push("no relevant zone");
  if (opts.pattern) {
    score += 1;
    bits.push("QML or head-and-shoulders");
  }
  if (opts.htf) {
    score += 1;
    bits.push(opts.side === "sell" ? "higher-timeframe supply respected after sweep" : "higher-timeframe demand respected after sweep");
  }
  return { score, bits, missing, conflicts };
}

export function scanCoynStructure(m5: Bar[], m15: Bar[], h1: Bar[], spread: number, pairLabel: string, m30: Bar[] = []): StructureScan {
  if (m5.length < 80) return { signal: null, rejectReason: "Need more M5 history.", waiting: null, overlays: emptyOverlays(), grade: null };
  const last = m5.length - 1;
  const atrs = atrAt(m5);
  const atr = atrs[last];
  if (!(atr > 0)) return { signal: null, rejectReason: "ATR is unavailable.", waiting: null, overlays: emptyOverlays(), grade: null };
  const bias = h1Bias(h1.length >= 20 ? h1 : m5);
  const bar = m5[last];
  const zones = snrZones(m5, m15, atr, last);
  const triggers = [...qmlTriggers(m5, atr, last), ...hsTriggers(m5, atr, last), ...chochTriggers(m5, last), ...bosTriggers(m5, last)];
  const overlays = buildOverlays(m5, last, atr, null, triggers, zones);

  const scored: StructureSignal[] = [];
  let rejectReason: string | null = null;
  let waiting: string | null = null;
  let bestGrade: "A+" | "A" | "B" | null = null;

  for (const side of ["sell", "buy"] as Side[]) {
    if (side === "sell" && bias === "bull") {
      rejectReason = `${pairLabel}: H1 is bullish, so a sell is blocked.`;
      continue;
    }
    if (side === "buy" && bias === "bear") {
      rejectReason = `${pairLabel}: H1 is bearish, so a buy is blocked.`;
      continue;
    }
    const mine = triggers.filter((t) => t.side === side && inZone(bar, t));
    const line = brokenTrendline(m5, swingsOf(m5), side, last, atr);
    if (!mine.length) {
      if (line) waiting = `${pairLabel}: trendline broken. Waiting for a retest rejection.`;
      continue;
    }
    const bearishClose = bar.close < bar.open;
    const bullishClose = bar.close > bar.open;
    if (side === "sell" && !bearishClose) {
      waiting = `${pairLabel}: price is in the sell zone. Waiting for a bearish close.`;
      continue;
    }
    if (side === "buy" && !bullishClose) {
      waiting = `${pairLabel}: price is in the buy zone. Waiting for a bullish close.`;
      continue;
    }

    const kinds = [...new Set(mine.map((t) => t.kind))];
    const structure = kinds.includes("CHoCH") || kinds.includes("BOS");
    const pattern = kinds.includes("QML") || kinds.includes("H&S") || kinds.includes("inverse H&S");
    const zLo = Math.min(...mine.map((t) => t.zoneLo));
    const zHi = Math.max(...mine.map((t) => t.zoneHi));
    const zoneHit = overlaps(zLo, zHi, zones, side === "sell" ? "res" : "sup") || structure;
    const sweep = side === "sell" ? sweptHigh(m5, last) : sweptLow(m5, last);
    const htf = htfZoneRespected(m15, side) || htfZoneRespected(m30, side);
    const graded = independentScore({
      side, bias, lineBroken: Boolean(line), structure, sweep, zone: zoneHit, pattern, htf,
    });
    if (graded.conflicts.length) {
      rejectReason = `${pairLabel}: ${graded.conflicts.join("; ")}.`;
      continue;
    }
    const grade = gradeFromScore(graded.score);
    if (grade === "B") {
      bestGrade = "B";
      rejectReason = `${pairLabel}: grade B skipped. ${graded.bits.join(", ") || "too few confirmations"}. Missing: ${graded.missing.join(", ")}.`;
      continue;
    }
    if (!grade || (grade !== "A+" && grade !== "A")) {
      rejectReason = `${pairLabel}: not enough independent confluence. ${graded.missing.join(", ")}.`;
      continue;
    }
    bestGrade = grade;

    const gaps = fairValueGaps(m5, side, last);
    const mix = mine.filter((t) => (t.kind === "CHoCH" || t.kind === "BOS") && overlapsGap(t.zoneLo, t.zoneHi, gaps));
    const entryPool = mix.length ? mix : mine;
    const primary = entryPool[0];
    if (mix.length) graded.bits.push("order block overlaps fair value gap");

    const entry = bar.close;
    const above = entryPool.filter((t) => side === "sell" ? t.zoneHi > entry : t.zoneLo < entry);
    const pool = above.length ? above : entryPool;
    const nearest = side === "sell"
      ? pool.reduce((best, t) => (t.zoneHi < best.zoneHi ? t : best))
      : pool.reduce((best, t) => (t.zoneLo > best.zoneLo ? t : best));
    const stop = side === "sell" ? nearest.zoneHi + 0.15 * atr : nearest.zoneLo - 0.15 * atr;
    const risk = Math.abs(entry - stop);
    const minRisk = Math.max(2.5 * spread, 0.6 * atr);
    if (!(risk > 0) || risk < minRisk || risk > 4.5 * atr) {
      rejectReason = `${pairLabel}: stop distance is outside the allowed range.`;
      continue;
    }
    if (side === "sell" && !(stop > entry)) continue;
    if (side === "buy" && !(stop < entry)) continue;
    if (!line) {
      rejectReason = `${pairLabel}: no confirmed trendline break with two meaningful touches.`;
      continue;
    }
    const targets = planTrendTargets({ side, entry, risk, line, swings: swingsOf(m5), atr, spread });
    if (!targets) {
      rejectReason = `${pairLabel}: TP1/TP2 could not be placed from the trendline or a nearby liquidity swing.`;
      continue;
    }

    const levelWord = side === "sell" ? "resistance" : "support";
    const reason = `${side.toUpperCase()} ${pairLabel} · ${grade}: ${primary.kind} retest at ${fmt(primary.level)} ${levelWord}. ${graded.bits.join(", ")}. Score ${graded.score}. SL ${fmt(stop)} beyond the nearest retested zone. ${targets.note}`;
    scored.push({
      side, idx: last, entry, stop, target: targets.tp2, tp1: targets.tp1, tp2: targets.tp2,
      score: graded.score, grade, trigger: primary.kind, reason, zoneLo: nearest.zoneLo, zoneHi: nearest.zoneHi, atr,
      strategy: "coyn_structure", confirmations: graded.bits, missing: graded.missing, conflicts: graded.conflicts,
      entryType: "market", stopReason: `SL beyond the nearest retested zone plus 0.15 ATR.`,
      targetReason: targets.note, overlays: buildOverlays(m5, last, atr, side, triggers, zones),
    });
  }
  if (!scored.length) return { signal: null, rejectReason, waiting, overlays, grade: bestGrade };
  scored.sort((a, b) => b.score - a.score);
  return { signal: scored[0], rejectReason: null, waiting: null, overlays: scored[0].overlays, grade: scored[0].grade };
}

export function detectCoynStructure(m5: Bar[], m15: Bar[], h1: Bar[], spread: number, pairLabel: string, m30: Bar[] = []): StructureSignal | null {
  return scanCoynStructure(m5, m15, h1, spread, pairLabel, m30).signal;
}

/** Structure is ready, but the last M5 bar has not printed the rejection close yet. */
export function pendingRetestSetup(m5: Bar[], m15: Bar[], h1: Bar[], spread: number, pairLabel: string, m30: Bar[] = []): StructureSignal | null {
  if (m5.length < 82) return null;
  const last = m5[m5.length - 1];
  const probeClose = last.close >= last.open ? last.open - Math.max(spread, 0.01) : last.open + Math.max(spread, 0.01);
  const probe: Bar = { ...last, close: probeClose, high: Math.max(last.high, last.open, probeClose), low: Math.min(last.low, last.open, probeClose) };
  const copy = m5.slice();
  copy[copy.length - 1] = probe;
  const found = detectCoynStructure(copy, m15, h1, spread, pairLabel, m30);
  if (!found) return null;
  return { ...found, entry: last.close, reason: `${found.reason} Waiting for the rejection close.` };
}

/** Closed M1 rejection inside the same zone after the M5 structure is already valid. */
export function m1RetestConfirm(bar: Bar, side: Side, zoneLo: number, zoneHi: number): boolean {
  const touched = bar.high >= zoneLo && bar.low <= zoneHi;
  if (!touched) return false;
  return side === "sell" ? bar.close < bar.open : bar.close > bar.open;
}

/** One re-entry: price is back in the same zone and the closed bar rejects it. */
export function reentryRejection(bar: Bar, side: Side, zoneLo: number, zoneHi: number): boolean {
  return m1RetestConfirm(bar, side, zoneLo, zoneHi);
}

export function structureOverlaysForChart(m5: Bar[], m15: Bar[], h1: Bar[], spread: number): StructureOverlays {
  return scanCoynStructure(m5, m15, h1, spread, "chart").overlays;
}
