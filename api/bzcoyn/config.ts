export const DEFAULT_SETTINGS = {
  lotSize: "0.01", maxLotSize: "0.01", maxPositions: 3, maxPerSymbol: 1, maxDailyTrades: 40,
  dailyLossPct: "3", maxSpreadPoints: 35, slAtrMult: "1.5", tpStopMult: "1.5", timeExitMinutes: 15,
  skipWideSpread: true, skipNews: true, symbols: ["XAUUSD", "BTCUSD"] as string[],
  dailyAiCapUsd: "5", commissionPerLot: "0",
  dailyTarget: "500", targetCurrency: "", dailyMaxLossAmount: "", lockClosePositions: false,
  pyramidEnabled: false, pyramidMinProfitBuffer: "5", maxMarginUsagePct: "30", minFreeMarginPct: "30",
  maxBasketRiskPct: "2", aiEnabled: false, aiIntervalHours: 2, monthlyAiBudgetUsd: "5",
  aiDailyRequestCap: 12, aiMaxOutputTokens: 350, strongModelsOnly: true,
};

/**
 * Lean Eagle Way scalp limits (Tickwire verified demo account only).
 * Single risk-sized position per symbol — never 5-leg baskets, never martingale,
 * never a daily-loss override. Every order passes the deterministic risk gate with
 * mandatory SL/TP, spread cap, high-impact news guard, margin buffer and idempotency.
 */
export const DEMO_BOT_LIMITS = {
  maxPerSymbol: 1,
  maxPositions: 2,
  minLotMaxRiskPct: 1.5,    // allow broker minimum lot only when its SL risk <= 1.5% of equity
  riskPerTradePct: 1,       // 1% equity SL risk budget per scalp
  maxBasketRiskPct: 3,      // total open stop-loss risk <= 3% of equity
  dailyLossPct: 100,          // 3% daily equity drawdown latches robot OFF until next Johannesburg day
  maxDailyTrades: 16,       // hard daily new-trade cap (blocks overtrading chop)
  maxLotSize: 0.01,         // hard lot ceiling per scalp order (default 0.01 lot, never 0.05 baskets)
  maxMarginUsagePct: 25,
  minFreeMarginPct: 50,
  maxHoldMinutes: 40,       // a scalp is never allowed to drift into an hours-long swing
};

/** Eagle Way mentor specialisation (PDF p7: Gold, Bitcoin, USDJPY). Indices are never auto-traded. */
export const EAGLE_ROBOT_BASES = ["XAUUSD", "BTCUSD", "USDJPY"] as const;

/** Comment written on every BZCOYN order (visible in MT5). Older robot trades used "bzcoyn-bot". */
export const ORDER_COMMENT = "BZCOYN 1.0";
export const LEGACY_BOT_COMMENTS = ["bzcoyn-bot"];

/**
 * Per-symbol spread limits in broker points for Tickwire orders. The global maxSpreadPoints (35)
 * fits gold; BTCUSD quotes in much bigger points (e.g. 640 points = $6.40 on a 2-digit symbol),
 * so 35 would block every BTC trade. 2500 points = $25 on a 2-digit BTCUSD.
 */
export const SPREAD_LIMIT_POINTS: Record<string, number> = { BTCUSD: 2500, USDJPY: 35 };

export const SEED_MODELS = [
  { provider: "openai" as const, modelId: "gpt-6-luna", label: "GPT-6 Luna", enabled: false, isPrimary: false, isReviewer: false, priceIn: "0.10", priceOut: "0.50" },
  { provider: "gemini" as const, modelId: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", enabled: false, isPrimary: false, isReviewer: false, priceIn: "1.50", priceOut: "7.50" },
  { provider: "openai" as const, modelId: "gpt-6.2-sol", label: "GPT-6.2 Sol (optional upgrade)", enabled: false, isPrimary: false, isReviewer: false, priceIn: "2", priceOut: "10" },
  { provider: "openrouter" as const, modelId: "x-ai/grok-4.7", label: "Grok 4.7 (paid)", enabled: false, isPrimary: false, isReviewer: false, priceIn: "2", priceOut: "6" },
  { provider: "openrouter" as const, modelId: "nvidia/nemotron-3-ultra-550b-a55b:free", label: "Nemotron 3 Ultra (free)", enabled: true, isPrimary: false, isReviewer: true, priceIn: "0", priceOut: "0" },
  { provider: "openrouter" as const, modelId: "qwen/qwen3.8-27b", label: "Qwen3.8 27B", enabled: false, isPrimary: false, isReviewer: false, priceIn: "0.06", priceOut: "1.96" },
  { provider: "openrouter" as const, modelId: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash", enabled: false, isPrimary: false, isReviewer: false, priceIn: "0.825", priceOut: "4.125" },
  { provider: "openrouter" as const, modelId: "deepseek/deepseek-v4-pro", label: "DeepSeek V4 Pro", enabled: false, isPrimary: false, isReviewer: false, priceIn: "0.89", priceOut: "1.5069" },
  { provider: "openrouter" as const, modelId: "z-ai/glm-5.3:free", label: "GLM 5.3 (free)", enabled: true, isPrimary: true, isReviewer: false, priceIn: "0", priceOut: "0" },
  { provider: "openrouter" as const, modelId: "openrouter/free", label: "Free Models Router (unpinned)", enabled: false, isPrimary: false, isReviewer: false, priceIn: "0", priceOut: "0" },
];

export const NEEDS_ATTENTION = [
  "invalid_credentials", "trading_disabled", "needs_2fa", "needs_certificate",
];

export const LIFECYCLE_LABELS: Record<string, string> = {
  invalid_credentials: "The broker rejected the login. Check the MT5 trading password and exact server name.",
  trading_disabled: "The broker has disabled trading on this login. Contact the broker.",
  needs_2fa: "This MT5 login requires two-factor sign-in, which an API cannot complete.",
  needs_certificate: "This broker requires a client certificate. Contact support.",
  trading_disabled_state: "Trading is disabled on this account.",
  error: "The broker connection reported an error. Try bringing it online again.",
};

export const TICK_INTERVAL_MS = Math.max(8000, Number(process.env.ENGINE_TICK_MS || 12000) || 12000);

/** Crypto and synthetic indices trade through the weekend. Forex and metals follow the FX week. */
const ALWAYS_OPEN = /BTC|ETH|CRYPTO|VOLATILITY|BOOM|CRASH|STEP|JUMP|RANGE|SYNTH|\bV(10|25|50|75|100)\b/i;

export function isBrokerSessionOpen(symbol: string, now = new Date()): boolean {
  if (ALWAYS_OPEN.test(symbol)) return true;
  const day = now.getUTCDay();
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (day === 6) return false;
  if (day === 0 && mins < 22 * 60) return false;
  if (day === 5 && mins >= 22 * 60) return false;
  return true;
}
