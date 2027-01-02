/**
 * BZCOYN automatic demo robot on Tickwire (XAUUSD & BTCUSD, any broker suffix incl. .ecn).
 *
 * Both `scalp` and `hft` modes run the BUY STOP / SELL STOP stop-and-flip engine
 * (`flipBot.ts` + pure `flipStrategy.ts`), reconciled against live broker positions
 * and pending orders. Desk settings for these modes: LOT SIZE (default 0.10) and
 * ORDERS (default 1, all legs of a side at the same level).
 *
 * - Demo-only account + exact login/server verification (never live money).
 * - Position SL is mandatory and trails monotonically together with the opposite stop.
 * - Stop/target/daily loss lock cancel bot pending orders so flat pairs cannot re-trigger.
 * - Account fingerprint namespaces persisted robot/session/lock state so changing
 *   TICKWIRE_* env vars on Render never carries over an old account's baseline or locks.
 */
import { atrSeries, ema, type Candle, type SetupCandidate } from "./indicators";
import { getKv, setKv, logAudit } from "./store";
import { tw, tickwireConfig, tickwireConfigured, tickwireAccountFingerprint, configDiagnostics, type TickwireBase, type TwCandle, type TwPosition } from "./tickwire";
import { fiveSocketConfigured, fsBalance } from "./fivesocket";
import {
  closeTickwirePosition, getMarketCached, getTodayDealsCached,
  safeSettings, verifyDemoAccountCached, clearTwAccountCaches,
} from "./tickwireTrading";
import { resetFlipBotRuntime, cancelAllBotPendingOrders } from "./flipBot";
import { ORDER_COMMENT } from "./config";
import { cachedLoad } from "./cache";
import { runCoynTick, resetCoynRuntime, applyBreakEvenAll, strategyForPosition, gradeForPosition, publicPendingSignals, allowPendingSignal, denyPendingSignal, lastCoynScanAt } from "./coynEngine";
import { DEFAULT_GRADE_ORDERS, parseGradeOrders, type GradeOrderMap } from "./setupGrade";
import { DEFAULT_WATCH_PAIRS, SELECTABLE_PAIRS } from "./coynTrade";
import { DAILY_LOSS_REACHED, DEFAULT_ACCOUNT_RISK, dailyLossAmountAllows, profitTargetReached } from "./accountRisk";
import { publicAiAdvisor, refreshAiAvailability } from "./coynAiAdvisor";
import { STRATEGY_IDS, type StrategyId } from "./syntxStrategies";
import { verifyTradingAccount } from "./tickwireTrading";

export const BOT_COMMENT = ORDER_COMMENT;

export interface BotLog { at: string; symbol?: string; text: string; kind: "info" | "trade" | "skip" | "error" }

export const bot = {
  running: false,
  symbols: [] as TickwireBase[],
  useAi: true,
  mode: "scalp" as "scalp" | "hft",
  lotSize: "0.01",
  autoLot: false,
  orders: 1,
  basket: 0, overall: 0,
  autoLotLast: null as number | null,
  pairStrategies: {} as Record<string, StrategyId[]>,
  maxOpenLots: DEFAULT_ACCOUNT_RISK.maxOpenLots,
  maxMarginUsagePct: DEFAULT_ACCOUNT_RISK.maxMarginUsagePct,
  maxDailyLossPct: DEFAULT_ACCOUNT_RISK.maxDailyLossPct,
  dailyLossAmount: 0,
  maxSymbols: 4,
  lossBaselineEquity: 0,
  dayStartEquity: 0,
  dayKey: "",
  liveEnabled: false,
  emergencyStop: false,
  multiOrder: true,
  gradeOrders: { ...DEFAULT_GRADE_ORDERS } as GradeOrderMap,
  accountFp: null as string | null,
  accountKey: null as string | null,
  startedAt: null as string | null,
  lastTickAt: null as string | null,
  lastScanAt: null as string | null,
  status: {} as Record<string, string>,
  phase: "Idle",
  log: [] as BotLog[],
  target: 0,
  baselineEquity: null as number | null,
  targetHit: false,
  targetBase: 0,
  floatingProfit: 0,
};

function addBotLog(e: Omit<BotLog, "at">) {
  if (/XAUUSD|BTCUSD|gold|bitcoin/i.test(e.text)) return;
  if (bot.log[0] && bot.log[0].text === e.text) return;
  bot.log.unshift({ at: new Date().toISOString(), ...e });
  if (bot.log.length > 80) bot.log.length = 80;
}

function persist() {
  return setKv("tw_bot", {
    running: bot.running, symbols: bot.symbols, useAi: bot.useAi, mode: bot.mode,
    startedAt: bot.startedAt, target: bot.target, targetBase: bot.targetBase, lotSize: bot.lotSize, autoLot: bot.autoLot, orders: bot.orders, accountFp: bot.accountFp,
    pairStrategies: bot.pairStrategies, maxOpenLots: 0, maxMarginUsagePct: bot.maxMarginUsagePct, liveEnabled: bot.liveEnabled,
    multiOrder: bot.multiOrder, gradeOrders: bot.gradeOrders,
    dailyLossAmount: bot.dailyLossAmount, maxSymbols: bot.maxSymbols, lossBaselineEquity: bot.lossBaselineEquity,
    dayKey: bot.dayKey, dayStartEquity: bot.dayStartEquity,
  });
}

export function computeFloatingProfit(positions: Pick<TwPosition, "profit" | "swap" | "commission">[]): number {
  return positions.reduce((sum, p) => sum + (Number(p.profit) || 0) + (Number(p.swap) || 0) + (Number(p.commission) || 0), 0);
}

export function publicBot() {
  return {
    running: bot.running,
    symbols: bot.symbols,
    useAi: bot.useAi,
    mode: bot.mode,
    lotSize: bot.lotSize,
    autoLot: bot.autoLot,
    orders: bot.orders,
    pairStrategies: bot.pairStrategies,
    maxOpenLots: bot.maxOpenLots,
    maxMarginUsagePct: bot.maxMarginUsagePct,
    liveEnabled: bot.liveEnabled,
    emergencyStop: bot.emergencyStop,
    multiOrder: bot.multiOrder,
    gradeOrders: bot.gradeOrders,
    basket: bot.basket, overall: bot.overall,
    grokReady: Boolean(process.env.XAI_API_KEY),
    startedAt: bot.startedAt,
    lastTickAt: bot.lastTickAt,
    lastScanAt: bot.lastScanAt || lastCoynScanAt(),
    status: bot.status,
    phase: bot.phase,
    log: bot.log.slice(0, 40),
    target: bot.target,
    targetHit: bot.targetHit,
    floatingProfit: Number(bot.floatingProfit.toFixed(2)),
    dailyLossAmount: bot.dailyLossAmount,
    maxSymbols: bot.maxSymbols,
    pending: publicPendingSignals().map((p) => ({ base: p.base, side: p.side, grade: p.grade, label: p.label })),
    ai: publicAiAdvisor(),
  };
}

