/**
 * Chart-only structure labels for the selected timeframe.
 * Uses the same swing and pattern rules as CP Structure. Does not place orders.
 */
import { h1Bias, swingsOf } from "./coynStructure";
import { findTrendline } from "./coynTrendline";
import { wilderAtr, type Bar } from "./syntxStrategies";

export interface ChartMark {
  kind: string;
  i: number;
  price: number;
  label: string;
}

export interface ChartLine {
  kind: "qml" | "bos" | "choch" | "neckline";
  price: number;
  from: number;
  label: string;
}

export interface ChartAnalysis {
  swings: Array<{ i: number; price: number; kind: "high" | "low" }>;
  trendline: ReturnType<typeof findTrendline>;
  zones: Array<{ lo: number; hi: number; label: string }>;
  marks: ChartMark[];
  lines: ChartLine[];
  summary: string;
}

function atrOf(bars: Bar[]): number {
  const atrs = wilderAtr(bars.map((b) => b.high), bars.map((b) => b.low), bars.map((b) => b.close), 14);
  const last = atrs[atrs.length - 1];
  return last > 0 ? last : 1;
}

function structureMarks(bars: Bar[]): { marks: ChartMark[]; summary: string } {
  const sw = swingsOf(bars);
  const marks: ChartMark[] = [];
  const highs = sw.filter((s) => s.kind === "high");
  const lows = sw.filter((s) => s.kind === "low");
  for (let n = 0; n < highs.length; n++) {
    const cur = highs[n];
    const prev = highs[n - 1];
    const label = !prev ? "SH" : cur.price > prev.price ? "HH" : cur.price < prev.price ? "LH" : "EQH";
    marks.push({ kind: "swing-high", i: cur.i, price: cur.price, label });
  }
  for (let n = 0; n < lows.length; n++) {
    const cur = lows[n];
    const prev = lows[n - 1];
    const label = !prev ? "SL" : cur.price > prev.price ? "HL" : cur.price < prev.price ? "LL" : "EQL";
    marks.push({ kind: "swing-low", i: cur.i, price: cur.price, label });
  }
  const lastHighs = highs.slice(-2);
  const lastLows = lows.slice(-2);
  const hh = lastHighs.length === 2 && lastHighs[1].price > lastHighs[0].price;
  const lh = lastHighs.length === 2 && lastHighs[1].price < lastHighs[0].price;
  const hl = lastLows.length === 2 && lastLows[1].price > lastLows[0].price;
  const ll = lastLows.length === 2 && lastLows[1].price < lastLows[0].price;
  let summary = "Structure forming";
  if (hh && hl) summary = "HH HL · bullish structure";
  else if (lh && ll) summary = "LH LL · bearish structure";
  else if (hh || hl || lh || ll) summary = [hh ? "HH" : lh ? "LH" : null, hl ? "HL" : ll ? "LL" : null].filter(Boolean).join(" ");
  const bias = h1Bias(bars);
  if (bias === "bull") summary += " · bias bullish";
  if (bias === "bear") summary += " · bias bearish";
  return { marks, summary };
}

function qmlMarks(bars: Bar[]): { marks: ChartMark[]; lines: ChartLine[] } {
  const sw = swingsOf(bars);
  const marks: ChartMark[] = [];
  const lines: ChartLine[] = [];
  for (let n = 0; n + 3 < sw.length; n++) {
    const a = sw[n], b = sw[n + 1], c = sw[n + 2], d = sw[n + 3];
    if (a.kind === "high" && b.kind === "low" && c.kind === "high" && d.kind === "low" && c.price > a.price && bars[d.i]?.close < b.price) {
      marks.push({ kind: "QML", i: a.i, price: a.price, label: "QML" });
      lines.push({ kind: "qml", price: a.price, from: a.i, label: "QML" });
    }
    if (a.kind === "low" && b.kind === "high" && c.kind === "low" && d.kind === "high" && c.price < a.price && bars[d.i]?.close > b.price) {
      marks.push({ kind: "QML", i: a.i, price: a.price, label: "QML" });
      lines.push({ kind: "qml", price: a.price, from: a.i, label: "QML" });
    }
  }
  return { marks: marks.slice(-2), lines: lines.slice(-2) };
}

function liquidityMarks(bars: Bar[]): ChartMark[] {
  const sw = swingsOf(bars);
  const marks: ChartMark[] = [];
  const last = bars.length - 1;
  const highs = sw.filter((s) => s.kind === "high");
  const lows = sw.filter((s) => s.kind === "low");
  if (highs.length) {
    const h = highs[highs.length - 1];
    marks.push({ kind: "liq", i: h.i, price: h.price, label: "Liq high" });
    for (let i = h.i + 1; i <= last; i++) {
      if (bars[i].high > h.price && bars[i].close < h.price) {
        marks.push({ kind: "sweep", i, price: h.price, label: "Sweep" });
        break;
      }
    }
  }
  if (lows.length) {
    const l = lows[lows.length - 1];
    marks.push({ kind: "liq", i: l.i, price: l.price, label: "Liq low" });
    for (let i = l.i + 1; i <= last; i++) {
      if (bars[i].low < l.price && bars[i].close > l.price) {
        marks.push({ kind: "sweep", i, price: l.price, label: "Sweep" });
        break;
      }
    }
  }
  return marks;
}

