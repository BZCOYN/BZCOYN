import type { SettingsDTO } from "../../contracts/bzcoyn";
import type { FxNewsEvent, FxPosition, FxQuote, FxSymbolSpec } from "./fxapis";

export interface RiskInput {
  settings: SettingsDTO;
  environment: string | null;
  liveTradingEnvMaster?: boolean; // informational only; admin switch is authoritative after confirmation
  engineSource: "engine" | "manual";
  engineRunning: boolean;
  aiReady: boolean;
  emergencyStop: boolean;
  dailyHalted: boolean;
  todayNewTrades: number;
  startEquity: number | null;
  currentEquity: number | null;
  openPositions: FxPosition[];
  quote: FxQuote | undefined;
  symbolSpec?: FxSymbolSpec | null;
  symbol: string;
  side: "buy" | "sell";
  volume: string;
  stopLoss: string;
  takeProfit?: string;
  newsEvents: FxNewsEvent[] | null; // null = calendar fetch failed while skipNews enabled
  confirmLive?: boolean;
  nowMs?: number;
}

export interface RiskDecision {
  allowed: boolean;
  reasons: string[];
}

export function currenciesForSymbol(symbol: string): string[] {
  const clean = symbol.replace(/[^A-Z]/gi, "").toUpperCase();
  const known = ["XAU", "XAG", "BTC", "ETH", "EUR", "GBP", "USD", "JPY", "AUD", "NZD", "CAD", "CHF"];
  const found: string[] = [];
  for (const k of known) {
    if (clean.includes(k)) found.push(k === "XAU" || k === "XAG" ? "USD" : k);
  }
  return [...new Set(found.length ? found : ["USD"])];
}

export function findBlockingNews(
  events: FxNewsEvent[],
  symbol: string,
  nowMs = Date.now(),
  beforeMin = 30,
  afterMin = 15,
): FxNewsEvent | null {
  const currencies = currenciesForSymbol(symbol);
  for (const e of events) {
    if (e.impact !== "high") continue;
    if (!currencies.includes(e.currency.toUpperCase())) continue;
    const t = new Date(e.occurredAt).getTime();
    if (Number.isNaN(t)) continue;
    if (nowMs >= t - beforeMin * 60_000 && nowMs <= t + afterMin * 60_000) return e;
  }
  return null;
}