async function liveEquity(fallback: number): Promise<number> {
  try {
    const v = await verifyTradingAccount(bot.liveEnabled);
    const equity = Number(v.info?.equity);
    if (Number.isFinite(equity) && equity > 0) return equity;
  } catch { /* use the desk figure only if the broker read fails */ }
  return fallback > 0 ? fallback : 0;
}

function johannesburgDayKey(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export async function updateDeskLimits(dailyLossAmount: number, profitTarget: number, equity: number, maxSymbolsRaw?: unknown) {
  if (maxSymbolsRaw !== undefined) {
    const n = Number(maxSymbolsRaw);
    if (Number.isInteger(n) && n >= 1 && n <= 4) bot.maxSymbols = n;
  }
  const loss = Number.isFinite(dailyLossAmount) && dailyLossAmount > 0 ? Number(dailyLossAmount.toFixed(2)) : 0;
  const target = Number.isFinite(profitTarget) && profitTarget > 0 ? Number(profitTarget.toFixed(2)) : 0;
  const equityNow = await liveEquity(equity);
  if (loss !== bot.dailyLossAmount) {
    bot.dailyLossAmount = loss;
    bot.lossBaselineEquity = equityNow > 0 ? equityNow : bot.lossBaselineEquity;
    if (bot.phase === DAILY_LOSS_REACHED) bot.phase = bot.running ? "Scanning" : "Idle";
  } else if (loss > 0 && !(bot.lossBaselineEquity > 0) && equityNow > 0) {
    bot.lossBaselineEquity = equityNow;
  }
  if (target !== bot.target) {
    bot.target = target;
    bot.targetHit = false;
    bot.targetBase = equityNow > 0 ? equityNow : bot.baselineEquity || 0;
    if (bot.phase.startsWith("Profit target reached")) bot.phase = bot.running ? "Scanning" : "Idle";
  }
  void persist();
  return publicBot();
}

export async function allowDeskSignal(base: string) {
  const equity = await liveEquity(0);
  if ((bot.dailyLossAmount > 0 || bot.target > 0) && !(equity > 0)) {
    const message = "Broker equity did not answer. Signal not opened.";
    addBotLog({ kind: "skip", symbol: base, text: message });
    return { ok: false, message };
  }
  const day = dailyLossAmountAllows({ baselineEquity: bot.lossBaselineEquity || bot.dayStartEquity, equity, amount: bot.dailyLossAmount });
  if (!day.ok) {
    addBotLog({ kind: "skip", symbol: base, text: day.reason });
    return { ok: false, message: day.reason };
  }
  if (profitTargetReached({ baselineProfit: bot.targetBase, profit: equity, target: bot.target })) {
    const message = "Profit target reached - set a new amount to continue";
    addBotLog({ kind: "skip", symbol: base, text: message });
    return { ok: false, message };
  }
  if (bot.emergencyStop || !bot.running) {
    const message = "Robot is stopped. Start it before allowing a signal.";
    addBotLog({ kind: "skip", symbol: base, text: message });
    return { ok: false, message };
  }
  const r = await allowPendingSignal(base);
  addBotLog({ kind: r.ok ? "trade" : "skip", symbol: base, text: r.message });
  return r;
}

export function denyDeskSignal(base: string) {
  const ok = denyPendingSignal(base);
  if (ok) addBotLog({ kind: "skip", symbol: base, text: `Denied ${base}.` });
  return { ok, bot: publicBot() };
}

function parseLotInput(raw: unknown): { ok: true; text: string; num: number } | { ok: false; error: string } {
  const s = raw === undefined || raw === null || raw === "" ? "0.10" : String(raw).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return { ok: false, error: `Lot size "${s}" must be a positive number like 0.10 or 0.01.` };
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: "Lot size must be greater than zero (e.g. 0.01 or 0.10)." };
  return { ok: true, text: s, num: n };
}

function parseOrdersInput(raw: unknown): { ok: true; num: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, num: 1 };
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 1 || n > 200) return { ok: false, error: `Orders must be a whole number of 1 or more (you entered "${String(raw)}").` };
  return { ok: true, num: n };
}

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(label)), ms)),
  ]);
}

