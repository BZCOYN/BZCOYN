/**
 * Strategy-agnostic types for the command center.
 * No EMA, RSI, scalping, or other rules live here.
 */

export interface Bar {
  timeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface DatasetMeta {
  symbol: string;
  source: string;
  costUsd: number;
  from: string;
  to: string;
  interval: "1m";
  timezone: string;
  bars: number;
  gaps: number;
  checksum: string;
}

export interface FeeModel {
  commissionPerSide: number;
  makerFee: number;
  takerFee: number;
  regulatoryFee: number;
  spread: number;
  slippage: number;
}

export interface StrategySignal {
  side: "buy" | "sell" | null;
  stopLoss: number | null;
  takeProfit: number | null;
  reason: string;
}

export interface StrategyModule {
  id: string;
  name: string;
  onBar(bars: Bar[], i: number): StrategySignal;
}

export interface Trade {
  entryTime: number;
  exitTime: number;
  side: "buy" | "sell";
  entry: number;
  exit: number;
  stopLoss: number;
  takeProfit: number;
  gross: number;
  fees: number;
  net: number;
  reason: string;
}

export interface Metrics {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  gross: number;
  fees: number;
  net: number;
  maxDrawdown: number;
  maxDrawdownPct: number;
  profitFactor: number;
  expectancy: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  turnover: number;
  avgWin: number;
  avgLoss: number;
}

export type ExecMode = "paper" | "shadow" | "live";
