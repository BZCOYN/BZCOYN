import type { Candle } from "./indicators";

export type Side = "buy" | "sell";
export type Vote = { name: string; side: Side | null; weight: number };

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

/** One vote per PDF. Each one reads the closed candles on its own rule. Null means no read. */
export function allVotes(c1: Candle[], c5: Candle[], htf: Candle[]): Vote[] {
  const exec = c5.length >= 12 ? c5 : c1;
  const frame = htf.length >= 16 ? htf : exec;
  const out: Vote[] = [];
  const add = (name: string, side: Side | null, weight = 1) => { out.push({ name, side, weight }); };
  const last1 = c1[c1.length - 1], lastE = exec[exec.length - 1];
  const a = (() => {
    if (c1.length < 15) return 0;
    const trs = c1.slice(-14).map((c, i, arr) => i === 0 ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - arr[i - 1].close), Math.abs(c.low - arr[i - 1].close)));
    return trs.reduce((s, v) => s + v, 0) / trs.length;
  })();

  // Eagle Way: a horizontal zone from two or more swings, then a close that respects or breaks it.
  const zones = (() => {
    const swings: number[] = [];
    const src = exec;
    for (let i = 2; i < src.length - 2; i++) {
      const x = src[i];
      if (x.high > src[i - 1].high && x.high > src[i + 1].high) swings.push(x.high);
      if (x.low < src[i - 1].low && x.low < src[i + 1].low) swings.push(x.low);
    }
    swings.sort((x, y) => x - y);
    const band = Math.max(a * 0.35, 1e-9);
    const found: { low: number; high: number }[] = [];
    const used = new Set<number>();
    for (let i = 0; i < swings.length; i++) {
      if (used.has(i)) continue;
      const cluster = [swings[i]];
      used.add(i);
      for (let j = i + 1; j < swings.length; j++) {
        if (swings[j] - swings[i] <= band) { cluster.push(swings[j]); used.add(j); }
      }
      if (cluster.length >= 2) found.push({ low: Math.min(...cluster), high: Math.max(...cluster) });
    }
    return found;
  })();
  const zone = zones.find((z) => lastE.low <= z.high && lastE.high >= z.low) || null;
  const eagle: Side | null = zone
    ? (lastE.close > zone.high && lastE.close > lastE.open ? "buy" : lastE.close < zone.low && lastE.close < lastE.open ? "sell" : null)
    : null;

  // Break and retest: previous candle closed through a swing, this candle came back and held.
  const prior = exec.slice(-12, -2);
  const hi = prior.length ? Math.max(...prior.map((c) => c.high)) : 0;
  const lo = prior.length ? Math.min(...prior.map((c) => c.low)) : 0;
  const prev = exec[exec.length - 2];
  const retest: Side | null = prev && prev.close > hi && lastE.low <= hi && lastE.close > hi ? "buy"
    : prev && prev.close < lo && lastE.high >= lo && lastE.close < lo ? "sell" : null;

  // Supply/demand flip: the broken level is now holding on the other side.
  const flip: Side | null = retest;

  // Liquidity: this candle ran a prior high or low and closed back inside.
  const look = c1.slice(-14, -1);
  const sweep: Side | null = look.length && last1.low < Math.min(...look.map((c) => c.low)) && last1.close > Math.min(...look.map((c) => c.low)) ? "buy"
    : look.length && last1.high > Math.max(...look.map((c) => c.high)) && last1.close < Math.max(...look.map((c) => c.high)) ? "sell" : null;

  // AMD: a sweep followed by a close in the opposite direction of the wick.
  const amd: Side | null = sweep && ((sweep === "buy" && last1.close > last1.open) || (sweep === "sell" && last1.close < last1.open)) ? sweep : null;

  // Premium / discount: where price sits in the higher-timeframe range.
  const r = range(frame.slice(-30));
  const value: Side | null = lastE.close < r.mid ? "buy" : lastE.close > r.mid ? "sell" : null;

  // Structure on the higher frame and on the execution frame, kept separate.
  const htfSide = structure(frame);
  const execSide = structure(exec);
  const m1Side = structure(c1);

  // Momentum: the last 6 candles covered more ground than the 6 before them, in one direction.
  const impulse = (() => {
    if (c1.length < 14) return null;
    const older = c1.slice(-12, -6), newer = c1.slice(-6);
    const span = (xs: Candle[]) => Math.max(...xs.map((c) => c.high)) - Math.min(...xs.map((c) => c.low));
    if (span(newer) <= span(older)) return null;
    return newer[newer.length - 1].close >= newer[0].open ? "buy" as Side : "sell" as Side;
  })();

  // Order block: the last opposite candle before a strong close.
  const ob: Side | null = c1.length >= 4 && last1.close > c1[c1.length - 4].high && c1[c1.length - 2].close < c1[c1.length - 2].open ? "buy"
    : c1.length >= 4 && last1.close < c1[c1.length - 4].low && c1[c1.length - 2].close > c1[c1.length - 2].open ? "sell" : null;

  // FVG: a three-candle gap that price has not filled.
  const fvg: Side | null = c1.length >= 3 && c1[c1.length - 3].high < last1.low ? "buy"
    : c1.length >= 3 && c1[c1.length - 3].low > last1.high ? "sell" : null;

  // Break of structure: close beyond the last swing.
  const bos: Side | null = broke(exec);

  // OTE and fib: price sitting in the retrace band of the higher-timeframe leg.
  const fib = retrace(frame, 0.5, 0.62);
  const ote = retrace(frame, 0.62, 0.79);

  // Measured move: the last leg is about the same size as the one before it.
  const measured: Side | null = (() => {
    if (exec.length < 12) return null;
    const a1 = exec.slice(-12, -6), a2 = exec.slice(-6);
    const s1 = a1[a1.length - 1].close - a1[0].open, s2 = a2[a2.length - 1].close - a2[0].open;
    if (Math.sign(s1) !== Math.sign(s2) || Math.abs(s1) < 1e-9) return null;
    return Math.abs(s2) >= Math.abs(s1) * 0.8 && Math.abs(s2) <= Math.abs(s1) * 1.2 ? (s2 > 0 ? "buy" : "sell") : null;
  })();

  add("Eagle Way", eagle, 3);
  add("Break and Retest", retest, 2);
  add("Supply Demand flip", flip, 1);
  add("Understanding Liquidity", sweep, 2);
  add("AMD", amd, 2);
  add("SMC premium discount", value, 2);
  add("Market Structure", htfSide, 2);
  add("Market Structure Basic", execSide, 1);
  add("Momentum", impulse, 1);
  add("Order Blocks", ob, 1);
  add("Smart Money Concept", htfSide && value === htfSide ? htfSide : null, 1);
  add("Smart money entry types", ob || fvg || retest, 1);
  add("ICT structure", bos, 2);
  add("ICT Snipers", sweep && m1Side === sweep ? sweep : null, 1);
  add("Liquidity Trader Zed", sweep, 1);
  add("Marco Trades liquidity", swept(exec), 1);
  add("Fibo AMD", fib, 1);
  add("Alchemist MSNR", retest, 1);
  add("Trendline break", bos, 1);
  add("Candle range", broke(c1), 1);
  add("Measured move", measured, 1);
  add("OTE Trader Mayne", ote, 1);
  add("SMT divergence", null, 1);
  add("Nasdaq ICT order flow", htfSide && execSide === htfSide ? htfSide : null, 1);
  add("Nasdaq open failure", null, 1);
  add("Vertex playbook", htfSide && value === htfSide ? htfSide : null, 1);
  add("WWA", impulse, 1);
  add("Vertex story", execSide, 1);

  return out;
}

/** SMT: two correlated indexes disagree. The one that fails to make the new high/low is the side. */
export function smtSide(a: Candle[], b: Candle[]): Side | null {
  if (a.length < 16 || b.length < 16) return null;
  const sa = structure(a), sb = structure(b);
  if (sa && sb && sa !== sb) return sa === "buy" ? "sell" : "buy";
  return null;
}

export function weightOf(votes: Vote[], side: Side): number {
  return votes.filter((v) => v.side === side).reduce((n, v) => n + v.weight, 0);
}

export function voteLine(votes: Vote[], candleAt?: string): string {
  const up = votes.filter((v) => v.side === "buy");
  const down = votes.filter((v) => v.side === "sell");
  const quiet = votes.filter((v) => v.side === null);
  const label = (v: Vote) => `${v.name} ${v.side === "buy" ? "up" : v.side === "sell" ? "down" : "no read"}`;
  const stamp = candleAt ? `candle ${candleAt} · ` : "";
  return `${stamp}${up.length} up (${weightOf(votes, "buy")}), ${down.length} down (${weightOf(votes, "sell")}), ${quiet.length} no read of ${votes.length} · ${votes.map(label).join(", ")}`;
}