export async function startBot(
  symbols: TickwireBase[],
  _useAi: boolean,
  target = 0,
  mode: "scalp" | "hft" = "scalp",
  lotSizeRaw?: unknown,
  autoLotRaw?: unknown,
  ordersRaw?: unknown,
  basketRaw?: unknown, overallRaw?: unknown,
  extra?: { pairStrategies?: unknown; maxOpenLots?: unknown; maxMarginUsagePct?: unknown; maxDailyLossPct?: unknown; liveEnabled?: unknown; multiOrder?: unknown; gradeOrders?: unknown },
) {
  const allowed = [...SELECTABLE_PAIRS];
  const cleanSymbols = [...new Set(symbols.map((x) => String(x).toUpperCase().replace(/[^A-Z0-9]/g, "")))].filter((x): x is TickwireBase => (allowed as readonly string[]).includes(x));
  cleanSymbols.length = 0;
  cleanSymbols.push(...(DEFAULT_WATCH_PAIRS as unknown as TickwireBase[]));
  void mode;
  const lot = parseLotInput(lotSizeRaw);
  if (!lot.ok) return { ok: false as const, error: lot.error };
  const ord = parseOrdersInput(ordersRaw);
  if (!ord.ok) return { ok: false as const, error: ord.error };
  bot.pairStrategies = parsePairStrategies(extra?.pairStrategies, cleanSymbols);
  bot.maxOpenLots = 0;
  bot.maxMarginUsagePct = 0;
  bot.maxDailyLossPct = 0;
  bot.liveEnabled = false;
  bot.multiOrder = false;
  bot.gradeOrders = parseGradeOrders(extra?.gradeOrders);
  bot.emergencyStop = false;

  try {
    if (fiveSocketConfigured()) {
      const bal = await withTimeout(fsBalance(), 12_000, "FiveSocket did not answer. Press Start to retry.");
      const wasRunning = bot.running;
      bot.baselineEquity = Number(bal.equity) || Number(bal.balance) || null;
      bot.symbols = cleanSymbols;
      bot.useAi = true;
      bot.mode = "scalp";
      bot.lotSize = lot.text;
      bot.autoLot = autoLotRaw === true;
      bot.orders = 1;
      bot.basket = Number.isFinite(Number(basketRaw)) && Number(basketRaw) > 0 ? Number(basketRaw) : 0;
      bot.overall = Number.isFinite(Number(overallRaw)) && Number(overallRaw) > 0 ? Number(overallRaw) : 0;
      bot.accountFp = `fs:${bal.login}@${bal.server}`;
      bot.accountKey = `${bal.login}@${bal.server}`;
      bot.running = true;
      bot.startedAt = bot.startedAt && wasRunning ? bot.startedAt : new Date().toISOString();
      bot.target = Number.isFinite(Number(target)) && Number(target) > 0 ? Number(target) : 0;
      bot.targetHit = false;
      bot.status = {};
      addBotLog({ kind: "info", text: `Robot started on FiveSocket ${bal.login}@${bal.server} · ${cleanSymbols.join(", ")} · ${bot.lotSize} lot${bot.autoLot ? " (auto)" : ""} × ${bot.orders}.` });
      void persist();
      return { ok: true as const };
    }
    const v = await withTimeout(verifyTradingAccount(bot.liveEnabled), 9_500, "Broker verification timed out. The desk stays open — press Start to retry.");
    if (!v.ok) return { ok: false as const, error: `Cannot start: ${v.reasons.join(" ")}` };
    if (v.isDemo === false && !bot.liveEnabled) return { ok: false as const, error: "Live account: enable live trading on the board before Start." };

    const fp = tickwireAccountFingerprint();
    const accountChanged = Boolean(bot.accountFp && bot.accountFp !== fp) || Boolean(bot.accountKey && v.info && `${v.info.login}@${v.info.server}` !== bot.accountKey);
    if (accountChanged) {
      clearTwAccountCaches();
      resetFlipBotRuntime();
      bot.baselineEquity = v.info?.equity ?? null;
      bot.targetBase = 0;
      bot.targetHit = false;
      addBotLog({ kind: "info", text: "Account identity changed — old baseline balance and cached state reset for the new account." });
    }

    const wasRunning = bot.running;
    if (!bot.baselineEquity || !wasRunning) bot.baselineEquity = v.info?.equity ?? null;
    bot.symbols = cleanSymbols;
    bot.useAi = true; // background advisor only; never sits in order path
    bot.mode = "scalp";
    bot.lotSize = lot.text;
    bot.autoLot = autoLotRaw === true;
    bot.orders = 1;
    bot.basket = Number.isFinite(Number(basketRaw)) && Number(basketRaw) > 0 ? Number(basketRaw) : 0;
    bot.overall = Number.isFinite(Number(overallRaw)) && Number(overallRaw) > 0 ? Number(overallRaw) : 0;
    bot.accountFp = fp;
    bot.accountKey = v.info ? `${v.info.login}@${v.info.server}` : null;
    resetFlipBotRuntime();
    resetCoynRuntime();
    (globalThis as { __bzArm?: () => void }).__bzArm?.();
    bot.running = true;
    bot.startedAt = bot.startedAt && wasRunning ? bot.startedAt : new Date().toISOString();
    if (Number.isFinite(Number(target)) && Number(target) > 0 && (bot.target !== Number(target) || !(bot.targetBase > 0))) {
      bot.target = Number(target);
      bot.targetBase = Number(v.info?.equity) || bot.baselineEquity || 0;
    }
    bot.targetHit = false;
    bot.status = {};
    if (!(bot.lossBaselineEquity > 0) && v.info?.equity) bot.lossBaselineEquity = Number(v.info.equity);
    addBotLog({
      kind: "info",
      text: `${wasRunning ? "Robot settings updated" : "Robot started"}. Scanning ${cleanSymbols.join(", ")} for CP Structure. ${bot.lotSize} lot${bot.autoLot ? " (auto)" : ""}.`,
    });
    void persist();
    void logAudit("admin", "tickwire_bot_start", `${cleanSymbols.join(",")} ${bot.mode} ${bot.lotSize}x${bot.orders}`);
    void tick();
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: e instanceof Error ? e.message : "Could not verify broker demo account." };
  }
}

export async function stopBot(reason = "Robot stopped. Pending BUY STOP/SELL STOP orders cancelled; open trades keep their stop loss.") {
  bot.running = false;
  bot.status = {};
  resetFlipBotRuntime();
  resetCoynRuntime();
  addBotLog({ kind: "info", text: reason });
  void persist();
  void logAudit("admin", "tickwire_bot_stop", reason);
  try {
    await Promise.race([
      cancelAllBotPendingOrders(),
      new Promise((resolve) => setTimeout(resolve, 12_000)),
    ]);
  } catch { /* next Start reconciles broker orders */ }
  return { ok: true as const };
}

export async function updateBotTarget(target: number) {
  bot.target = Number.isFinite(target) && target > 0 ? Number(target) : 0;
  bot.targetHit = false;
  bot.targetBase = bot.baselineEquity || 0;
  addBotLog({ kind: "info", text: bot.target > 0 ? `Target set to ${bot.target}. It counts from now.` : "Target cleared." });
  void persist();
  return publicBot();
}

// ---- Pure signal helpers (kept exported for tests/admin tools) ----

