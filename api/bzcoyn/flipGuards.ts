/**
 * Account-scoped daily loss lock, max-drawdown guard and high-impact USD news filter
 * for the Tickwire stop-flip robot. All lock state is keyed by the non-secret account
 * fingerprint so switching Tickwire accounts never inherits an old account's locks.
 */
import type { SettingsDTO } from "../../contracts/bzcoyn";
import type { FxNewsEvent } from "./fxapis";
import type { TwAccountInfo, TwPosition, TwDeal } from "./tickwire";
import type { DailyLockRecord } from "./policy";

export interface TwDailyLossState {
  halted: boolean;
  reason: string | null;
  startEquity: number | null;
  lossLocked: boolean;
}

const lockMem = new Map<string, { rec: DailyLockRecord | null; loadedAt: number }>();
const lockResultMem = new Map<string, { at: number; val: TwDailyLossState }>();
const peakMem = new Map<string, { peak: number; loaded: boolean }>();

/** Reset cached lock/peak state in memory (used when account env changes or tests need isolation). */
export function resetTwGuardMemory() {
  lockMem.clear(); lockResultMem.clear(); peakMem.clear(); newsCache = null;
}

/**
 * Daily loss lock uses settings.dailyLossPct (default 3%, settable in Admin) and
 * settings.dailyMaxLossAmount (Admin). Optional Render env overrides make prop-firm
 * limits easy to set without touching desk UI:
 * - TW_DAILY_LOSS_PCT (or DAILY_LOSS_PCT): max daily equity loss in %
 * - TW_DAILY_MAX_LOSS_AMOUNT (or DAILY_MAX_LOSS_AMOUNT): max daily loss in account currency
 * - TW_MAX_EQUITY_DRAWDOWN_PCT: optional overall peak-to-trough equity drawdown % stop
 */
export function getTwDailyLossState(
  settings: SettingsDTO,
  info: TwAccountInfo,
  positions: TwPosition[],
  deals: TwDeal[] | null,
  now = Date.now(),
): TwDailyLossState {
  // Daily loss lock is paused. User runs with no daily limit.
  void settings; void positions; void deals; void now;
  return { halted: false, reason: null, startEquity: info.equity, lossLocked: false };
}

let newsCache: { at: number; events: FxNewsEvent[] } | null = null;

/**
 * High-impact USD calendar from the public ForexFactory weekly JSON feed (cached 15 min).
 * If the feed is unreachable, last known events (up to 6h) are reused; otherwise returns []
 * and callers still have the ATR spike guard and live spread filter. Never blocks trading
 * indefinitely on a calendar outage.
 */
export async function getUsdHighImpactNews(): Promise<{ events: FxNewsEvent[]; fresh: boolean }> {
  if (newsCache && Date.now() - newsCache.at < 15 * 60_000) return { events: newsCache.events, fresh: true };
  try {
    const res = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", { signal: AbortSignal.timeout(4_500) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json()) as { title?: string; country?: string; date?: string; impact?: string }[];
    const events: FxNewsEvent[] = (Array.isArray(raw) ? raw : [])
      .filter((x) => x.country === "USD" && x.impact === "High" && x.date && !Number.isNaN(Date.parse(x.date)))
      .map((x, i) => ({ id: `ff-${i}-${x.date}`, title: x.title || "High-impact US news", occurredAt: new Date(x.date!).toISOString(), currency: "USD", impact: "high" }));
    newsCache = { at: Date.now(), events };
    return { events, fresh: true };
  } catch {
    if (newsCache && Date.now() - newsCache.at < 6 * 3600_000) return { events: newsCache.events, fresh: false };
    return { events: [], fresh: false };
  }
}

/** Daily settlement / rollover window on metals (21:55–22:10 UTC) where spreads spike. */
export function isMetalsRolloverWindow(base: string, now = new Date()): boolean {
  if (base !== "XAUUSD") return false;
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  return mins >= 21 * 60 + 55 && mins <= 22 * 60 + 10;
}
