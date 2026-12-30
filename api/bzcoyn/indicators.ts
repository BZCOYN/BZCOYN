export interface Candle {
  timeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  spread: number;
}

export interface SetupCandidate {
  direction: "buy" | "sell";
  atr: number;
  ema20: number;
  candleTimeMs: number;
  reason: string;
  /** Structural stop just beyond the rejection wick. */
  stop?: number;
  /** Next psychological level used as the target. */
  target?: number;
}

export interface BacktestParams {
  lotSize: number;
  contractSize: number;
  slAtrMult: number;
  tpStopMult: number;
  timeExitMinutes: number;
  commissionPerLot: number;
  defaultSpreadPoints: number;
}

export interface BacktestCalcTrade {
  side: "buy" | "sell";
  entryTimeMs: number;
  exitTimeMs: number;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  exitReason: "stop" | "target" | "time";
  netPoints: number;
  netCurrency: number | null;
}

export function ema(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function atrSeries(candles: Candle[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose)));
  }
  let a = 0;
  for (let i = 0; i < period; i++) a += trs[i];
  a /= period;
  out[period] = a;
  for (let i = period + 1; i < candles.length; i++) {
    a = (a * (period - 1) + trs[i - 1]) / period;
    out[i] = a;
  }
  return out;
}

export function toCandle(raw: { time: string; open: string; high: string; low: string; close: string; spread?: number }, pointSize?: number): Candle {
  const digits = pointSize ? Math.max(0, Math.round(-Math.log10(pointSize))) : 5;
  const ps = pointSize || Math.pow(10, -digits);
  return {
    timeMs: new Date(raw.time).getTime(),
    open: Number(raw.open),
    high: Number(raw.high),
    low: Number(raw.low),
    close: Number(raw.close),
    spread: (raw.spread || 0) * ps,
  };
}

export function pointSizeFromDigits(digits: number | null | undefined): number {
  return Math.pow(10, -(digits ?? 5));
}

interface Swing { index: number; price: number; kind: "high" | "low" }

function swings(candles: Candle[], wing = 2): Swing[] {
  const out: Swing[] = [];
  for (let i = wing; i < candles.length - wing; i++) {
    const c = candles[i];
    let high = true;
    let low = true;
    for (let k = 1; k <= wing; k++) {
      if (c.high <= candles[i - k].high || c.high <= candles[i + k].high) high = false;
      if (c.low >= candles[i - k].low || c.low >= candles[i + k].low) low = false;
    }
    if (high) out.push({ index: i, price: c.high, kind: "high" });
    else if (low) out.push({ index: i, price: c.low, kind: "low" });
  }
  return out;
}

function structureBias(candles: Candle[]): "buy" | "sell" | null {
  const s = swings(candles, 2);
  const highs = s.filter((x) => x.kind === "high").slice(-2);
  const lows = s.filter((x) => x.kind === "low").slice(-2);
  if (highs.length < 2 || lows.length < 2) return null;
  if (highs[1].price > highs[0].price && lows[1].price > lows[0].price) return "buy";
  if (highs[1].price < highs[0].price && lows[1].price < lows[0].price) return "sell";
  return null;
}

function bullishEngulf(prev: Candle, bar: Candle): boolean {
  return prev.close < prev.open && bar.close > bar.open && bar.close >= prev.open && bar.open <= prev.close;
}
function bearishEngulf(prev: Candle, bar: Candle): boolean {
  return prev.close > prev.open && bar.close < bar.open && bar.close <= prev.open && bar.open >= prev.close;
}

/**
 * Closed-bar scalp. Higher timeframe must agree, then M1 needs a break-and-retest
 * or a sweep that is rejected. No entry on a bare tick.
 */
