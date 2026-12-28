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
  /** Optional structural stop price (sniper entries put the SL just beyond the rejection wick). */
  stop?: number;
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

/**
 * Placeholder test rule (not proven profitable):
 * - 5m trend: EMA50 above EMA200 (buy) or below EMA200 (sell)
 * - 1m pullback: closed 1m bar touches or closes near EMA20 and rejects in trend direction
 */
export function detectSetup(m1Closed: Candle[], m5Closed: Candle[]): SetupCandidate | null {
  if (m1Closed.length < 35 || m5Closed.length < 205) return null;
  const closes1 = m1Closed.map((c) => c.close);
  const closes5 = m5Closed.map((c) => c.close);
  const e20 = ema(closes1, 20);
  const e50 = ema(closes5, 50);
  const e200 = ema(closes5, 200);
  const i1 = m1Closed.length - 1;
  const i5 = m5Closed.length - 1;
  const ema20 = e20[i1];
  const a50 = e50[i5];
  const a200 = e200[i5];
  const atrNow = atrSeries(m1Closed, 14)[i1];
  if (ema20 == null || a50 == null || a200 == null || atrNow == null || atrNow <= 0) return null;
  const bar = m1Closed[i1];
  const tol = 0.25 * atrNow;
  const nearEma = bar.low <= ema20 + tol && bar.high >= ema20 - tol;
  if (a50 > a200 && nearEma && bar.close >= ema20 && bar.close > bar.open) {
    return {
      direction: "buy",
      atr: atrNow,
      ema20,
      candleTimeMs: bar.timeMs,
      reason: `M5 EMA50 (${a50.toFixed(5)}) > EMA200 (${a200.toFixed(5)}); M1 pullback held EMA20 (${ema20.toFixed(5)})`,
    };
  }
  if (a50 < a200 && nearEma && bar.close <= ema20 && bar.close < bar.open) {
    return {
      direction: "sell",
      atr: atrNow,
      ema20,
      candleTimeMs: bar.timeMs,
      reason: `M5 EMA50 (${a50.toFixed(5)}) < EMA200 (${a200.toFixed(5)}); M1 pullback rejected EMA20 (${ema20.toFixed(5)})`,
    };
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
 * - Signal computed on closed bars only; entry at next bar open (no lookahead).
 * - Spread is deducted from entry/exit; stop-first if SL and TP touch in the same bar (conservative).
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
          const exitEff = exitRaw; // selling closes at bid (raw)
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
          const exitEff = exitRaw + pointSpread; // buying back at ask (raw + spread)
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

    // Closed 1m bars strictly before this bar
    const hist1 = sorted.slice(0, i);
    const closedM5 = m5All.filter((b) => b.timeMs + 300_000 <= bar.timeMs);
    const sig = detectSetup(hist1, closedM5);
    if (!sig) continue;

    const entryRaw = bar.open;
    const slDist = Math.max(params.slAtrMult * sig.atr, pointSize * 10);
    const tpDist = slDist * params.tpStopMult;
    if (sig.direction === "buy") {
      const entryEff = entryRaw + pointSpread;
      open = { side: "buy", entryTimeMs: bar.timeMs, entryRaw, entryEffective: entryEff, sl: entryRaw - slDist, tp: entryRaw + tpDist, spreadPrice: pointSpread };
    } else {
      open = { side: "sell", entryTimeMs: bar.timeMs, entryRaw, entryEffective: entryRaw, sl: entryRaw + slDist, tp: entryRaw - tpDist, spreadPrice: pointSpread };
    }
  }

  const sum = trades.reduce((a, t) => a + (t.netCurrency || 0), 0);
  const allHaveCurrency = trades.length > 0 && trades.every((t) => t.netCurrency !== null);
  return {
    trades,
    estimatedNetCurrency: allHaveCurrency ? Number(sum.toFixed(2)) : null,
  };
}