export function detectSniper(c1: Candle[], c5: Candle[]): SetupCandidate | null {
  if (c1.length < 40 || c5.length < 30) return null;
  const cl1 = c1.map((c) => c.close), e9 = ema(cl1, 9), e21 = ema(cl1, 21), atr = atrSeries(c1, 14);
  const cl5 = c5.map((c) => c.close), m20 = ema(cl5, 20);
  const i = c1.length - 1, j = c5.length - 1, a = atr[i], f = e9[i], m = e21[i], t = m20[j], t3 = m20[j - 3];
  if (a == null || !(a > 0) || f == null || m == null || t == null || t3 == null) return null;
  const last = c1[i], prev = c1[i - 1], range = last.high - last.low;
  if (range < 0.3 * a) return null;
  const win = c1.slice(i - 3, i + 1), lo = Math.min(...win.map((c) => c.low)), hi = Math.max(...win.map((c) => c.high));
  const upTrend = c5[j].close > t && t >= t3 && f > m, downTrend = c5[j].close < t && t <= t3 && f < m;
  if (upTrend) {
    const pulled = lo <= m + 0.35 * a && lo >= m - 0.6 * a;
    const engulf = last.close > last.open && prev.close < prev.open && last.close >= prev.open && last.open <= prev.close;
    const pin = last.close > last.open && (Math.min(last.open, last.close) - last.low) >= 0.35 * range;
    if (pulled && (engulf || pin) && last.close > f)
      return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: m, stop: lo - 0.15 * a, reason: "M1 pullback rejection BUY with M5 trend" };
  }
  if (downTrend) {
    const pulled = hi >= m - 0.35 * a && hi <= m + 0.6 * a;
    const engulf = last.close < last.open && prev.close > prev.open && last.close <= prev.open && last.open >= prev.close;
    const pin = last.close < last.open && (last.high - Math.max(last.open, last.close)) >= 0.35 * range;
    if (pulled && (engulf || pin) && last.close < f)
      return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: m, stop: hi + 0.15 * a, reason: "M1 pullback rejection SELL with M5 trend" };
  }
  return null;
}

export function detectScalp(c1: Candle[]): SetupCandidate | null {
  if (c1.length < 20) return null;
  const close = c1.map((c) => c.close), e5 = ema(close, 5), e13 = ema(close, 13), atr = atrSeries(c1, 14);
  const i = c1.length - 1, last = c1[i], f = e5[i], m = e13[i], m3 = e13[i - 3], a = atr[i];
  if (f == null || m == null || m3 == null || a == null || !(a > 0)) return null;
  const body = last.close - last.open;
  if (f > m && m >= m3 && body > 0 && last.close > f) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: m, reason: "M1 EMA5/13 momentum BUY" };
  if (f < m && m <= m3 && body < 0 && last.close < f) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: m, reason: "M1 EMA5/13 momentum SELL" };
  return null;
}

export function detectMomentum(c1: Candle[]): SetupCandidate | null {
  if (c1.length < 16) return null;
  const atr = atrSeries(c1, 14);
  const i = c1.length - 1, last = c1[i], a = atr[i];
  if (a == null || !(a > 0)) return null;
  const recent = c1.slice(-5);
  const up = recent.filter((c) => c.close > c.open).length;
  const down = recent.filter((c) => c.close < c.open).length;
  const drift = last.close - c1[i - 4].close;
  if (up >= 3 && drift > 0.15 * a) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: last.close, reason: "5-bar bullish drift BUY" };
  if (down >= 3 && drift < -0.15 * a) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: last.close, reason: "5-bar bearish drift SELL" };
  return null;
}

export function htfBias(c5: Candle[]): "buy" | "sell" | null {
  if (c5.length < 25) return null;
  const closes = c5.map((c) => c.close), e20 = ema(closes, 20), e50 = ema(closes, 50);
  const i = c5.length - 1, fast = e20[i], slow = e50[i] ?? fast, prevFast = e20[i - 3];
  if (fast == null || slow == null || prevFast == null) return null;
  const recent = c5.slice(-12);
  const mid = Math.floor(recent.length / 2);
  const firstHalf = recent.slice(0, mid), secondHalf = recent.slice(mid);
  const hh = Math.max(...secondHalf.map((c) => c.high)) > Math.max(...firstHalf.map((c) => c.high));
  const hl = Math.min(...secondHalf.map((c) => c.low)) >= Math.min(...firstHalf.map((c) => c.low));
  const lh = Math.max(...secondHalf.map((c) => c.high)) < Math.max(...firstHalf.map((c) => c.high));
  const ll = Math.min(...secondHalf.map((c) => c.low)) < Math.min(...firstHalf.map((c) => c.low));
  if (c5[i].close > fast && fast >= slow && fast > prevFast && (hh || hl)) return "buy";
  if (c5[i].close < fast && fast <= slow && fast < prevFast && (lh || ll)) return "sell";
  return null;
}

export function detectFvgStructure(c1: Candle[], bias: "buy" | "sell" | null): SetupCandidate | null {
  if (c1.length < 30) return null;
  const i = c1.length - 1, last = c1[i], a = atrSeries(c1, 14)[i];
  const e9 = ema(c1.map((c) => c.close), 9)[i];
  if (a == null || !(a > 0) || e9 == null) return null;
  for (let k = i - 1; k >= Math.max(2, i - 6); k--) {
    const left = c1[k - 2], right = c1[k];
    const bullGap = right.low - left.high;
    const bearGap = left.low - right.high;
    if (bullGap >= 0.15 * a && (bias === null || bias === "buy") && last.close > right.low && last.close > e9 - 0.3 * a) {
      const stop = Math.min(left.high, c1[k - 1].low) - 0.15 * a;
      return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: e9, stop, reason: "Bullish FVG imbalance continuation BUY" };
    }
    if (bearGap >= 0.15 * a && (bias === null || bias === "sell") && last.close < right.high && last.close < e9 + 0.3 * a) {
      const stop = Math.max(left.low, c1[k - 1].high) + 0.15 * a;
      return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: e9, stop, reason: "Bearish FVG imbalance continuation SELL" };
    }
  }
  return null;
}

export function detectTrendSide(c1: Candle[], bias: "buy" | "sell" | null): SetupCandidate | null {
  if (c1.length < 25) return null;
  const closes = c1.map((c) => c.close), e9 = ema(closes, 9), e21 = ema(closes, 21), a = atrSeries(c1, 14)[c1.length - 1];
  const i = c1.length - 1, last = c1[i], f = e9[i], m = e21[i];
  if (f == null || m == null || a == null || !(a > 0)) return null;
  const buyOk = f > m && last.close >= m - 0.25 * a && (bias === null || bias === "buy" || Math.abs(f - m) > 0.5 * a);
  const sellOk = f < m && last.close <= m + 0.25 * a && (bias === null || bias === "sell" || Math.abs(f - m) > 0.5 * a);
  if (buyOk) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: m, reason: "M1 EMA9/21 trend continuation BUY" };
  if (sellOk) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: m, reason: "M1 EMA9/21 trend continuation SELL" };
  return null;
}

type Zone = { low: number; high: number; touches: number };

