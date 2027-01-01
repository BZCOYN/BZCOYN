import type { Metrics, Trade } from "./types";

export function computeMetrics(trades: Trade[], startEquity = 10_000): Metrics {
  const wins = trades.filter((t) => t.net > 0);
  const losses = trades.filter((t) => t.net <= 0);
  const gross = trades.reduce((s, t) => s + t.gross, 0);
  const fees = trades.reduce((s, t) => s + t.fees, 0);
  const net = trades.reduce((s, t) => s + t.net, 0);
  const avgWin = wins.length ? wins.reduce((s, t) => s + t.net, 0) / wins.length : 0;
  const avgLoss = losses.length ? losses.reduce((s, t) => s + t.net, 0) / losses.length : 0;
  const grossWin = wins.reduce((s, t) => s + t.net, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.net, 0));
  let equity = startEquity, peak = startEquity, maxDd = 0;
  const rets: number[] = [];
  for (const t of trades) {
    const before = equity;
    equity += t.net;
    rets.push(before > 0 ? t.net / before : 0);
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  const mean = rets.length ? rets.reduce((s, r) => s + r, 0) / rets.length : 0;
  const variance = rets.length ? rets.reduce((s, r) => s + (r - mean) ** 2, 0) / rets.length : 0;
  const downside = rets.filter((r) => r < 0);
  const downVar = downside.length ? downside.reduce((s, r) => s + r ** 2, 0) / downside.length : 0;
  const sharpe = variance > 0 ? (mean / Math.sqrt(variance)) * Math.sqrt(252) : 0;
  const sortino = downVar > 0 ? (mean / Math.sqrt(downVar)) * Math.sqrt(252) : 0;
  const maxDdPct = peak > 0 ? (maxDd / peak) * 100 : 0;
  const years = Math.max(1 / 252, trades.length / 252);
  const calmar = maxDd > 0 ? (net / startEquity) / (maxDd / startEquity) / years : 0;
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? wins.length / trades.length : 0,
    gross, fees, net, maxDrawdown: maxDd, maxDrawdownPct: maxDdPct,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    expectancy: trades.length ? net / trades.length : 0,
    sharpe, sortino, calmar,
    turnover: trades.length,
    avgWin, avgLoss,
  };
}
