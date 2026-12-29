/**
 * Scalp risk services shared by the robot loop and order gate (no circular imports):
 * - High-impact economic calendar (ForexFactory public weekly JSON feed, cached in memory + KV).
 * - Persistent Johannesburg-day loss/target lock state shared with placeTickwireOrder.
 */
import type { FxNewsEvent } from "./fxapis";
import { getKv, setKv } from "./store";
import type { ScalpDayLock } from "./eagleScalp";

const CAL_URL = process.env.ECONOMIC_CALENDAR_URL || "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
let calMem: { at: number; events: FxNewsEvent[] } | null = null;

export async function getEconomicNews(force = false): Promise<FxNewsEvent[] | null> {
  if (!force && calMem && Date.now() - calMem.at < 30 * 60_000) return calMem.events;
  try {
    const res = await fetch(CAL_URL, { signal: AbortSignal.timeout(6_000), headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`Calendar HTTP ${res.status}`);
    const raw = (await res.json()) as { title?: string; country?: string; date?: string; impact?: string }[];
    if (!Array.isArray(raw)) throw new Error("Calendar payload is not a list");
    const events: FxNewsEvent[] = [];
    for (const r of raw) {
      if (!r.title || !r.country || !r.date) continue;
      const t = Date.parse(r.date);
      if (!Number.isFinite(t)) continue;
      const imp = String(r.impact || "").toLowerCase();
      const impact: FxNewsEvent["impact"] = imp === "high" ? "high" : imp === "medium" ? "medium" : "low";
      events.push({ id: `${r.country}-${r.title}-${r.date}`, title: String(r.title), occurredAt: new Date(t).toISOString(), currency: String(r.country).toUpperCase(), impact });
    }
    if (!events.length) throw new Error("Calendar returned no dated events");
    calMem = { at: Date.now(), events };
    void setKv("tw_news_events", { savedAt: new Date().toISOString(), events }).catch(() => undefined);
    return events;
  } catch {
    if (calMem && Date.now() - calMem.at < 6 * 3_600_000) return calMem.events;
    const saved = await getKv<{ savedAt: string; events: FxNewsEvent[] }>("tw_news_events").catch(() => null);
    if (saved?.events?.length) {
      // Only reuse a cached schedule from the last 24h; an ancient schedule is not protection for today.
      if (Date.now() - Date.parse(saved.savedAt) < 24 * 3_600_000) return saved.events;
    }
    return null;
  }
}

/** Shared in-memory pointer to the persisted daily lock; updated by the bot and read by the order gate. */
export const scalpDayLockState: { current: ScalpDayLock | null; hydrated: boolean } = { current: null, hydrated: false };

export async function hydrateDayLock(): Promise<ScalpDayLock | null> {
  if (scalpDayLockState.hydrated) return scalpDayLockState.current;
  scalpDayLockState.hydrated = true;
  const saved = await getKv<ScalpDayLock>("tw_day_lock").catch(() => null);
  if (saved && typeof saved.date === "string") scalpDayLockState.current = saved;
  return scalpDayLockState.current;
}

export function commitDayLock(lock: ScalpDayLock): void {
  scalpDayLockState.current = lock;
  scalpDayLockState.hydrated = true;
  void setKv("tw_day_lock", lock).catch(() => undefined);
}