function findZones(candles: Candle[], atr: number): Zone[] {
  if (candles.length < 10 || !atr || atr <= 0) return [];
  const swings: number[] = [];
  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    const isHigh = c.high > candles[i - 1].high && c.high > candles[i - 2].high && c.high > candles[i + 1].high && c.high > candles[i + 2].high;
    const isLow = c.low < candles[i - 1].low && c.low < candles[i - 2].low && c.low < candles[i + 1].low && c.low < candles[i + 2].low;
    if (isHigh) swings.push(c.high);
    if (isLow) swings.push(c.low);
  }
  swings.sort((a, b) => a - b);
  const zones: Zone[] = [];
  const used = new Set<number>();
  for (let i = 0; i < swings.length; i++) {
    if (used.has(i)) continue;
    const band = atr * 0.35;
    const cluster = [swings[i]];
    used.add(i);
    for (let j = i + 1; j < swings.length; j++) {
      if (swings[j] - swings[i] <= band) { cluster.push(swings[j]); used.add(j); }
    }
    if (cluster.length >= 2) zones.push({ low: Math.min(...cluster), high: Math.max(...cluster), touches: cluster.length });
  }
  return zones.sort((a, b) => b.touches - a.touches).slice(0, 6);
}

export function eagleWay(exec: Candle[], htf: Candle[]): SetupCandidate | null {
  if (exec.length < 12) return null;
  const a = atrSeries(exec, 14).at(-1);
  if (!a || !Number.isFinite(a)) return null;
  const last = exec[exec.length - 1];
  const prev = exec[exec.length - 2];
  const bias = htfBias(htf);
  const zones = [...findZones(htf, a * 4), ...findZones(exec, a)].filter((z) => z.touches >= 2);
  if (!zones.length) return null;
  const near = (price: number, z: Zone) => price >= z.low - 0.3 * a && price <= z.high + 0.3 * a;
  const touched = zones.find((z) => near(prev.low, z) || near(prev.high, z) || near(last.low, z) || near(last.high, z));
  if (!touched) return null;
  const respectBuy = last.close > touched.high && last.close > last.open && (bias === null || bias === "buy");
  const respectSell = last.close < touched.low && last.close < last.open && (bias === null || bias === "sell");
  const breakBuy = prev.close <= touched.high && last.close > touched.high && last.close > last.open && (bias === null || bias === "buy");
  const breakSell = prev.close >= touched.low && last.close < touched.low && last.close < last.open && (bias === null || bias === "sell");
  if (respectBuy || breakBuy) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: 0, reason: respectBuy ? "Eagle Way respect BUY" : "Eagle Way break BUY", stop: touched.low };
  if (respectSell || breakSell) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: 0, reason: respectSell ? "Eagle Way respect SELL" : "Eagle Way break SELL", stop: touched.high };
  return null;
}

export function sniperSweep(c1: Candle[]): SetupCandidate | null {
  if (c1.length < 16) return null;
  const i = c1.length - 1, last = c1[i], a = atrSeries(c1, 14)[i];
  if (a == null || !(a > 0)) return null;
  const look = c1.slice(Math.max(0, i - 12), i);
  const recentHigh = Math.max(...look.map((c) => c.high));
  const recentLow = Math.min(...look.map((c) => c.low));
  const sweptLow = last.low < recentLow && last.close > recentLow && last.close > last.open;
  const sweptHigh = last.high > recentHigh && last.close < recentHigh && last.close < last.open;
  if (sweptLow) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: 0, stop: last.low - 0.12 * a, reason: "Sniper sweep of lows, close back inside" };
  if (sweptHigh) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: 0, stop: last.high + 0.12 * a, reason: "Sniper sweep of highs, close back inside" };
  return null;
}

export function psychLevels(price: number): number[] {
  const step = price > 10000 ? 500 : 10;
  const base = Math.round(price / step) * step;
  const out: number[] = [];
  for (let k = -4; k <= 4; k++) out.push(base + k * step);
  return out;
}

export function nextPsych(price: number, side: "buy" | "sell"): number | null {
  const levels = psychLevels(price);
  if (side === "buy") return levels.find((l) => l > price + 0.5) ?? null;
  return [...levels].reverse().find((l) => l < price - 0.5) ?? null;
}

export function psychEntry(c: Candle[]): SetupCandidate | null {
  if (c.length < 6) return null;
  const a = atrSeries(c, 14).at(-1);
  if (!a || !Number.isFinite(a)) return null;
  const last = c[c.length - 1], prev = c[c.length - 2];
  const levels = psychLevels(last.close);
  const band = Math.max(a * 0.35, last.close > 10000 ? 80 : 1.5);
  const level = levels.find((l) => Math.abs(last.low - l) <= band || Math.abs(last.high - l) <= band || Math.abs(prev.close - l) <= band);
  if (level == null) return null;
  const respectBuy = last.low <= level + band && last.close > level && last.close > last.open;
  const respectSell = last.high >= level - band && last.close < level && last.close < last.open;
  const breakBuy = prev.close <= level && last.close > level && last.close > last.open;
  const breakSell = prev.close >= level && last.close < level && last.close < last.open;
  const tgt = (side: "buy" | "sell") => nextPsych(last.close, side) ?? undefined;
  if (respectBuy || breakBuy) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: 0, stop: level - band, target: tgt("buy"), reason: `${respectBuy ? "Psych respect" : "Psych break"} ${level} BUY` };
  if (respectSell || breakSell) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: 0, stop: level + band, target: tgt("sell"), reason: `${respectSell ? "Psych respect" : "Psych break"} ${level} SELL` };
  return null;
}

export function psychContinuation(c: Candle[], side: "buy" | "sell"): number | null {
  if (c.length < 3) return null;
  const last = c[c.length - 1], prev = c[c.length - 2];
  const levels = psychLevels(last.close);
  const broken = levels.find((l) => side === "buy" ? prev.close <= l && last.close > l : prev.close >= l && last.close < l);
  return broken ?? null;
}