function hsMarks(bars: Bar[]): ChartMark[] {
  const sw = swingsOf(bars);
  const highs = sw.filter((s) => s.kind === "high");
  const lows = sw.filter((s) => s.kind === "low");
  const marks: ChartMark[] = [];
  for (let n = 0; n + 2 < highs.length; n++) {
    const ls = highs[n], head = highs[n + 1], rs = highs[n + 2];
    if (!(head.price > ls.price && rs.price < head.price)) continue;
    if (Math.abs(ls.price - rs.price) > 0.45 * (head.price - Math.min(ls.price, rs.price))) continue;
    marks.push({ kind: "hs", i: ls.i, price: ls.price, label: "Left shoulder" });
    marks.push({ kind: "hs", i: head.i, price: head.price, label: "Head" });
    marks.push({ kind: "hs", i: rs.i, price: rs.price, label: "Right shoulder" });
  }
  for (let n = 0; n + 2 < lows.length; n++) {
    const ls = lows[n], head = lows[n + 1], rs = lows[n + 2];
    if (!(head.price < ls.price && rs.price > head.price)) continue;
    if (Math.abs(ls.price - rs.price) > 0.45 * (Math.max(ls.price, rs.price) - head.price)) continue;
    marks.push({ kind: "ihs", i: ls.i, price: ls.price, label: "Left shoulder" });
    marks.push({ kind: "ihs", i: head.i, price: head.price, label: "Head" });
    marks.push({ kind: "ihs", i: rs.i, price: rs.price, label: "Right shoulder" });
  }
  return marks.slice(-9);
}

function chochBosMarks(bars: Bar[]): ChartMark[] {
  const sw = swingsOf(bars);
  const highs = sw.filter((s) => s.kind === "high");
  const lows = sw.filter((s) => s.kind === "low");
  const marks: ChartMark[] = [];
  const last = bars.length - 1;
  for (let h = 1; h < lows.length; h++) {
    const prev = lows[h - 1];
    const cur = lows[h];
    for (let i = cur.i + 1; i <= last; i++) {
      if (bars[i].close < cur.price) {
        marks.push({
          kind: cur.price > prev.price ? "CHoCH" : "BOS",
          i,
          price: cur.price,
          label: cur.price > prev.price ? "CHoCH" : "BOS",
        });
        break;
      }
    }
  }
  for (let h = 1; h < highs.length; h++) {
    const prev = highs[h - 1];
    const cur = highs[h];
    for (let i = cur.i + 1; i <= last; i++) {
      if (bars[i].close > cur.price) {
        marks.push({
          kind: cur.price < prev.price ? "CHoCH" : "BOS",
          i,
          price: cur.price,
          label: cur.price < prev.price ? "CHoCH" : "BOS",
        });
        break;
      }
    }
  }
  return marks.slice(-8);
}

export function analyzeChartBars(bars: Bar[]): ChartAnalysis {
  if (bars.length < 30) {
    return { swings: [], trendline: null, zones: [], marks: [], lines: [], summary: "Need more candles for structure." };
  }
  const last = bars.length - 1;
  const atr = atrOf(bars);
  const sw = swingsOf(bars);
  const structure = structureMarks(bars);
  const sellLine = findTrendline(bars, sw, "sell", last, atr);
  const buyLine = findTrendline(bars, sw, "buy", last, atr);
  const line = (sellLine?.brokenAt != null ? sellLine : null) || (buyLine?.brokenAt != null ? buyLine : null) || sellLine || buyLine;
  const qml = qmlMarks(bars);
  const breaks = chochBosMarks(bars).slice(-4);
  const marks = [
    ...structure.marks.slice(-8),
    ...hsMarks(bars).slice(-6),
    ...breaks,
    ...qml.marks,
    ...liquidityMarks(bars),
  ];
  const lines: ChartLine[] = [
    ...qml.lines,
    ...breaks.map((mark) => ({
      kind: mark.label === "CHoCH" ? "choch" as const : "bos" as const,
      price: mark.price,
      from: mark.i,
      label: mark.label,
    })),
  ];
  if (line) {
    for (const t of line.touches.filter((x) => x.meaningful).slice(-4)) {
      marks.push({ kind: "touch", i: t.i, price: t.price, label: "Touch" });
    }
    if (line.brokenAt != null) {
      marks.push({ kind: "breakout", i: line.brokenAt, price: bars[line.brokenAt].close, label: "Break" });
    }
  }
  const zones = sw.slice(-4).map((s) => {
    const half = 0.15 * atr;
    return { lo: s.body - half, hi: s.body + half, label: s.kind === "high" ? "Supply" : "Demand" };
  });
  let summary = structure.summary;
  if (line?.brokenAt != null) summary += line.kind === "rising" ? " · rising trendline broken" : " · falling trendline broken";
  else if (line) summary += line.kind === "rising" ? " · rising trendline" : " · falling trendline";
  return {
    swings: sw.slice(-16).map((s) => ({ i: s.i, price: s.price, kind: s.kind })),
    trendline: line,
    zones,
    marks,
    lines,
    summary,
  };
}

