export type ConnectionStatus = "Connecting" | "Connected" | "Disconnected" | "Error";
export type StepState = "pending" | "active" | "done" | "error";
export type Provider = "openai" | "gemini" | "openrouter" | "xai";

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
  dailyTarget: string;
  targetCurrency: string;
  dailyMaxLossAmount: string;
  lockClosePositions: boolean;
  pyramidEnabled: boolean;
  pyramidMinProfitBuffer: string;
  maxMarginUsagePct: string;
  minFreeMarginPct: string;
  maxBasketRiskPct: string;
  aiEnabled: boolean;
  aiIntervalHours: number;
  monthlyAiBudgetUsd: string;
  aiDailyRequestCap: number;
  aiMaxOutputTokens: number;
  strongModelsOnly: boolean;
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
  dailyLock?: {
    date: string; currency: string; targetAmount: string; realizedNet: string | null;
    targetLocked: boolean; lossLocked: boolean; reason: string | null;
    lockMessage: string | null; timezone: string;
  };
  analyst?: { enabled: boolean; lastRunAt: string | null; status: string; summary: string | null };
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
  contextLength?: number | null;
  isFree?: boolean;
  pricingVerifiedAt?: string | null;
}

export interface AdminOverviewDTO {
  settings: SettingsDTO;
  models: ModelAdminDTO[];
  unavailableConfigured: { modelId: string; provider: Provider; reason: string }[];
  liveTradingMasterEnv: boolean;
  aiCostTodayUsd: string;
  aiMonthlyCostUsd?: string;
  aiMonthlyRequests?: number;
  openRouterKeyConfigured?: boolean;
  openRouterKeySource?: "env" | "server_db" | null;
  benchmark?: BenchmarkSummary | null;
  openRouterCandidates?: { id: string; name: string; priceIn: string; priceOut: string; contextLength: number | null; isFree: boolean; added: boolean }[];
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
  target: "fxapis" | "database" | "openai" | "gemini" | "openrouter" | "supabase";
  ok: boolean;
  latencyMs: number;
  message: string;
  detail?: string;
}

export interface BenchmarkModelResult {
  modelId: string; label: string; isFree: boolean; priceIn: string; priceOut: string;
  runs: number; successes: number; schemaValid: number; rate429: number;
  p50Ms: number; p95Ms: number; avgCostUsd: string; underlyingModels: string[]; sample?: unknown; error?: string;
}
export interface BenchmarkSummary {
  measuredAt: string; promptVersion: string; runsPerModel: number; results: BenchmarkModelResult[];
}