export function chooseSignal(c1: Candle[], c5: Candle[], htf: Candle[] = []): SetupCandidate | null {
  const exec = c5.length >= 12 ? c5 : c1;
  const psych = psychEntry(c1.length >= 6 ? c1 : exec);
  if (psych) return psych;
  const eagle = eagleWay(exec, htf.length ? htf : c5);
  const sweep = sniperSweep(c1);
  if (sweep && eagle && eagle.direction === sweep.direction) return { ...sweep, reason: `Sniper · ${eagle.reason}` };
  if (sweep) return sweep;
  if (eagle) return eagle;
  if (c1.length >= 8) {
    const last = c1[c1.length - 1], a = atrSeries(c1, 14).at(-1);
    if (a && a > 0) {
      const recent = c1.slice(-6, -1);
      const hi = Math.max(...recent.map((c) => c.high)), lo = Math.min(...recent.map((c) => c.low));
      if (last.close > last.open && last.low <= lo + 0.15 * a) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: 0, stop: last.low - 0.1 * a, reason: "M1 rejection scalp BUY" };
      if (last.close < last.open && last.high >= hi - 0.15 * a) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: 0, stop: last.high + 0.1 * a, reason: "M1 rejection scalp SELL" };
    }
  }
  return null;
}

function toC(c: TwCandle): Candle { return { timeMs: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close, spread: c.spread ?? 0 }; }

export function getClosedCandles(symbol: string, tf: "1m" | "5m" | "15m" | "1h", limit: number): Promise<Candle[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:candles:${id}:${symbol}:${tf}`, 20_000, () => tw.candles(id, symbol, tf, limit, 7_000).then((rows) => rows.map(toC).sort((a, b) => a.timeMs - b.timeMs)), { timeoutMs: 8_000, staleForMs: 90_000 })
    .then((all) => {
      const span = tf === "1m" ? 60_000 : tf === "5m" ? 300_000 : tf === "15m" ? 900_000 : 3_600_000, now = Date.now();
      return all.filter((c) => Number.isFinite(c.timeMs) && c.timeMs + span <= now - 250).slice(-limit);
    });
}

export function growthLotCap(minLot: number, equity: number, baselineEquity: number | null): number {
  if (!baselineEquity || baselineEquity <= 0 || equity <= baselineEquity) return minLot;
  const ratio = equity / baselineEquity;
  const mult = ratio >= 8 ? 16 : ratio >= 4 ? 8 : ratio >= 2.2 ? 4 : ratio >= 1.35 ? 2 : 1;
  return Number((minLot * mult).toFixed(6));
}

export async function planTrade(base: TickwireBase, side: "buy" | "sell", opts: { atr?: number; forRobot?: boolean; stop?: number } = {}) {
  const s = await safeSettings();
  const m = await getMarketCached(base, 1_500);
  if (!m.symbol || !m.quote || !m.spec) return { ok: false as const, error: m.error || `No price for ${base}.` };
  if (m.quote.marketOpen === false) return { ok: false as const, error: `Market is closed for ${m.symbol}.` };
  if (m.quote.stale) return { ok: false as const, error: `Quote for ${m.symbol} is stale (${m.quote.ageMs ?? "?"}ms old).` };

  const info = await verifyDemoAccountCached(10_000).then((v) => v.info).catch(() => null);
  const equity = info?.equity ?? 0;
  if (!equity || equity <= 0) return { ok: false as const, error: "Account equity unavailable from broker." };

  let atr = opts.atr;
  if (!atr) atr = atrSeries(await getClosedCandles(m.symbol, "1m", 60), 14).at(-1) ?? undefined;
  if (!atr || !Number.isFinite(atr) || atr <= 0) return { ok: false as const, error: "Not enough candle data to size the stop." };

  const spec = m.spec;
  const bid = Number(m.quote.bid), ask = Number(m.quote.ask);
  const spreadPrice = Math.max(0, ask - bid);
  const minDist = Math.max(spec.point * 10, (spec.stopsLevel || 0) * spec.point * 1.5, spreadPrice * 2);
  const entry = side === "buy" ? ask : bid;
  const structural = opts.stop != null && Number.isFinite(opts.stop)
    ? (side === "buy" ? entry - opts.stop : opts.stop - entry)
    : NaN;
  const sd = Number.isFinite(structural) && structural > 0
    ? Math.min(Math.max(structural, minDist), 3 * atr)
    : Math.max(Number(s.slAtrMult || 1.5) * atr, minDist);
  const sl = side === "buy" ? entry - sd : entry + sd;
  const psychTp = nextPsych(entry, side);
  const tpDist = Math.max(sd * Number(s.tpStopMult || 1.5), minDist * 1.5);
  const tp = psychTp != null ? psychTp : (side === "buy" ? entry + tpDist : entry - tpDist);

  const tickValue = m.tickValue;
  if (!tickValue || !spec.tickSize) return { ok: false as const, error: "Broker tick value unavailable; cannot size lot safely." };
  const lossPerLot = (sd / spec.tickSize) * tickValue;
  const riskBudget = equity * (opts.forRobot ? 3 : Number(s.maxBasketRiskPct) || 2) / 100;
  // No 0.15 hard ceiling for robot: broker spec.maxVolume bounds it (checked with free margin in flip sizing).
  const maxCap = opts.forRobot ? spec.maxVolume : Math.min(spec.maxVolume, Number(s.maxLotSize) || spec.minVolume);
  const step = spec.volumeStep || 0.01;
  const dec = Math.max(0, (String(step).split(".")[1] || "").length);
  const floorStep = (v: number) => Math.floor(v / step + 1e-9) * step;

  let lot = opts.forRobot ? (Number(bot.lotSize) || 0.1) : Math.min(floorStep(Math.max(floorStep(riskBudget / lossPerLot), spec.minVolume)), maxCap);
  lot = Math.min(lot, maxCap);
  const minLotRisk = lossPerLot * spec.minVolume;
  const out = {
    symbol: m.symbol, side, entry,
    stopLoss: sl.toFixed(spec.digits), takeProfit: tp.toFixed(spec.digits), currency: info?.currency || "",
    riskBudget: Number(riskBudget.toFixed(2)), minLotRisk: Number(minLotRisk.toFixed(2)), stopDistance: Number(sd.toFixed(spec.digits)),
  };
  if (lot < spec.minVolume - 1e-9) {
    return { ok: false as const, ...out, volume: spec.minVolume.toFixed(dec), error: `Lot ${lot} is below broker minimum ${spec.minVolume}.` };
  }
  return {
    ok: true as const, ...out, volume: lot.toFixed(dec), risk: Number((lossPerLot * lot).toFixed(2)),
    prefetched: m.rawPrice ? { price: m.rawPrice, spec, at: Date.now() } : undefined,
  };
}

export function shouldEarlyProfitClose(ageMs: number, netProfit: number, timeExitMinutes: number): boolean {
  if (netProfit <= 0) return false;
  if (ageMs >= timeExitMinutes * 60_000) return true;
  return ageMs >= 90_000 && netProfit > 0;
}

// ---- Flip tick loop and startup ----


let tickBusy = false;

export async function tick() {
  if (!bot.running || !tickwireConfigured()) return;
  if (tickBusy) return;
  tickBusy = true;
  bot.lastTickAt = new Date(new Date().toISOString()).toISOString();
  try {
    const v = await verifyTradingAccount(bot.liveEnabled).catch(() => null);
    if (!v || !v.ok || !v.info) {
      const msg = v?.reasons?.[0] || "Broker demo verification delayed";
      const shown = `Account check: ${msg.slice(0, 90)}`;
      bot.phase = shown;
      for (const b of bot.symbols) bot.status[b] = shown;
      addBotLog({ kind: "skip", text: `Account check: ${msg.slice(0, 140)}` });
      return;
    }
    const today = johannesburgDayKey();
    if (bot.dayKey !== today) {
      bot.dayKey = today;
      bot.dayStartEquity = Number(v.info.equity) || 0;
      if (bot.dailyLossAmount > 0 && bot.dayStartEquity > 0) bot.lossBaselineEquity = bot.dayStartEquity;
      if (bot.phase === DAILY_LOSS_REACHED) bot.phase = "Scanning";
      void persist();
    }
    const accountKey = `${v.info.login}@${v.info.server}`;
    if (bot.accountKey !== accountKey) {
      if (bot.accountKey) {
        // Account identity changed while process stayed alive: wipe baseline/locks/target memory.
        clearTwAccountCaches();
        resetFlipBotRuntime();
        bot.targetHit = false; bot.targetBase = 0;
        addBotLog({ kind: "info", text: `Broker account changed to #${v.info.login} (${v.info.server}); baseline and session state reset.` });
      }
      bot.accountKey = accountKey;
      bot.baselineEquity = v.info.equity;
    }

    const positions = await tw.positions(tickwireConfig().accountId, 5_000).catch(() => []);
    bot.floatingProfit = computeFloatingProfit(positions);
    void refreshAiAvailability();
    await runCoynTick({
      symbols: bot.symbols,
      lotSize: Number(bot.lotSize) || 0.01,
      autoLot: bot.autoLot,
      orders: bot.orders,
      balance: Number(v.info.balance) || Number(v.info.equity) || 0,
      baselineBalance: bot.baselineEquity || Number(v.info.balance) || 0,
      baselineEquity: bot.baselineEquity || Number(v.info.equity) || 0,
      lastAutoLot: bot.autoLotLast,
      pairStrategies: bot.pairStrategies,
      multiOrder: false,
      risk: {
        maxOpenLots: bot.maxOpenLots,
        maxMarginUsagePct: 0,
        maxPositions: 8,
        maxDailyLossPct: 0,
        liveEnabled: false,
        emergencyStop: bot.emergencyStop,
      },
      dayStartEquity: bot.dayStartEquity || Number(v.info.equity) || 0,
      equity: Number(v.info.equity) || 0,
      margin: Number(v.info.margin) || 0,
      dailyLossAmount: bot.dailyLossAmount,
      maxSymbols: bot.maxSymbols || 4,
      lossBaselineEquity: bot.lossBaselineEquity || bot.dayStartEquity || Number(v.info.equity) || 0,
      profitTarget: bot.target,
      profitBaseline: bot.targetBase || 0,
      floatingProfit: bot.floatingProfit,
      isDemo: v.isDemo,
      onAutoLot: (lot) => { bot.autoLotLast = lot; },
      onStatus: (base, status) => {
        bot.status[base] = status;
      },
      onPhase: (phase) => {
        bot.phase = phase;
      },
      onLog: (e) => addBotLog(e),
    });
    bot.lastScanAt = lastCoynScanAt();

    if (bot.target > 0 && !bot.targetHit) {
      const since = (Number(v.info.equity) || 0) - (bot.targetBase || 0);
      if (bot.targetBase > 0 && since >= bot.target) {
        bot.targetHit = true;
        bot.phase = "Profit target reached - set a new amount to continue";
        addBotLog({ kind: "info", text: "Profit target reached - set a new amount to continue" });
        void persist();
      }
    }
  } catch (e) {
    addBotLog({ kind: "error", text: `Loop error (retrying next tick): ${(e instanceof Error ? e.message : "error").slice(0, 140)}` });
  } finally {
    tickBusy = false;
  }
}

