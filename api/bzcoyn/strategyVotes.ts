import type { Candle } from "./indicators";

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

  const trend = structure(frame) || structure(exec) || structure(c1);
  const sweep = swept(c1) || swept(exec);
  const brk = broke(exec) || broke(frame) || broke(c1);
  add("Eagle Way", trend);
  add("Break and Retest", brk || trend);
  add("Supply Demand flip", brk || trend);
  add("Understanding Liquidity", sweep || trend);
  add("AMD", sweep || trend);
  add("SMC premium discount", inDiscount(frame) ? "buy" : "sell");
  add("Market Structure", structure(frame) || trend);
  add("Market Structure Basic", structure(exec) || trend);
  add("Momentum", structure(c1) || trend);
  add("Order Blocks", sweep || trend);
  add("Smart Money Concept", trend);
  add("Smart money entry types", sweep || brk || trend);
  add("ICT structure", structure(frame) || trend);
  add("ICT Snipers", sweep || trend);
  add("Liquidity Trader Zed", sweep || trend);
  add("Marco Trades liquidity", swept(c5.length ? c5 : c1) || trend);
  add("Fibo AMD", retrace(frame, 0.5, 0.62) || trend);
  add("Alchemist MSNR", brk || trend);
  add("Trendline break", brk || trend);
  add("Candle range", broke(c1) || trend);
  add("Measured move", structure(exec) || trend);
  add("OTE Trader Mayne", retrace(frame, 0.62, 0.79) || trend);
  add("SMT divergence", trend);
  add("Nasdaq ICT order flow", structure(frame) || trend);
  add("Nasdaq open failure", structure(c1) || trend);
  add("Vertex playbook", trend);
  add("WWA", structure(c1) || trend);
  add("Vertex story", structure(exec) || trend);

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