export function detectSetup(m1Closed: Candle[], m5Closed: Candle[]): SetupCandidate | null {
  if (m1Closed.length < 40 || m5Closed.length < 40) return null;
  const i1 = m1Closed.length - 1;
  const bar = m1Closed[i1];
  const prev = m1Closed[i1 - 1];
  const atrNow = atrSeries(m1Closed, 14)[i1];
  const ema20 = ema(m1Closed.map((c) => c.close), 20)[i1];
  if (atrNow == null || atrNow <= 0 || ema20 == null) return null;
  const bias = structureBias(m5Closed);
  if (!bias) return null;
  const recent = m1Closed.slice(-24, -1);
  const swingHigh = Math.max(...recent.map((c) => c.high));
  const swingLow = Math.min(...recent.map((c) => c.low));
  const tol = 0.2 * atrNow;

  if (bias === "buy") {
    const broke = recent.some((c) => c.close > swingHigh - tol);
    const retest = bar.low <= swingHigh + tol && bar.close > swingHigh && bar.close > bar.open;
    const sweep = bar.low < swingLow && bar.close > swingLow && bar.close > bar.open;
    const engulf = bullishEngulf(prev, bar);
    if ((broke && retest) || sweep || engulf) {
      const wick = Math.min(bar.low, prev.low);
      return {
        direction: "buy",
        atr: atrNow,
        ema20,
        candleTimeMs: bar.timeMs,
        stop: wick - 0.15 * atrNow,
        reason: `M5 higher highs and higher lows. M1 ${sweep ? "liquidity sweep" : broke && retest ? "break and retest" : "bullish engulfing"} at ${bar.close.toFixed(5)}.`,
      };
    }
  }

  if (bias === "sell") {
    const broke = recent.some((c) => c.close < swingLow + tol);
    const retest = bar.high >= swingLow - tol && bar.close < swingLow && bar.close < bar.open;
    const sweep = bar.high > swingHigh && bar.close < swingHigh && bar.close < bar.open;
    const engulf = bearishEngulf(prev, bar);
    if ((broke && retest) || sweep || engulf) {
      const wick = Math.max(bar.high, prev.high);
      return {
        direction: "sell",
        atr: atrNow,
        ema20,
        candleTimeMs: bar.timeMs,
        stop: wick + 0.15 * atrNow,
        reason: `M5 lower highs and lower lows. M1 ${sweep ? "liquidity sweep" : broke && retest ? "break and retest" : "bearish engulfing"} at ${bar.close.toFixed(5)}.`,
      };
    }
  }
  return null;
}

export function groupM5(m1: Candle[]): Candle[] {
  const buckets = new Map<number, Candle[]>();
  for (const c of m1) {
    const b = Math.floor(c.timeMs / 300_000) * 300_000;
    const arr = buckets.get(b) || [];
    arr.push(c);
    buckets.set(b, arr);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, arr]) => arr.length >= 5)
    .map(([timeMs, arr]) => ({
      timeMs,
      open: arr[0].open,
      high: Math.max(...arr.map((c) => c.high)),
      low: Math.min(...arr.map((c) => c.low)),
      close: arr[arr.length - 1].close,
      spread: arr[arr.length - 1].spread,
    }));
}

/**
 * Deterministic historical simulation on real broker candles.
 * Signal on closed bars only. Entry at the next bar open. Stop first if both hit.
 */
