export interface DeskBotLog {
  at: string;
  symbol?: string;
  text: string;
  kind: "info" | "trade" | "skip" | "error";
}

export interface DeskZoneBrief {
  low: number;
  high: number;
  touches: number;
  timeframe: string;
  confluence?: string[];
}

export interface DeskPairDiagnostic {
  bias: "buy" | "sell" | "range";
  note: string;
  atrM5: number | null;
  zoneCount: number;
  support: DeskZoneBrief | null;
  resistance: DeskZoneBrief | null;
  topZones: DeskZoneBrief[];
  updatedAt: string;
}

export interface DeskBot {
  running: boolean;
  symbols: string[];
  useAi: boolean;
  startedAt: string | null;
  lastTickAt: string | null;
  status: Record<string, string>;
  log: DeskBotLog[];
  target: number;
  targetHit: boolean;
  floatingProfit: number;
  dayLock?: {
    date: string;
    lossLocked: boolean;
    targetLocked: boolean;
    reason: string | null;
  } | null;
  diagnostics?: Record<string, DeskPairDiagnostic>;
  rules?: {
    strategy: string;
    execution: string;
    lotCap: number;
    riskPerTradePct: number;
    maxPositions: number;
    maxPerSymbol: number;
    dailyLossPct: number;
    maxDailyTrades: number;
    maxHoldMinutes: number;
    newsGuard: string;
  };
}

export interface DeskMarket {
  base: string;
  symbol: string | null;
  quote: {
    bid: string; ask: string; spread: number | null; digits: number | null;
    stale: boolean; marketOpen: boolean; ageMs: number | null;
  } | null;
}

export interface DeskPosition {
  id: string;
  symbol: string;
  base: string;
  side: "buy" | "sell";
  volume: number;
  openPrice: number;
  currentPrice: number | null;
  profit: number;
  netProfit: number;
  stopLoss: number | null;
  takeProfit: number | null;
  openedAt: string;
}

export interface DeskSnapshot {
  computedAt: string;
  preview?: boolean;
  broker: {
    configured: boolean;
    connected: boolean | null;
    verified: boolean;
    isDemo: boolean | null;
    login: string | null;
    server: string | null;
    brokerName: string | null;
    problems: string[];
  };
  figures: {
    currency: string; balance: number; equity: number;
    margin: number; freeMargin: number; leverage: number;
  } | null;
  stats: {
    floatingProfit: number;
    realizedToday: number | null;
    todayNetProfit: number | null;
    closedToday: number | null;
    winRate: number | null;
    openCount: number;
    dealsAvailable: boolean;
  };
  market: DeskMarket[];
  positions: DeskPosition[];
  bot: DeskBot;
}

export interface DeskBacktestResult {
  symbol: string; base: string;
  candlesUsed: { m1: number; m5: number; h1: number; d1: number };
  lotSize: number; tradesCount: number; wins: number; winRatePct: number | null;
  netPoints: number; estimatedNetCurrency: number | null; currency: string | null;
  from: string | null; to: string | null;
  trades: { side: "buy" | "sell"; kind: string; entryPrice: number; exitPrice: number; netPoints: number; netCurrency: number | null; exitReason: string; time: string }[];
  note: string;
}
