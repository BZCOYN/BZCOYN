/**
 * Account-scoped daily loss lock, max-drawdown guard and high-impact USD news filter
 * for the Tickwire stop-flip robot. All lock state is keyed by the non-secret account
 * fingerprint so switching Tickwire accounts never inherits an old account's locks.
 */
import type { SettingsDTO } from "../../contracts/bzcoyn";
import type { FxNewsEvent } from "./fxapis";
import type { TwAccountInfo, TwPosition, TwDeal } from "./tickwire";
import { tickwireAccountFingerprint } from "./tickwire";
import { evaluateDailyLock, type DailyLockRecord } from "./policy";
import { getKv, logAudit, setKv } from "./store";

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

function positiveNum(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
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
  return { halted: false, reason: null, realizedNet: 0, startEquity: info.equity, currentEquity: info.equity, peakEquity: info.equity };
  const fp = tickwireAccountFingerprint();
  const cached = lockResultMem.get(fp);
  if (cached && now - cached.at < 3_000) return cached.val;

  const todayRealized = deals
    ? deals.reduce((acc, d) => ((d.type === "DEAL_TYPE_BUY" || d.type === "DEAL_TYPE_SELL") ? acc + (d.profit || 0) + (d.commission || 0) + (d.swap || 0) : acc), 0)
    : 0;
  const startEquity = info.equity - todayRealized;

  const effPct = positiveNum(process.env.TW_DAILY_LOSS_PCT) ?? positiveNum(process.env.DAILY_LOSS_PCT) ?? Number(settings.dailyLossPct || 3);
  const effAmtRaw = positiveNum(process.env.TW_DAILY_MAX_LOSS_AMOUNT) ?? positiveNum(process.env.DAILY_MAX_LOSS_AMOUNT);
  const effAmt = effAmtRaw != null ? String(effAmtRaw) : settings.dailyMaxLossAmount;
  const maxDdPct = positiveNum(process.env.TW_MAX_EQUITY_DRAWDOWN_PCT);

  const pk = peakMem.get(fp) || { peak: info.equity, loaded: false };
  if (!pk.loaded) {
    pk.loaded = true;
    peakMem.set(fp, pk);
    void getKv<{ peak: number }>(`tw_eq_peak:${fp}`).then((v) => {
      if (v?.peak && v.peak > pk.peak) pk.peak = v.peak;
    }).catch(() => undefined);
  }
  if (info.equity > pk.peak) {
    pk.peak = info.equity;
    void setKv(`tw_eq_peak:${fp}`, { peak: pk.peak }).catch(() => undefined);
  }

  let mem = lockMem.get(fp);
  if (!mem || now - mem.loadedAt > 10_000) {
    mem = { rec: lockMem.get(fp)?.rec ?? null, loadedAt: now };
    lockMem.set(fp, mem);
    void getKv<DailyLockRecord>(`tw_daily_lock:${fp}`).then((v) => {
      const cur = lockMem.get(fp);
      if (cur && !cur.rec) cur.rec = v ?? null;
    }).catch(() => undefined);
  }

  const lockSettings: SettingsDTO = {
    ...settings,
    dailyTarget: "0", // desk floating-profit target stays managed by tickwireBot.target, not here
    dailyLossPct: String(Number.isFinite(effPct) && effPct > 0 ? effPct : 3),
    dailyMaxLossAmount: effAmt || "",
  };

  const ev = evaluateDailyLock({
    settings: lockSettings, currency: info.currency || "USD", realizedNet: deals ? todayRealized : null,
    startEquity: deals ? startEquity : info.equity, currentEquity: info.equity,
    existing: mem.rec, hasOpenPositions: positions.length > 0, now: new Date(now),
  });
  mem.rec = ev.record;
  mem.loadedAt = now;
  if (ev.changed) void setKv(`tw_daily_lock:${fp}`, ev.record).catch(() => undefined);

  let halted = ev.record.lossLocked || (ev.record.targetLocked && Boolean(ev.record.reason));
  let reason = halted ? (ev.lockMessage || ev.record.reason || "Daily loss lock is active.") : null;

  if (!halted && maxDdPct && pk.peak > 0) {
    const ddPct = ((pk.peak - info.equity) / pk.peak) * 100;
    if (ddPct >= maxDdPct) {
      halted = true;
      reason = `Maximum equity drawdown limit reached (${ddPct.toFixed(2)}% of peak ${pk.peak.toFixed(2)} >= ${maxDdPct}%). New trades locked.`;
      if (!ev.record.lossLocked) {
        mem.rec = { ...ev.record, lossLocked: true, targetLocked: true, reason, lockedAt: new Date(now).toISOString() };
        void setKv(`tw_daily_lock:${fp}`, mem.rec).catch(() => undefined);
        void logAudit("risk", "tw_drawdown_lock", reason);
      }
    }
  }
  if (ev.record.lossLocked && ev.changed) void logAudit("risk", "tw_daily_loss_lock", reason || "daily loss lock");

  const out: TwDailyLossState = { halted, reason, startEquity: deals ? startEquity : null, lossLocked: ev.record.lossLocked };
  lockResultMem.set(fp, { at: now, val: out });
  return out;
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
