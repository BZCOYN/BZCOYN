export const DEFAULT_SETTINGS = {
  lotSize: "0.01",
  maxLotSize: "0.01",
  maxPositions: 3,
  maxPerSymbol: 1,
  maxDailyTrades: 40,
  dailyLossPct: "3",
  maxSpreadPoints: 35,
  slAtrMult: "1.5",
  tpStopMult: "1.5",
  timeExitMinutes: 15,
  skipWideSpread: true,
  skipNews: true,
  symbols: ["XAUUSD"] as string[],
  dailyAiCapUsd: "5",
  commissionPerLot: "0",
};

export const SEED_MODELS = [
  {
    provider: "openai" as const,
    modelId: "gpt-6-luna",
    label: "GPT-6 Luna",
    enabled: true,
    isPrimary: true,
    isReviewer: false,
    priceIn: "0.10",
    priceOut: "0.50",
  },
  {
    provider: "gemini" as const,
    modelId: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    enabled: true,
    isPrimary: false,
    isReviewer: true,
    priceIn: "1.50",
    priceOut: "7.50",
  },
  {
    provider: "openai" as const,
    modelId: "gpt-6.2-sol",
    label: "GPT-6.2 Sol (optional upgrade)",
    enabled: false,
    isPrimary: false,
    isReviewer: false,
    priceIn: "2",
    priceOut: "10",
  },
];

export const NEEDS_ATTENTION = [
  "invalid_credentials",
  "trading_disabled",
  "needs_2fa",
  "needs_certificate",
];

export const LIFECYCLE_LABELS: Record<string, string> = {
  invalid_credentials: "The broker rejected the login. Check the MT5 trading password and exact server name.",
  trading_disabled: "The broker has disabled trading on this login. Contact the broker.",
  needs_2fa: "This MT5 login requires two-factor sign-in, which an API cannot complete.",
  needs_certificate: "This broker requires a client certificate. Contact support.",
  trading_disabled_state: "Trading is disabled on this account.",
  error: "The broker connection reported an error. Try bringing it online again.",
};

export const TICK_INTERVAL_MS = Math.max(3000, Number(process.env.ENGINE_TICK_MS || 5000) || 5000);
