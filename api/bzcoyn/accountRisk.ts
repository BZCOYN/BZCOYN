/**
 * Account-level protection for the COYN robot.
 * Strategy entry/SL/TP rules live in syntxStrategies.ts and are not changed here.
 *
 * Defaults can be raised or turned off (0 = off) from the board:
 * - maxOpenLots: total open volume across the account
 * - maxMarginUsagePct: used margin / equity
 * - max positions: existing Orders field
 * Live orders stay off unless the user enables live trading.
 */

export interface AccountRiskSettings {
  maxOpenLots: number;
  maxMarginUsagePct: number;
  maxPositions: number;
  maxDailyLossPct: number;
  liveEnabled: boolean;
  emergencyStop: boolean;
}

export const DEFAULT_ACCOUNT_RISK: AccountRiskSettings = {
  maxOpenLots: 0,
  maxMarginUsagePct: 0,
  maxPositions: 4,
  maxDailyLossPct: 5,
  liveEnabled: false,
  emergencyStop: false,
};

export function parseOptionalLimit(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

export function tradingAllowed(opts: {
  isDemo: boolean | null;
  liveEnabled: boolean;
  emergencyStop: boolean;
}): { ok: true } | { ok: false; reason: string } {
  if (opts.emergencyStop) return { ok: false, reason: "Emergency shutdown is on. New trades are stopped." };
  if (opts.isDemo === true) return { ok: true };
  if (opts.isDemo === false && opts.liveEnabled) return { ok: true };
  if (opts.isDemo === false) return { ok: false, reason: "Live account: enable live trading on the board before the robot can send orders." };
  return { ok: false, reason: "Account type is unknown. Robot will not send orders." };
}

export function exposureAllows(opts: {
  openLots: number;
  addLots: number;
  maxOpenLots: number;
  margin: number;
  equity: number;
  maxMarginUsagePct: number;
  openCount: number;
  maxPositions: number;
}): { ok: true } | { ok: false; reason: string } {
  if (opts.maxPositions > 0 && opts.openCount >= opts.maxPositions) {
    return { ok: false, reason: `Max simultaneous positions ${opts.maxPositions} reached.` };
  }
  if (opts.maxOpenLots > 0 && opts.openLots + opts.addLots > opts.maxOpenLots + 1e-9) {
    return { ok: false, reason: `Max total open lots ${opts.maxOpenLots} would be exceeded.` };
  }
  if (opts.maxMarginUsagePct > 0 && opts.equity > 0) {
    const used = (opts.margin / opts.equity) * 100;
    if (used >= opts.maxMarginUsagePct) {
      return { ok: false, reason: `Margin usage ${used.toFixed(1)}% is at the ${opts.maxMarginUsagePct}% limit.` };
    }
  }
  return { ok: true };
}

export function dailyLossAllows(opts: { startEquity: number; equity: number; maxDailyLossPct: number }): { ok: true } | { ok: false; reason: string } {
  if (!(opts.maxDailyLossPct > 0) || !(opts.startEquity > 0)) return { ok: true };
  const drop = ((opts.startEquity - opts.equity) / opts.startEquity) * 100;
  if (drop >= opts.maxDailyLossPct) {
    return { ok: false, reason: `Daily loss ${drop.toFixed(1)}% reached the ${opts.maxDailyLossPct}% limit. New trades stopped.` };
  }
  return { ok: true };
}
