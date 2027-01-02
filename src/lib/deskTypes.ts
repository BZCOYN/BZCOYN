export interface DeskBotLog {
  at: string;
  symbol?: string;
  text: string;
  kind: "info" | "trade" | "skip" | "error";
}

export interface DeskBot {
  running: boolean;
  symbols: string[];
  useAi: boolean;
  mode?: "scalp" | "hft";
  lotSize?: string;
  orders?: number;
  pairStrategies?: Record<string, string[]>;
  maxOpenLots?: number;
  maxMarginUsagePct?: number;
  liveEnabled?: boolean;
  emergencyStop?: boolean;
  multiOrder?: boolean;
  gradeOrders?: { "A+": number; A: number; B: number; C: number };
  grokReady?: boolean;
  startedAt: string | null;
  lastTickAt: string | null;
  lastScanAt?: string | null;
  status: Record<string, string>;
  phase?: string;
  log: DeskBotLog[];
  target: number;
  targetHit: boolean;
  floatingProfit: number;
  dailyLossAmount?: number;
  maxSymbols?: number;
  pending?: Array<{ base: string; side: "buy" | "sell"; grade: string; label: string }>;
  ai?: { available: boolean; busy: boolean; lastAt: string | null; text: string | null; model: string | null };
}

export interface DeskMarket {
  base: "XAUUSD" | "BTCUSD";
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
  strategy?: string | null;
  grade?: string | null;
  comment?: string | null;
  decision?: {
    grade?: string;
    trigger?: string;
    confirmations?: string[];
    text?: string;
    tp1?: number;
    tp2?: number;
    targetReason?: string;
    stopReason?: string;
    closeReason?: string | null;
  } | null;
}

export type DeskTfName = "D" | "H4" | "H1" | "M30" | "M15" | "M5" | "M1";
export type DeskTfBias = "bull" | "bear";

export interface DeskPairAnalysis {
  pair: string;
  label: string;
  bid: string | null;
  ask: string | null;
  frames: Record<DeskTfName, DeskTfBias | null>;
}

export interface DeskAnalysis {
  computedAt: string | null;
  pairs: DeskPairAnalysis[];
}

export interface DeskSnapshot {
  computedAt: string;
  broker: {
    configured: boolean;
    connected: boolean | null;
    verified: boolean;
    isDemo: boolean | null;
    login: string | null;
    server: string | null;
    brokerName: string | null;
    problems: string[];
    warnings?: string[];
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
  analysis?: DeskAnalysis;
  positions: DeskPosition[];
  bot: DeskBot;
}
