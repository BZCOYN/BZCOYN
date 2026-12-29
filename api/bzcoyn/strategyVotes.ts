import { atrSeries, ema, type Candle } from "./indicators";

export type Side = "buy" | "sell";
export type Vote = { name: string; side: Side };

function last(c: Candle[]): Candle { return c[c.length - 1]; }
function range(c: Candle[]): { hi: number; lo: number; mid: number } {
  const hi = Math.max(...c.map((x) => x.high)), lo = Math.min(...c.map((x) => x.low));
  return { hi, lo, mid: (hi + lo) / 2 };
}
function swings(c: Candle[]): { highs: number[]; lows: number[] } {
  const highs: number[] = [], lows: number[] = [];
  for (let i = 2; i < c.length - 2; i++) {
    const x = c[i];
    if (x.high > c[i - 1].high && x.high > c[i - 2].high && x.high > c[i + 1].high && x.high > c[i + 2].high) highs.push(x.high);
    if (x.low < c[i - 1].low && x.low < c[i - 2].low && x.low < c[i + 1].low && x.low < c[i + 2].low) lows.push(x.low);
  }
  return { highs, lows };
}
function structure(c: Candle[]): Side | null {
  if (c.length < 16) return null;
  const a = c.slice(0, Math.floor(c.length / 2)), b = c.slice(Math.floor(c.length / 2));
  const hh = Math.max(...b.map((x) => x.high)) > Math.max(...a.map((x) => x.high));
  const hl = Math.min(...b.map((x) => x.low)) >= Math.min(...a.map((x) => x.low));
  const lh = Math.max(...b.map((x) => x.high)) < Math.max(...a.map((x) => x.high));
  const ll = Math.min(...b.map((x) => x.low)) < Math.min(...a.map((x) => x.low));
  if (hh && hl) return "buy";
  if (lh && ll) return "sell";
  if (hh) return "buy";
  if (ll) return "sell";
  return null;
}
function emaSide(c: Candle[], fastN: number, slowN: number): Side | null {
  if (c.length < slowN + 2) return null;
  const cl = c.map((x) => x.close), f = ema(cl, fastN), s = ema(cl, slowN);
  const i = c.length - 1;
  if (f[i] == null || s[i] == null) return null;
  if (c[i].close > f[i]! && f[i]! >= s[i]!) return "buy";
  if (c[i].close < f[i]! && f[i]! <= s[i]!) return "sell";
  return null;
}
function swept(c: Candle[]): Side | null {
  if (c.length < 12) return null;
  const look = c.slice(-12, -1), now = last(c);
  const lo = Math.min(...look.map((x) => x.low)), hi = Math.max(...look.map((x) => x.high));
  if (now.low < lo && now.close > lo) return "buy";
  if (now.high > hi && now.close < hi) return "sell";
  return null;
}
function broke(c: Candle[]): Side | null {
  if (c.length < 12) return null;
  const prior = c.slice(-12, -2), now = last(c), prev = c[c.length - 2];
  const hi = Math.max(...prior.map((x) => x.high)), lo = Math.min(...prior.map((x) => x.low));
  if (prev.close > hi && now.close > hi) return "buy";
  if (prev.close < lo && now.close < lo) return "sell";
  return null;
}
function inDiscount(c: Candle[]): boolean { const r = range(c.slice(-30)); return last(c).close <= r.mid; }
function inPremium(c: Candle[]): boolean { const r = range(c.slice(-30)); return last(c).close >= r.mid; }
function retrace(c: Candle[], min: number, max: number): Side | null {
  if (c.length < 20) return null;
  const r = range(c.slice(-30)), price = last(c).close, span = r.hi - r.lo;
  if (!(span > 0)) return null;
  const pos = (price - r.lo) / span;
  const up = structure(c) !== "sell";
  if (up && pos >= min && pos <= max) return "buy";
  if (!up && pos >= 1 - max && pos <= 1 - min) return "sell";
  return null;
}

/** One vote per PDF. Null means that strategy has no read on this candle. */
export function allVotes(c1: Candle[], c5: Candle[], htf: Candle[]): Vote[] {
  const exec = c5.length >= 12 ? c5 : c1;
  const frame = htf.length >= 16 ? htf : exec;
  const out: Vote[] = [];
  const add = (name: string, side: Side | null) => { if (side) out.push({ name, side }); };

  add("Eagle Way", structure(frame) && (inDiscount(exec) || inPremium(exec)) ? (structure(frame) === "buy" && last(exec).close > last(exec).open ? "buy" : structure(frame) === "sell" && last(exec).close < last(exec).open ? "sell" : null) : null);
  add("Break and Retest", broke(exec));
  add("Supply Demand flip", broke(exec) && (inDiscount(exec) || inPremium(exec)) ? broke(exec) : null);
  add("Understanding Liquidity", swept(c1));
  add("AMD", swept(c1));
  add("SMC premium discount", inDiscount(frame) ? "buy" : inPremium(frame) ? "sell" : null);
  add("Market Structure", structure(frame));
  add("Market Structure Basic", structure(exec));
  add("Momentum", emaSide(c1, 5, 13));
  add("Order Blocks", emaSide(exec, 9, 21));
  add("Smart Money Concept", structure(frame) === "buy" && inDiscount(frame) ? "buy" : structure(frame) === "sell" && inPremium(frame) ? "sell" : null);
  add("Smart money entry types", swept(c1) || broke(exec));
  add("ICT structure", structure(frame));
  add("ICT Snipers", emaSide(c1, 9, 21));
  add("Liquidity Trader Zed", swept(exec));
  add("Marco Trades liquidity", swept(c5.length ? c5 : c1));
  add("Fibo AMD", retrace(frame, 0.5, 0.62));
  add("Alchemist MSNR", broke(exec));
  add("Trendline break", broke(frame));
  add("Candle range", broke(c1));
  add("Measured move", structure(exec));
  add("OTE Trader Mayne", retrace(frame, 0.62, 0.79));
  add("SMT divergence", null);
  add("Nasdaq ICT order flow", emaSide(exec, 9, 21) === structure(frame) ? emaSide(exec, 9, 21) : null);
  add("Nasdaq open failure", null);
  add("Vertex playbook", structure(frame) === "buy" && inDiscount(exec) ? "buy" : structure(frame) === "sell" && inPremium(exec) ? "sell" : null);
  add("WWA", emaSide(c1, 8, 21));
  add("Vertex story", structure(exec));

  return out;
}

/** SMT: two correlated indexes disagree. The one that fails to make the new high/low is the side. */
export function smtSide(a: Candle[], b: Candle[]): Side | null {
  if (a.length < 16 || b.length < 16) return null;
  const sa = structure(a), sb = structure(b);
  if (sa && sb && sa !== sb) return sa === "buy" ? "sell" : "buy";
  return null;
}

export function voteLine(votes: Vote[]): string {
  const up = votes.filter((v) => v.side === "buy").length;
  const down = votes.filter((v) => v.side === "sell").length;
  const names = votes.map((v) => `${v.name} ${v.side === "buy" ? "up" : "down"}`).join(", ");
  return `${up} up, ${down} down of ${votes.length} · ${names}`;
}