let started = false;
export function startTickwireBotLoop() {
  if (started) return;
  started = true;
  clearTwAccountCaches();
  const curFp = tickwireAccountFingerprint();
  bot.accountFp = curFp;
  void getKv<Record<string, unknown>>("tw_bot").then((v) => {
    const cfgDiag = configDiagnostics();
    if (cfgDiag.errors.length) {
      bot.running = false;
      addBotLog({ kind: "skip", text: `Configuration check: ${cfgDiag.errors.join(" ")}` });
    }
    if (v && typeof v === "object") {
      const sameAccount = v.accountFp === curFp;
      if (sameAccount) {
        bot.dailyLossAmount = typeof v.dailyLossAmount === "number" ? v.dailyLossAmount : 0;
        bot.maxSymbols = typeof v.maxSymbols === "number" && v.maxSymbols >= 1 && v.maxSymbols <= 4 ? v.maxSymbols : 4;
        bot.lossBaselineEquity = typeof v.lossBaselineEquity === "number" ? v.lossBaselineEquity : 0;
        bot.dayKey = typeof v.dayKey === "string" ? v.dayKey : bot.dayKey;
        bot.dayStartEquity = typeof v.dayStartEquity === "number" ? v.dayStartEquity : bot.dayStartEquity;
        bot.target = typeof v.target === "number" ? v.target : bot.target;
        bot.targetBase = typeof v.targetBase === "number" ? v.targetBase : 0;
        bot.maxOpenLots = 0;
      }
      if (v.running === true && sameAccount && !cfgDiag.errors.length) {
        bot.running = true;
        bot.symbols = Array.isArray(v.symbols) ? (v.symbols.filter((x): x is TickwireBase => (SELECTABLE_PAIRS as readonly string[]).includes(String(x))) as TickwireBase[]) : bot.symbols;
        if (!bot.symbols.length) bot.symbols = [...DEFAULT_WATCH_PAIRS] as unknown as TickwireBase[];
        // keep empty if user has not chosen any
        bot.useAi = v.useAi !== false;
        bot.mode = v.mode === "hft" ? "hft" : "scalp";
        bot.lotSize = typeof v.lotSize === "string" && Number(v.lotSize) > 0 ? v.lotSize : "0.10";
        bot.autoLot = v.autoLot === true;
        bot.orders = 1;
        bot.startedAt = typeof v.startedAt === "string" ? v.startedAt : new Date().toISOString();
        bot.target = typeof v.target === "number" ? v.target : 0;
        bot.targetBase = typeof v.targetBase === "number" ? v.targetBase : 0;
        bot.dailyLossAmount = typeof v.dailyLossAmount === "number" ? v.dailyLossAmount : 0;
        bot.maxSymbols = typeof v.maxSymbols === "number" && v.maxSymbols >= 1 && v.maxSymbols <= 4 ? v.maxSymbols : 4;
        bot.lossBaselineEquity = typeof v.lossBaselineEquity === "number" ? v.lossBaselineEquity : 0;
        bot.dayKey = typeof v.dayKey === "string" ? v.dayKey : bot.dayKey;
        bot.dayStartEquity = typeof v.dayStartEquity === "number" ? v.dayStartEquity : bot.dayStartEquity;
        bot.maxOpenLots = 0;
        addBotLog({ kind: "info", text: "Resumed running robot after restart on the same account; reconciling with broker positions and orders." });
      } else {
        // Never resume a saved robot onto a different account (or legacy un-fingerprinted state).
        bot.running = false;
        void setKv("tw_bot", { running: false, symbols: bot.symbols, useAi: bot.useAi, mode: bot.mode, startedAt: null, target: 0, lotSize: "0.01", orders: 1, accountFp: curFp });
        if (v.running || v.accountFp) addBotLog({ kind: "info", text: "Account configuration changed (or first run after upgrade) — old saved robot state was cleared and left stopped. Press Start to run on this account." });
      }
    }
    (globalThis as { __bzArm?: () => void }).__bzArm?.();
  }).catch(() => undefined);

  let tickTimer: ReturnType<typeof setInterval> | null = null;
  const arm = () => {
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(() => { void tick().catch(() => undefined); }, 2_000);
    tickTimer.unref?.();
  };
  arm();
  (globalThis as { __bzArm?: () => void }).__bzArm = arm;
  const watchdog = setInterval(() => {
    if (!bot.running || !bot.lastTickAt) return;
    const age = Date.now() - Date.parse(bot.lastTickAt);
    if (Number.isFinite(age) && age > 15_000) {
      arm();
      void tick().catch(() => undefined);
    }
  }, 5_000);
  watchdog.unref?.();
}

