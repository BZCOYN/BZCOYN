/**
 * Scan-loop health helpers. These do not change CP Structure entry rules.
 * They decide when an M5 close is actually new, when candles are stale,
 * and how the board should explain an idle robot.
 */

export const M5_SPAN_MS = 300_000;
/** A closed M5 bar older than this means the feed did not advance after the close. */
export const M5_STALE_LAG_MS = 8 * 60_000;
export const TICK_STALE_MS = 20_000;

/** Tickwire account-route `time` is UTC with Z. Missing or unparsable times stay unused. */
export function parseTickwireCandleTime(time?: string | null): number {
  if (!time) return Number.NaN;
  const ms = Date.parse(time);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

export function closedBarLagMs(lastOpenMs: number, spanMs: number, now = Date.now()): number {
  if (!Number.isFinite(lastOpenMs)) return Number.POSITIVE_INFINITY;
  return now - (lastOpenMs + spanMs);
}

export function closedM5IsStale(lastOpenMs: number, now = Date.now(), spanMs = M5_SPAN_MS): boolean {
  return closedBarLagMs(lastOpenMs, spanMs, now) > M5_STALE_LAG_MS;
}

export function robotCheckDelayed(lastTickAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastTickAt) return true;
  const t = Date.parse(lastTickAt);
  return !Number.isFinite(t) || now - t > TICK_STALE_MS;
}

/** Stable key so a retry or overlapping tick cannot open a second copy of the same bar. */
export function coynOrderKey(opts: {
  kind: "entry" | "reentry" | "allow";
  base: string;
  strategy: string;
  barTimeMs: number;
  chunk: number;
}): string {
  return `coyn-${opts.kind}-${opts.base}-${opts.strategy}-${opts.barTimeMs}-${opts.chunk}`;
}

export function idleReason(opts: {
  running: boolean;
  phase?: string | null;
  lastTickAt?: string | null;
  dailyLossAmount?: number;
  now?: number;
}): string {
  if (!opts.running) return "Start the robot to scan FX Vol 20, FX Vol 60, FlipX 4, and FlipX 5.";
  const phase = (opts.phase || "").trim();
  if (phase.includes("Daily loss reached")) return "Daily loss reached. Set a new amount to continue.";
  if (phase.includes("Profit target reached")) return "Profit target reached. Set a new amount to continue.";
  if (phase.startsWith("Account check:") || phase.toLowerCase().includes("broker") || phase.toLowerCase().includes("account information unavailable")) {
    return phase;
  }
  if (robotCheckDelayed(opts.lastTickAt, opts.now ?? Date.now())) {
    return "Robot check delayed. The last scan did not finish on time; retrying.";
  }
  if (phase.includes("M5 candles delayed") || phase.includes("no CP Structure") || phase.includes("In trade") || phase.includes("Best setup")) {
    return phase;
  }
  if (phase) return phase;
  return "Scanning the four pairs.";
}