export function runStrategyBacktest(
  m1: Candle[],
  pointSize: number,
  digits: number,
  params: BacktestParams,
  quoteToAccountRate: number | null,
  currency: string | null,
  m5History?: Candle[],
): {
  trades: BacktestCalcTrade[];
  estimatedNetCurrency: number | null;
} {
  const sorted = [...m1].sort((a, b) => a.timeMs - b.timeMs);
  const m5All = m5History ? [...m5History].sort((a, b) => a.timeMs - b.timeMs) : groupM5(sorted);
  const trades: BacktestCalcTrade[] = [];
  let open: {
    side: "buy" | "sell";
    entryTimeMs: number;
    entryRaw: number;
    entryEffective: number;
    sl: number;
    tp: number;
    spreadPrice: number;
  } | null = null;

  for (let i = 1; i < sorted.length; i++) {
    const bar = sorted[i];
    const pointSpread = bar.spread > 0 ? bar.spread : params.defaultSpreadPoints * pointSize;

    if (open) {
      const minutes = (bar.timeMs - open.entryTimeMs) / 60_000;
      let exitRaw: number | null = null;
      let exitReason: "stop" | "target" | "time" | null = null;
      if (open.side === "buy") {
        if (bar.low <= open.sl) { exitRaw = open.sl; exitReason = "stop"; }
        else if (bar.high >= open.tp) { exitRaw = open.tp; exitReason = "target"; }
        else if (minutes >= params.timeExitMinutes) { exitRaw = bar.open; exitReason = "time"; }
        if (exitRaw !== null) {
          const exitEff = exitRaw;
          const netPrice = exitEff - open.entryEffective;
          const commissionPoints = (params.commissionPerLot * params.lotSize) / (params.contractSize * pointSize);
          const netPoints = netPrice / pointSize - commissionPoints;
          trades.push({
            side: "buy", entryTimeMs: open.entryTimeMs, exitTimeMs: bar.timeMs,
            entryPrice: Number(open.entryEffective.toFixed(digits)), exitPrice: Number(exitEff.toFixed(digits)),
            stopLoss: Number(open.sl.toFixed(digits)), takeProfit: Number(open.tp.toFixed(digits)),
            exitReason: exitReason!, netPoints,
            netCurrency: quoteToAccountRate != null
              ? netPrice * params.contractSize * params.lotSize * quoteToAccountRate - params.commissionPerLot * params.lotSize
              : null,
          });
          open = null;
        }
      } else {
        if (bar.high >= open.sl) { exitRaw = open.sl; exitReason = "stop"; }
        else if (bar.low <= open.tp) { exitRaw = open.tp; exitReason = "target"; }
        else if (minutes >= params.timeExitMinutes) { exitRaw = bar.open; exitReason = "time"; }
        if (exitRaw !== null) {
          const exitEff = exitRaw + pointSpread;
          const netPrice = open.entryEffective - exitEff;
          const commissionPoints = (params.commissionPerLot * params.lotSize) / (params.contractSize * pointSize);
          const netPoints = netPrice / pointSize - commissionPoints;
          trades.push({
            side: "sell", entryTimeMs: open.entryTimeMs, exitTimeMs: bar.timeMs,
            entryPrice: Number(open.entryEffective.toFixed(digits)), exitPrice: Number(exitEff.toFixed(digits)),
            stopLoss: Number(open.sl.toFixed(digits)), takeProfit: Number(open.tp.toFixed(digits)),
            exitReason: exitReason!, netPoints,
            netCurrency: quoteToAccountRate != null
              ? netPrice * params.contractSize * params.lotSize * quoteToAccountRate - params.commissionPerLot * params.lotSize
              : null,
          });
          open = null;
        }
      }
      if (open) continue;
    }

    const hist1 = sorted.slice(0, i);
    const closedM5 = m5All.filter((b) => b.timeMs + 300_000 <= bar.timeMs);
    const sig = detectSetup(hist1, closedM5);
    if (!sig) continue;

    const entryRaw = bar.open;
    const slDist = Math.max(params.slAtrMult * sig.atr, pointSize * 10);
    const tpDist = slDist * params.tpStopMult;
    if (sig.direction === "buy") {
      const entryEff = entryRaw + pointSpread;
      open = { side: "buy", entryTimeMs: bar.timeMs, entryRaw, entryEffective: entryEff, sl: sig.stop ?? entryRaw - slDist, tp: entryRaw + tpDist, spreadPrice: pointSpread };
    } else {
      open = { side: "sell", entryTimeMs: bar.timeMs, entryRaw, entryEffective: entryRaw, sl: sig.stop ?? entryRaw + slDist, tp: entryRaw - tpDist, spreadPrice: pointSpread };
    }
  }

  const sum = trades.reduce((a, t) => a + (t.netCurrency || 0), 0);
  const allHaveCurrency = trades.length > 0 && trades.every((t) => t.netCurrency !== null);
  void currency;
  return {
    trades,
    estimatedNetCurrency: allHaveCurrency ? Number(sum.toFixed(2)) : null,
  };
}
