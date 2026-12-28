export type ConnectionStatus = "Connecting" | "Connected" | "Disconnected" | "Error";
export type StepState = "pending" | "active" | "done" | "error";
export type Provider = "openai" | "gemini";

export interface ChecklistStep {
  key: "server" | "account" | "market" | "ai" | "engine";
  label: string;
  state: StepState;
  detail: string | null;
  checkedAt: string | null;
}

export interface PublicModelBadge {
  provider: Provider;
  modelId: string;
  label: string;
}

export interface SettingsDTO {
  lotSize: string;
  maxLotSize: string;
  maxPositions: number;
  maxPerSymbol: number;
  maxDailyTrades: number;
  dailyLossPct: string;
  maxSpreadPoints: number;
  slAtrMult: string;
  tpStopMult: string;
  timeExitMinutes: number;
  skipWideSpread: boolean;
  skipNews: boolean;
  symbols: string[];
  liveTradingEnabled: boolean;
  emergencyStop: boolean;
  dailyAiCapUsd: string;
  commissionPerLot: string;
  updatedAt: string;
}

export interface PositionDTO {
  id: string;
  brokerPositionId: string;
  symbol: string;
  side: "buy" | "sell";
  volume: string | null;
  openPrice: string | null;
  currentPrice: string | null;
  stopLoss: string | null;
  takeProfit: string | null;
  profit: string | null;
  swap: string | null;
  openedAt: string | null;
  observedAt: string | null;
  ageMinutes: number | null;
}

export interface QuoteDTO {
  symbol: string;
  status: string;
  bid: string | null;
  ask: string | null;
  spread: number | null;
  digits: number | null;
  stale: boolean;
  marketOpen: boolean | null;
  ageMs: number | null;
}

export interface SummaryDTO {
  currency: string | null;
  balance: string | null;
  equity: string | null;
  margin: string | null;
  freeMargin: string | null;
  marginLevel: string | null;
  floatingProfit: string | null;
  figuresSource: string | null;
  figuresObservedAt: string | null;
  openCount: number;
}

export interface AccountBadge {
  id: string;
  login: string;
  server: string;
  brokerName: string | null;
  environment: "demo" | "live" | "contest" | null;
  lifecycleState: string;
  mode: string;
  tradeAllowed: boolean | null;
}

export interface ModelBadgePair {
  primary: PublicModelBadge | null;
  reviewer: PublicModelBadge | null;
}

export interface LiveStateDTO {
  status: ConnectionStatus;
  statusDetail: string | null;
  isDemoView: boolean;
  account: AccountBadge | null;
  accounts: { id: string; login: string; server: string; environment: string | null }[];
  checklist: ChecklistStep[];
  engine: {
    running: boolean;
    lastTickAt: string | null;
    lastError: string | null;
    pauseReason: string | null;
    dayStartEquity: string | null;
    dailyLossLimitPct: string;
    dailyNewTrades: number | null;
    dailyHalted: boolean;
  };
  summary: SummaryDTO | null;
  positions: PositionDTO[];
  quotes: QuoteDTO[];
  suggestedStops: Record<string, { buy: { sl: string; tp: string }; sell: { sl: string; tp: string } } | null>;
  models: ModelBadgePair;
  settings: SettingsDTO;
  checkedAt: string;
}

export interface ClosedResultDTO {
  id: string;
  symbol: string;
  volume: string | null;
  closedAt: string;
  grossProfit: string;
  commission: string;
  swap: string;
  fee: string;
  net: string;
  currency: string | null;
}

export interface HistoryDTO {
  todayNet: string | null;
  currency: string | null;
  results: ClosedResultDTO[];
  fetchedAt: string;
  note: string | null;
}

export interface ServerSuggestion {
  name: string;
  company: string | null;
  kind: "demo" | "live" | "contest" | "unknown";
  proven: boolean;
}

export interface BacktestTrade {
  side: "buy" | "sell";
  entryTime: string;
  exitTime: string;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  exitReason: "stop" | "target" | "time";
  netPoints: number;
}

export interface BacktestResult {
  symbol: string;
  timeframe: string;
  candleCount: number;
  from: string;
  to: string;
  pointSize: number;
  spreadPointsUsed: number;
  tradesCount: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  netPoints: number;
  estimatedNetCurrency: number | null;
  currency: string | null;
  commissionPerLot: string;
  trades: BacktestTrade[];
  disclaimer: string;
}

export interface ModelAdminDTO {
  id: string;
  provider: Provider;
  modelId: string;
  label: string;
  enabled: boolean;
  isPrimary: boolean;
  isReviewer: boolean;
  priceIn: string;
  priceOut: string;
  available: boolean | null;
}

export interface AdminOverviewDTO {
  settings: SettingsDTO;
  models: ModelAdminDTO[];
  unavailableConfigured: { modelId: string; provider: Provider; reason: string }[];
  liveTradingMasterEnv: boolean;
  aiCostTodayUsd: string;
  engineHeartbeat: { running: boolean; lastTickAt: string | null; tickIntervalMs: number };
  members: MemberDTO[];
  audit: { id: string; action: string; detail: string; createdAt: string }[];
}

export interface MemberDTO {
  fxAccountId: string;
  login: string;
  server: string;
  brokerName: string | null;
  environment: string | null;
  state: string;
  mode: string;
  currency: string | null;
  balance: string | null;
  equity: string | null;
  profit: string | null;
  sessionCount: number;
  createdAt: string;
}

export interface ConnectionTestResult {
  target: "fxapis" | "database" | "openai" | "gemini" | "supabase";
  ok: boolean;
  latencyMs: number;
  message: string;
  detail?: string;
}
