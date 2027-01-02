/**
 * Eagle Way horizontal levels.
 * A level is a flat line where price touched and turned, not a rectangle.
 * Higher timeframes are stronger: weekly, daily, then H4.
 * Wick touches and repeated body closes in the same area both count.
 */
import { swingsOf } from "./coynStructure";
import { wilderAtr, type Bar } from "./syntxStrategies";

export interface HorizontalLevel {
  price: number;
  timeframe: "H4" | "D1" | "W1";
  touches: number;
  wickTouches: number;
  bodyCloses: number;
  kind: "support" | "resistance";
  label: string;
}

function atrOf(bars: Bar[]): number {
  if (bars.length < 5) return 0;
  const atrs = wilderAtr(bars.map((b) => b.high), bars.map((b) => b.low), bars.map((b) => b.close), 14);
  return atrs[atrs.length - 1] || 0;
}

function clusterTouches(prices: Array<{ i: number; price: number; kind: "high" | "low" }>, band: number) {
  const groups: Array<typeof prices> = [];
  for (const p of prices) {
    const hit = groups.find((g) => Math.abs(g[0].price - p.price) <= band);
    if (hit) hit.push(p);
    else groups.push([p]);
  }
  return groups;
}

export function findHorizontalLevels(bars: Bar[], timeframe: HorizontalLevel["timeframe"]): HorizontalLevel[] {
  if (bars.length < 20) return [];
  const atr = atrOf(bars);
  if (!(atr > 0)) return [];
  const band = Math.max(atr * 0.25, Math.abs(bars[bars.length - 1].close) * 0.0004);
  const swings = swingsOf(bars).map((s) => ({ i: s.i, price: s.price, kind: s.kind }));
  const groups = clusterTouches(swings, band);
  const out: HorizontalLevel[] = [];
  for (const group of groups) {
    const separated = group.filter((p, idx) => idx === 0 || p.i - group[idx - 1].i >= 3);
    if (separated.length < 2) continue;
    const price = separated.reduce((s, p) => s + p.price, 0) / separated.length;
    let wickTouches = 0;
    let bodyCloses = 0;
    let lastTouch = -99;
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      const wick = bar.low - band <= price && bar.high + band >= price;
      const body = Math.min(bar.open, bar.close) - band <= price && Math.max(bar.open, bar.close) + band >= price;
      const closeNear = Math.abs(bar.close - price) <= band;
      if ((wick || body) && i - lastTouch >= 3) {
        wickTouches += 1;
        lastTouch = i;
      }
      if (closeNear) bodyCloses += 1;
    }
    if (wickTouches < 2 && bodyCloses < 2) continue;
    const last = bars[bars.length - 1].close;
    const kind: HorizontalLevel["kind"] = price >= last ? "resistance" : "support";
    const touches = Math.max(wickTouches, separated.length);
    out.push({
      price,
      timeframe,
      touches,
      wickTouches,
      bodyCloses,
      kind,
      label: `${timeframe} ${touches} touches${bodyCloses >= 2 ? ` · ${bodyCloses} closes` : ""}`,
    });
  }
  return out.sort((a, b) => b.touches + b.bodyCloses - (a.touches + a.bodyCloses)).slice(0, 4);
}

export function mergeHorizontalLevels(groups: HorizontalLevel[][]): HorizontalLevel[] {
  const rank = { W1: 3, D1: 2, H4: 1 };
  return groups.flat().sort((a, b) => rank[b.timeframe] - rank[a.timeframe] || b.touches - a.touches).slice(0, 8);
}