function parsePairStrategies(raw: unknown, symbols: string[]): Record<string, StrategyId[]> {
  const out: Record<string, StrategyId[]> = {};
  const src = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  for (const sym of symbols) {
    const list = Array.isArray(src[sym]) ? src[sym] : [...STRATEGY_IDS];
    const clean = list.map((x) => String(x)).filter((x): x is StrategyId => (STRATEGY_IDS as readonly string[]).includes(x));
    out[sym] = clean.length ? clean : [...STRATEGY_IDS];
  }
  return out;
}

export async function emergencyShutdown(closePositions = false) {
  bot.emergencyStop = true;
  bot.running = false;
  resetCoynRuntime();
  try {
    await Promise.race([
      cancelAllBotPendingOrders(),
      new Promise((resolve) => setTimeout(resolve, 12_000)),
    ]);
  } catch { /* next start reconciles */ }
  let closed = 0;
  if (closePositions) {
    const result = await closeAllDeskPositions();
    closed = result.closed;
  }
  addBotLog({
    kind: "info",
    text: closePositions
      ? `Emergency shutdown. Robot stopped. Pending signals cancelled. Closed ${closed} open trade(s).`
      : "Emergency shutdown. Robot stopped. Pending signals cancelled. Open trades keep their stop loss.",
  });
  void persist();
  return { ok: true as const, closed, bot: publicBot() };
}

export async function closeAllDeskPositions(): Promise<{ closed: number; failed: number }> {
  const positions = await tw.positions(tickwireConfig().accountId, 6_000).catch(() => [] as TwPosition[]);
  const results = await Promise.all(positions.map((p, i) => closeTickwirePosition(String(p.id), `close-all-${p.id}-${Date.now()}-${i}`).catch(() => null)));
  return { closed: results.filter((r) => r?.ok).length, failed: results.filter((r) => !r?.ok).length };
}

export function positionStrategy(id: string): string | null {
  return strategyForPosition(id);
}

export function positionGrade(id: string, comment?: string | null): string | null {
  return gradeForPosition(id, comment);
}

export async function breakEvenAll() {
  const result = await applyBreakEvenAll();
  addBotLog({
    kind: "info",
    text: `Break even: moved ${result.moved.length}. ${result.moved.join("; ") || "none"}${result.skipped.length ? ` Skipped: ${result.skipped.map((s) => `${s.symbol} #${s.id} (${s.reason})`).join("; ")}` : ""}`,
  });
  return result;
}

export async function resetSession() {
  const at = new Date().toISOString();
  bot.log = [];
  bot.baselineEquity = null;
  bot.targetHit = false;
  let seen: string[] = [];
  try {
    const deals = await getTodayDealsCached(0);
    seen = deals.map((d) => String(d.id)).filter(Boolean);
  } catch { /* still stamp the time */ }
  await setKv("tw_session", { accountFp: tickwireAccountFingerprint(), at, seenIds: seen }).catch(() => undefined);
  addBotLog({ kind: "info", text: "Session reset. Trades, P&L and win rate are zero until new trades after this reset." });
  void persist();
  return { ok: true as const, sessionStartedAt: at, ignoredDeals: seen.length };
}

export async function getSession(): Promise<{ at: string; seenIds: string[] } | null> {
  const v = await getKv<{ accountFp?: string; at: string; seenIds?: string[] } | string>("tw_session").catch(() => null);
  if (!v) return null;
  if (typeof v === "string") return { at: v, seenIds: [] };
  // Session reset belongs to the account it was created on; never filter a different account's deals.
  if (v.accountFp && v.accountFp !== tickwireAccountFingerprint()) return null;
  return { at: v.at, seenIds: v.seenIds || [] };
}
