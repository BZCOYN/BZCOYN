import { z } from "zod";
import type { SettingsDTO } from "../../contracts/bzcoyn";

export const DAILY_LOCK_TZ = "Africa/Johannesburg";

export function johannesburgDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: DAILY_LOCK_TZ, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function johannesburgDayStartIso(now = new Date()): string {
  return new Date(`${johannesburgDate(now)}T00:00:00+02:00`).toISOString();
}

export interface DailyLockRecord {
  date: string; currency: string; targetAmount: string; realizedNet: string | null;
  targetLocked: boolean; lossLocked: boolean; manualUnlock: boolean; lockedAt: string | null;
  reason: string | null; deferredReset: boolean;
}

export function evaluateDailyLock(opts: {
  settings: SettingsDTO; currency: string; realizedNet: number | null;
  startEquity: number | null; currentEquity: number | null;
  existing: DailyLockRecord | null; hasOpenPositions: boolean; now?: Date;
}): { record: DailyLockRecord; changed: boolean; lockMessage: string | null } {
  const today = johannesburgDate(opts.now);
  const cur = (opts.currency || "ZAR").toUpperCase();
  let rec = opts.existing;
  let changed = false;
  const settings = opts.settings;
  if (!rec || rec.date !== today) {
    const deferred = Boolean(rec && (rec.targetLocked || rec.lossLocked) && opts.hasOpenPositions);
    rec = {
      date: today, currency: cur, targetAmount: settings.dailyTarget,
      realizedNet: opts.realizedNet == null ? null : opts.realizedNet.toFixed(2),
      targetLocked: deferred ? rec!.targetLocked : false,
      lossLocked: deferred ? rec!.lossLocked : false,
      manualUnlock: false, lockedAt: deferred ? rec!.lockedAt : null,
      reason: deferred ? "New trading day pending open-position reconciliation; previous lock retained." : null,
      deferredReset: deferred,
    };
    changed = true;
    if (deferred) return { record: rec, changed, lockMessage: rec.reason };
  }
  rec = { ...rec, targetAmount: settings.dailyTarget, realizedNet: opts.realizedNet == null ? null : opts.realizedNet.toFixed(2) };
  if (rec.currency !== cur && !rec.manualUnlock) {
    const msg = `Account currency changed from ${rec.currency} to ${cur}; daily lock is held for owner review.`;
    if (rec.reason !== msg) changed = true;
    return { record: { ...rec, targetLocked: true, reason: msg }, changed, lockMessage: msg };
  }
  if (rec.manualUnlock) return { record: rec, changed: false, lockMessage: null };
  if (settings.targetCurrency && settings.targetCurrency.toUpperCase() !== cur) {
    const msg = `Target currency ${settings.targetCurrency.toUpperCase()} does not match broker account currency ${cur}. Confirm currency before trading.`;
    return { record: { ...rec, targetLocked: true, reason: msg }, changed: rec.reason !== msg, lockMessage: msg };
  }
  const target = Number(settings.dailyTarget);
  const targetHit = !rec.targetLocked && Number.isFinite(target) && target > 0 && opts.realizedNet != null && opts.realizedNet >= target;
  const maxLossAmt = Number(settings.dailyMaxLossAmount || 0);
  const amountLossHit = maxLossAmt > 0 && ((opts.realizedNet != null && opts.realizedNet <= -maxLossAmt) ||
    (opts.startEquity != null && opts.currentEquity != null && opts.startEquity - opts.currentEquity >= maxLossAmt));
  const pctLossHit = opts.startEquity != null && opts.startEquity > 0 && opts.currentEquity != null &&
    ((opts.startEquity - opts.currentEquity) / opts.startEquity) * 100 >= Number(settings.dailyLossPct);
  let lockMessage: string | null = rec.lossLocked
    ? "DAILY LOSS LIMIT REACHED — TRADING LOCKED."
    : rec.targetLocked ? "DAILY TARGET REACHED — NEW TRADES LOCKED. TRADING REOPENS TOMORROW." : null;
  if (amountLossHit || pctLossHit) {
    rec.lossLocked = true; rec.targetLocked = true; rec.lockedAt = new Date().toISOString();
    lockMessage = "DAILY LOSS LIMIT REACHED — TRADING LOCKED."; rec.reason = lockMessage; changed = true;
  } else if (targetHit) {
    rec.targetLocked = true; rec.lockedAt = new Date().toISOString();
    lockMessage = "DAILY TARGET REACHED — NEW TRADES LOCKED. TRADING REOPENS TOMORROW."; rec.reason = lockMessage; changed = true;
  } else if (rec.reason !== lockMessage) { rec.reason = lockMessage; changed = true; }
  return { record: rec, changed, lockMessage: rec.targetLocked || rec.lossLocked ? lockMessage : null };
}

export interface BasketLike { symbol: string; volume: string | null; profit: string | null; swap: string | null; openedAt?: string | null; observedAt?: string | null }

export function evaluatePyramid(opts: {
  settings: SettingsDTO; positions: BasketLike[]; symbol: string; proposedVolume: string;
  estimatedCosts: number; nowMs?: number;
}): { isAddOn: boolean; netBasketProfit: number | null; reasons: string[] } {
  const basket = opts.positions.filter((p) => p.symbol === opts.symbol);
  const reasons: string[] = [];
  if (!basket.length) return { isAddOn: false, netBasketProfit: null, reasons };
  if (!opts.settings.pyramidEnabled) return { isAddOn: true, netBasketProfit: null, reasons: [`Add-on to ${opts.symbol} blocked: profit-only pyramiding is disabled.`] };
  if (basket.some((p) => p.profit == null || Number.isNaN(Number(p.profit)))) return { isAddOn: true, netBasketProfit: null, reasons: ["Basket floating P&L cannot be verified; add-on rejected."] };
  const stale = opts.nowMs != null && basket.some((p) => p.observedAt && opts.nowMs! - new Date(p.observedAt).getTime() > 30_000);
  if (stale) reasons.push("Basket P&L is stale; add-on rejected.");
  const net = basket.reduce((a, p) => a + Number(p.profit) + Number(p.swap || 0), 0) - opts.estimatedCosts;
  const buffer = Number(opts.settings.pyramidMinProfitBuffer || 0);
  if (!(net > buffer)) reasons.push(`Basket net floating P&L (${net.toFixed(2)}) must exceed buffer (${buffer.toFixed(2)}) after estimated costs.`);
  const ordered = [...basket].sort((a, b) => new Date(a.openedAt || 0).getTime() - new Date(b.openedAt || 0).getTime());
  const initialLot = Number(ordered[0].volume || 0), lot = Number(opts.proposedVolume);
  if (initialLot > 0 && lot > initialLot + 1e-9) reasons.push(`Add-on lot (${lot}) cannot exceed initial basket lot (${initialLot}).`);
  return { isAddOn: true, netBasketProfit: net, reasons };
}

export const RegimeSchema = z.object({
  market_regime: z.enum(["trend", "range", "high_volatility", "uncertain"]),
  bias: z.enum(["bullish", "bearish", "neutral"]), confidence: z.number().min(0).max(1),
  reasons: z.array(z.string().max(160)).max(4), risks: z.array(z.string().max(160)).max(4),
  valid_until: z.string().datetime({ offset: true }),
}).superRefine((v, ctx) => {
  if (new Date(v.valid_until).getTime() <= Date.now()) ctx.addIssue({ code: "custom", message: "valid_until is already expired" });
});

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]);
}