export function evaluateRiskGate(input: RiskInput): RiskDecision {
  const reasons: string[] = [];
  const s = input.settings;
  const now = input.nowMs ?? Date.now();
  const lot = Number(input.volume);
  const lotSize = Number(s.lotSize);
  const maxLot = Number(s.maxLotSize);

  if (input.emergencyStop || s.emergencyStop) reasons.push("Emergency stop is active. New trades are blocked until an admin releases it.");
  if (input.dailyHalted) reasons.push("Daily loss limit has been reached for today. New trades are stopped for the day.");
  if (input.engineSource === "engine") {
    if (!input.engineRunning) reasons.push("Robot engine is stopped. Press Start to enable automatic entries.");
    if (!input.aiReady) reasons.push("AI model is not confirmed ready. Automatic entries stay off.");
  }

  if (!input.quote) {
    reasons.push("No broker quote available for this symbol.");
  } else {
    const q = input.quote;
    if (q.status !== "ok" || q.bid == null || q.ask == null) reasons.push("Broker has no current bid/ask price for this symbol.");
    if (q.stale || (q.ageMs != null && q.ageMs > 15_000)) reasons.push("Market quote is stale. New trades are blocked until fresh broker prices arrive.");
    if (q.marketOpen === false) reasons.push("Market is closed for this symbol at the broker.");
    if (s.skipWideSpread && q.spread != null && q.spread > s.maxSpreadPoints) {
      reasons.push(`Spread (${q.spread} points) is wider than the limit (${s.maxSpreadPoints} points).`);
    }
  }

  if (!Number.isFinite(lot) || lot <= 0) {
    reasons.push("Lot size must be a positive number.");
  } else {
    if (lot > maxLot + 1e-9) reasons.push(`Lot size exceeds the maximum allowed (${s.maxLotSize}).`);
    if (input.engineSource === "engine" && lot > lotSize + 1e-9) reasons.push(`Robot lot size is capped at ${s.lotSize}.`);
    if (input.symbolSpec?.volumeMin != null && lot < input.symbolSpec.volumeMin - 1e-9) {
      reasons.push(`Broker minimum volume for ${input.symbol} is ${input.symbolSpec.volumeMin} lots.`);
    }
    if (input.symbolSpec?.volumeMax != null && lot > input.symbolSpec.volumeMax + 1e-9) {
      reasons.push(`Broker maximum volume for ${input.symbol} is ${input.symbolSpec.volumeMax} lots.`);
    }
  }

  const open = input.openPositions || [];
  if (open.length >= s.maxPositions) reasons.push(`Open position limit reached (${open.length}/${s.maxPositions}).`);
  const sameSymbol = open.filter((p) => p.symbol === input.symbol).length;
  if (sameSymbol >= s.maxPerSymbol) reasons.push(`One-position-per-symbol limit reached for ${input.symbol} (${sameSymbol}/${s.maxPerSymbol}).`);
  if (input.todayNewTrades >= s.maxDailyTrades) reasons.push(`Daily new-trade limit reached (${input.todayNewTrades}/${s.maxDailyTrades}).`);

  if (input.startEquity && input.startEquity > 0 && input.currentEquity != null) {
    const lossPct = ((input.startEquity - input.currentEquity) / input.startEquity) * 100;
    if (lossPct >= Number(s.dailyLossPct)) reasons.push(`Daily loss (${lossPct.toFixed(2)}%) has reached the ${s.dailyLossPct}% stop.`);
  }

  const sl = Number(input.stopLoss);
  if (!input.stopLoss || !Number.isFinite(sl) || sl <= 0) {
    reasons.push("A stop loss is mandatory on every order.");
  } else if (input.quote?.bid != null && input.quote?.ask != null) {
    const refBuy = Number(input.quote.ask);
    const refSell = Number(input.quote.bid);
    if (input.side === "buy" && sl >= refBuy) reasons.push("Stop loss for a BUY must be below the current ask price.");
    if (input.side === "sell" && sl <= refSell) reasons.push("Stop loss for a SELL must be above the current bid price.");
  }
  const tp = Number(input.takeProfit);
  if (input.takeProfit && Number.isFinite(tp) && input.quote?.bid != null && input.quote?.ask != null) {
    if (input.side === "buy" && tp <= Number(input.quote.ask)) reasons.push("Take profit for a BUY must be above the current ask price.");
    if (input.side === "sell" && tp >= Number(input.quote.bid)) reasons.push("Take profit for a SELL must be below the current bid price.");
  }

  // Only broker-confirmed demo environment bypasses the live switch. Unknown is treated as live for safety.
  if (input.environment !== "demo") {
    if (!s.liveTradingEnabled) {
      reasons.push(input.environment === "live"
        ? "This is a LIVE broker account and the live-trading switch is OFF in Admin."
        : "Broker account environment is not confirmed as demo; live-trading switch is OFF in Admin.");
    }
    if (!input.confirmLive) reasons.push("Live-order confirmation is required for this account.");
  }

  if (s.skipNews && input.engineSource === "engine") {
    if (input.newsEvents === null) {
      reasons.push("Economic calendar could not be read; major-news protection is blocking new trades (fail-safe).");
    } else {
      const ev = findBlockingNews(input.newsEvents, input.symbol, now);
      if (ev) reasons.push(`Major news window: "${ev.title}" (${ev.currency}) — new trades paused around high-impact releases.`);
    }
  }

  return { allowed: reasons.length === 0, reasons };
}
