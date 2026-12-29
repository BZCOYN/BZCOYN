/**
 * BZCOYN Eagle Way scalping robot on Tickwire (verified MT5 demo account only).
 * - Deterministic code only in the order path: D1/H4/H1 zones + bias, M15/M5 rectangle map, M1 close confirmation.
 * - ONE risk-sized position per symbol, sequential order sends, hard lot ceiling (default 0.01 lot), SL+TP mandatory.
 * - High-impact USD news guard, daily trade cap, latched daily loss lock (Johannesburg midnight reset).
 * - Manages ONLY bot-owned positions (comment BZCOYN 1.0 / legacy bzcoyn-bot). Manual trades are never modified or closed.
 * - Stopping the robot halts new entries; already-open bot scalps keep SL/TP protection and trailing until closed.
 */
import { atrSeries, groupM5, type Candle } from "./indicators";
import {
  buildZoneMap, computeHtfBias, evaluateEagleSignal, evaluateScalpDayLock, evaluateScalpExit,
  johannesburgDayKey, planEagleLevels, sizeScalpPosition, shouldEarlyProfitClose,
  type EagleSignal, type EagleSignalDraft, type HtfBias, type ScalpDayLock, type Zone,
} from "./eagleScalp";
import { getKv, setKv, logAudit } from "./store";
import { tw, tickwireConfig, tickwireConfigured, baseOfBrokerSymbol, type TwTimeframe, type TickwireBase, type TwCandle, type TwPosition } from "./tickwire";
import {
  closeTickwirePosition, getMarketCached, getPositionsCached, getSpecCached, getTodayDealsCached,
  modifyTickwirePosition, placeTickwireOrder, safeSettings, verifyDemoAccountCached,
} from "./tickwireTrading";
import { DEMO_BOT_LIMITS, EAGLE_ROBOT_BASES, ORDER_COMMENT, LEGACY_BOT_COMMENTS, isBrokerSessionOpen } from "./config";
import { cachedLoad, invalidateCache } from "./cache";
import { commitDayLock, hydrateDayLock, scalpDayLockState } from "./scalpRisk";

export { shouldEarlyProfitClose };
export type { EagleSignal };

export const BOT_COMMENT = ORDER_COMMENT;
const isBotComment = (c?: string | null) => c === BOT_COMMENT || LEGACY_BOT_COMMENTS.includes(c || "");

/** Only positions opened by BZCOYN's robot are auto-managed — never the user's manual trades. */
export function isBotManagedPosition(p: Pick<TwPosition, "symbol" | "comment">): boolean {
  return isBotComment(p.comment) && baseOfBrokerSymbol(p.symbol) !== null;
}

const TICK_MS = 5_000;
const SCAN_INTERVAL_MS = 8_000;
const SCAN_BASES: TickwireBase[] = [...EAGLE_ROBOT_BASES];

const TF_SPAN_MS: Record<TwTimeframe, number> = {
  "1m": 60_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000,
};
const TF_CACHE_MS: Record<TwTimeframe, number> = {
  "1m": 20_000, "5m": 40_000, "15m": 60_000, "30m": 90_000, "1h": 180_000, "4h": 300_000, "1d": 600_000,
};

export interface ZoneBrief { low: number; high: number; touches: number; timeframe: string; confluence: string[] }
export interface PairDiagnostic {
  bias: HtfBias;
  note: string;
  atrM5: number | null;
  zoneCount: number;
  support: ZoneBrief | null;
  resistance: ZoneBrief | null;
  topZones: ZoneBrief[];
  updatedAt: string;
}

export interface BotLog { at: string; symbol?: string; text: string; kind: "info" | "trade" | "skip" | "error" }
type Attempt = { candle: number; count: number; lastAt: number };

export const bot = {
  running: false,
  symbols: ["XAUUSD", "BTCUSD"] as TickwireBase[],
  useAi: false, // always false — LLMs never approve, veto or size orders
  startedAt: null as string | null,
  lastTickAt: null as string | null,
  status: {} as Record<string, string>,
  lastCandle: {} as Record<string, number>,
  log: [] as BotLog[],
  busy: false,
  target: 0,
  baselineEquity: null as number | null,
  targetHit: false,
  attempts: {} as Record<string, Attempt>,
  floatingProfit: 0,
  lastSkipNote: {} as Record<string, string>,
  diagnostics: {} as Record<string, PairDiagnostic>,
  cooldownUntil: {} as Record<string, number>,
  lastScanAt: {} as Record<string, number>,
};

function addLog(e: Omit<BotLog, "at">) {
  bot.log.unshift({ at: new Date().toISOString(), ...e });
  if (bot.log.length > 50) bot.log.length = 50;
}

function persist() {
  return setKv("tw_bot", { running: bot.running, symbols: bot.symbols, useAi: false, startedAt: bot.startedAt, target: bot.target });
}

export function computeFloatingProfit(positions: Pick<TwPosition, "profit" | "swap" | "commission">[]): number {
  return positions.reduce((sum, p) => sum + (Number(p.profit) || 0) + (Number(p.swap) || 0) + (Number(p.commission) || 0), 0);
}

export function publicBot() {
  const lock = scalpDayLockState.current;
  return {
    running: bot.running,
    symbols: bot.symbols,
    useAi: false,
    startedAt: bot.startedAt,
    lastTickAt: bot.lastTickAt,
    status: bot.status,
    log: bot.log.slice(0, 25),
    target: bot.target,
    targetHit: Boolean(bot.targetHit || (lock?.date === johannesburgDayKey() && lock.targetLocked)),
    floatingProfit: Number(bot.floatingProfit.toFixed(2)),
    dayLock: lock ? { date: lock.date, lossLocked: lock.lossLocked, targetLocked: lock.targetLocked, reason: lock.reason } : null,
    diagnostics: bot.diagnostics,
    rules: {
      strategy: "Eagle Way scalping",
      execution: "M5 zones + M1 close confirmation (D1/H4/H1 map)",
      lotCap: DEMO_BOT_LIMITS.maxLotSize,
      riskPerTradePct: DEMO_BOT_LIMITS.riskPerTradePct,
      maxPositions: DEMO_BOT_LIMITS.maxPositions,
      maxPerSymbol: DEMO_BOT_LIMITS.maxPerSymbol,
      dailyLossPct: DEMO_BOT_LIMITS.dailyLossPct,
      maxDailyTrades: DEMO_BOT_LIMITS.maxDailyTrades,
      maxHoldMinutes: DEMO_BOT_LIMITS.maxHoldMinutes,
      newsGuard: "High-impact USD/JPY news blackout (30m before – 15m after)",
    },
  };
}

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(label)), ms)),
  ]);
}

/** Closed candles only (broker spread points converted to price units). Cached + SWR so 5s ticks never spam bridge. */
export function getClosedCandles(symbol: string, tf: TwTimeframe, limit: number): Promise<Candle[]> {
  const id = tickwireConfig().accountId;
  const ttl = TF_CACHE_MS[tf];
  return cachedLoad(`tw:candles:${symbol}:${tf}:${limit}`, ttl, async () => {
    const [rows, spec] = await Promise.all([
      tw.candles(id, symbol, tf, limit, 7_500),
      getSpecCached(symbol).catch(() => null),
    ]);
    const point = spec?.point && spec.point > 0 ? spec.point : 0.01;
    const all = rows.map((c: TwCandle) => ({
      timeMs: Date.parse(c.time), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close),
      spread: Math.max(0, Number(c.spread || 0)) * point,
    })).sort((a, b) => a.timeMs - b.timeMs);
    return all;
  }, { timeoutMs: 9_000, staleForMs: ttl * 4, swr: true })
    .then((all) => {
      const span = TF_SPAN_MS[tf], now = Date.now();
      return all.filter((c) => Number.isFinite(c.timeMs) && c.timeMs + span <= now - 500).slice(-limit);
    });
}

async function computeTodayRealized(): Promise<number | null> {
  try {
    const deals = await getTodayDealsCached(15_000);
    return deals.reduce((sum, d) => (d.type === "DEAL_TYPE_BUY" || d.type === "DEAL_TYPE_SELL")
      ? sum + (d.profit || 0) + (d.commission || 0) + (d.swap || 0) : sum, 0);
  } catch {
    return null;
  }
}

async function refreshDayLockFromBroker(target = bot.target) {
  await hydrateDayLock();
  const v = await verifyDemoAccountCached(10_000).catch(() => null);
  const info = v?.info || null;
  const positions = await getPositionsCached(2_500).catch(() => [] as TwPosition[]);
  const botPositions = positions.filter(isBotManagedPosition);
  const botFloating = computeFloatingProfit(botPositions);
  const realized = await computeTodayRealized();
  const equity = info?.equity ?? null;
  const dayStartEquity = info && realized != null ? Math.max(1, info.balance - realized) : (bot.baselineEquity ?? null);
  const todayNet = realized != null ? realized + botFloating : null;
  const next = evaluateScalpDayLock({
    startEquity: dayStartEquity, equity, target, todayNet,
    dailyLossPct: DEMO_BOT_LIMITS.dailyLossPct, existing: scalpDayLockState.current,
  });
  const changed = JSON.stringify(next) !== JSON.stringify(scalpDayLockState.current);
  if (changed) commitDayLock(next);
  bot.targetHit = next.targetLocked;
  return next;
}

export async function startBot(symbols: TickwireBase[], _useAi = false, target = 0) {
  const cleanSymbols = [...new Set(symbols)].filter((x): x is TickwireBase => (EAGLE_ROBOT_BASES as readonly string[]).includes(x));
  if (!cleanSymbols.length) return { ok: false as const, error: "Pick at least one Eagle Way pair: XAUUSD, BTCUSD or USDJPY." };
  try {
    const v = await withTimeout(verifyDemoAccountCached(10_000), 9_000, "Broker verification timed out. Press Start to retry.");
    if (!v.ok) return { ok: false as const, error: `Cannot start: ${v.reasons.join(" ")}` };
    const lock = await refreshDayLockFromBroker(Number(target) > 0 ? Number(target) : bot.target);
    if (lock.lossLocked) return { ok: false as const, error: lock.reason || "Daily loss lock is active until Johannesburg midnight." };
    if (lock.targetLocked) {
      const newTarget = Number(target) || 0;
      // Allow starting again only if the user raised the target above today's reached net.
      const realized = await computeTodayRealized();
      const todayNet = (realized ?? 0) + computeFloatingProfit((await getPositionsCached(2_500).catch(() => [])).filter(isBotManagedPosition));
      if (newTarget > todayNet) {
        commitDayLock({ ...lock, targetLocked: false, reason: null });
      } else {
        return { ok: false as const, error: "Daily target was already reached today. Set a higher target or wait for tomorrow." };
      }
    }
    const wasRunning = bot.running;
    if (!wasRunning || !bot.baselineEquity) bot.baselineEquity = v.info?.equity ?? null;
    bot.symbols = cleanSymbols;
    bot.useAi = false;
    bot.running = true;
    bot.startedAt = bot.startedAt && wasRunning ? bot.startedAt : new Date().toISOString();
    bot.target = Number.isFinite(Number(target)) && Number(target) > 0 ? Number(target) : bot.target;
    bot.lastCandle = {};
    bot.attempts = {};
    bot.status = {};
    bot.lastSkipNote = {};
    bot.lastScanAt = {};
    addLog({
      kind: "info",
      text: `${wasRunning ? "Scalper settings updated" : "Eagle Way scalper started"} on ${cleanSymbols.join(", ")} · ${DEMO_BOT_LIMITS.maxLotSize} lot cap · 1 per pair · ${DEMO_BOT_LIMITS.riskPerTradePct}% risk budget · ${DEMO_BOT_LIMITS.dailyLossPct}% daily loss lock · AI veto OFF.`,
    });
    void persist();
    void logAudit("admin", "tickwire_bot_start", `${cleanSymbols.join(",")} eagle-scalp`);
    void tick();
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: e instanceof Error ? e.message : "Could not verify broker demo account." };
  }
}

export async function stopBot(reason = "Robot stopped — no new entries. Open bot scalps keep SL/TP and trailing management.") {
  bot.running = false;
  addLog({ kind: "info", text: reason });
  void persist();
  void logAudit("admin", "tickwire_bot_stop", reason);
  return { ok: true as const };
}

export async function updateBotTarget(target: number) {
  bot.target = Number.isFinite(target) && target > 0 ? Number(target) : 0;
  const lock = scalpDayLockState.current;
  if (lock?.targetLocked && bot.target > 0) {
    const realized = (await computeTodayRealized()) ?? 0;
    if (bot.target > realized) commitDayLock({ ...lock, targetLocked: false, reason: null });
  }
  bot.targetHit = Boolean(scalpDayLockState.current?.targetLocked);
  addLog({ kind: "info", text: bot.target > 0 ? `Daily profit target updated to ${bot.target}.` : "Daily profit target cleared." });
  void persist();
  return publicBot();
}

/**
 * Price and size one order from live broker quote. Robot orders use Eagle Way structural SL
 * (never inside the zone) + TP capped by the next rectangle and risk-sized lot (capped at 0.01).
 */
export async function planTrade(
  base: TickwireBase,
  side: "buy" | "sell",
  opts: { atr?: number; forRobot?: boolean; stop?: number; draft?: EagleSignalDraft; zones?: Zone[]; refPrice?: number } = {},
) {
  const s = await safeSettings();
  const m = await getMarketCached(base, 1_500);
  if (!m.symbol || !m.quote || !m.spec) return { ok: false as const, error: m.error || `No price for ${base}.` };
  if (m.quote.marketOpen === false) return { ok: false as const, error: `Market is closed for ${m.symbol}.` };
  if (m.quote.stale) return { ok: false as const, error: `Quote for ${m.symbol} is stale (${m.quote.ageMs ?? "?"}ms old).` };

  const info = await verifyDemoAccountCached(10_000).then((v) => v.info).catch(() => null);
  const equity = info?.equity ?? 0;
  if (!equity || equity <= 0) return { ok: false as const, error: "Account equity unavailable from broker." };

  const spec = m.spec;
  const bid = Number(m.quote.bid), ask = Number(m.quote.ask);
  const spreadPrice = Math.max(0, ask - bid);
  let atr = opts.atr;
  if (!atr) atr = atrSeries(await getClosedCandles(m.symbol, "1m", 60).catch(() => []), 14).at(-1) ?? undefined;
  if (!atr || !Number.isFinite(atr) || atr <= 0) return { ok: false as const, error: "Not enough candle data to size the stop." };

  const entry = side === "buy" ? ask : bid;
  if (opts.forRobot && opts.refPrice != null && Math.abs(entry - opts.refPrice) > 0.8 * atr) {
    return { ok: false as const, error: `Price moved ${Math.abs(entry - opts.refPrice).toFixed(spec.digits)} away from signal close (chase guard).` };
  }

  // Index prefixes like US100 must never be confused with USDJPY. Symbol floor in price units:
  const symbolFloor = base === "XAUUSD" ? 0.6 : base === "BTCUSD" ? 20 : base === "USDJPY" ? 0.05 : 8;
  let sl: number, tp: number, rewardRatio: number | null = null;

  if (opts.forRobot && opts.draft) {
    const lv = planEagleLevels({
      side, entry, point: spec.point, digits: spec.digits, stopsLevel: spec.stopsLevel, spread: spreadPrice,
      atrM5: atr, draft: opts.draft, zones: opts.zones || [opts.draft.zone],
      tpStopMult: Number(s.tpStopMult) || 1.5, symbolFloor,
    });
    if (!lv.ok) return { ok: false as const, error: lv.error || "Eagle Way level plan rejected." };
    sl = lv.stopLoss; tp = lv.takeProfit; rewardRatio = lv.rewardRatio;
  } else if (opts.forRobot) {
    const sdMin = Math.max(spreadPrice * 4, (spec.stopsLevel || 0) * spec.point * 1.25, symbolFloor, 0.6 * atr);
    let sd = opts.stop != null ? (side === "buy" ? entry - opts.stop : opts.stop - entry) : 1.5 * atr;
    if (!Number.isFinite(sd) || sd <= 0) return { ok: false as const, error: "Structural stop is on the wrong side of price." };
    if (sd > 2.8 * atr) return { ok: false as const, error: `Structural stop ${sd.toFixed(spec.digits)} exceeds 2.8 ATR cap; setup too wide.` };
    sd = Math.max(sd, sdMin);
    sl = Number((side === "buy" ? entry - sd : entry + sd).toFixed(spec.digits));
    const tpDist = Math.abs(entry - sl) * (Number(s.tpStopMult) || 1.5);
    tp = Number((side === "buy" ? entry + tpDist : entry - tpDist).toFixed(spec.digits));
  } else {
    const sdMin = Math.max(spec.point * 10, (spec.stopsLevel || 0) * spec.point * 1.5, spreadPrice * 4);
    const structural = opts.stop != null && Number.isFinite(opts.stop) ? (side === "buy" ? entry - opts.stop : opts.stop - entry) : NaN;
    const sd = Number.isFinite(structural) && structural > 0 ? Math.max(structural, sdMin) : Math.max(Number(s.slAtrMult || 1.5) * atr, sdMin);
    sl = Number((side === "buy" ? entry - sd : entry + sd).toFixed(spec.digits));
    const tpDist = sd * (Number(s.tpStopMult) || 1.5);
    tp = Number((side === "buy" ? entry + tpDist : entry - tpDist).toFixed(spec.digits));
  }

  const tickValue = m.tickValue;
  if (!tickValue || !spec.tickSize) return { ok: false as const, error: "Broker tick value unavailable; cannot size lot safely." };
  const sdFinal = Math.abs(entry - sl);
  const dec = Math.max(0, (String(spec.volumeStep || 0.01).split(".")[1] || "").length);

  let lot: number, risk: number, minLotRisk: number;
  if (opts.forRobot) {
    const lotCap = Math.min(DEMO_BOT_LIMITS.maxLotSize, Number(s.lotSize) > 0 ? Number(s.lotSize) : DEMO_BOT_LIMITS.maxLotSize);
    const sz = sizeScalpPosition({
      equity, minVolume: spec.minVolume, volumeStep: spec.volumeStep || 0.01, maxVolume: spec.maxVolume,
      tickSize: spec.tickSize, tickValue, stopDistance: sdFinal, maxLotCap: lotCap,
      riskPerTradePct: DEMO_BOT_LIMITS.riskPerTradePct, minLotMaxRiskPct: DEMO_BOT_LIMITS.minLotMaxRiskPct,
    });
    if (!sz.ok) {
      return { ok: false as const, symbol: m.symbol, error: sz.error || "Position size rejected by scalp risk budget.", minLotRisk: sz.minLotRisk, riskBudget: sz.riskBudget, stopDistance: sdFinal };
    }
    lot = sz.volume; risk = sz.risk; minLotRisk = sz.minLotRisk;
  } else {
    const riskBudget = equity * (Number(s.maxBasketRiskPct) || 2) / 100;
    const lossPerLot = (sdFinal / spec.tickSize) * tickValue;
    const maxCap = Math.min(spec.maxVolume, Number(s.maxLotSize) || spec.minVolume);
    lot = Math.min(maxCap, Math.floor((riskBudget / lossPerLot) / (spec.volumeStep || 0.01) + 1e-9) * (spec.volumeStep || 0.01));
    lot = Number(lot.toFixed(dec));
    if (lot < spec.minVolume - 1e-9) return { ok: false as const, error: `Risk cap too tight for min lot on ${m.symbol}.` };
    risk = lossPerLot * lot; minLotRisk = lossPerLot * spec.minVolume;
  }

  return {
    ok: true as const, symbol: m.symbol, side, entry,
    stopLoss: sl.toFixed(spec.digits), takeProfit: tp.toFixed(spec.digits), volume: lot.toFixed(dec),
    currency: info?.currency || "", riskBudget: Number((equity * DEMO_BOT_LIMITS.riskPerTradePct / 100).toFixed(2)),
    minLotRisk: Number(minLotRisk.toFixed(2)), stopDistance: Number(sdFinal.toFixed(spec.digits)), risk, rewardRatio,
    prefetched: m.rawPrice ? { price: m.rawPrice, spec, at: Date.now() } : undefined,
  };
}

const protectTried = new Map<string, number>();
const modifyTried = new Map<string, number>();
const closeTried = new Map<string, number>();

async function protectAndManage(id: string, positions: TwPosition[], s: Awaited<ReturnType<typeof safeSettings>>, now: number) {
  const botPositions = positions.filter(isBotManagedPosition);
  for (const p of botPositions) {
    const b = baseOfBrokerSymbol(p.symbol)!;
    if (!isBrokerSessionOpen(b)) continue;
    const isSell = p.type.endsWith("SELL");
    const net = (Number(p.profit) || 0) + (Number(p.swap) || 0) + (Number(p.commission) || 0);
    const openedMs = Date.parse(p.time);
    const ageMs = Number.isFinite(openedMs) ? now - openedMs : 0;
    const hasSl = p.stopLoss != null && p.stopLoss > 0, hasTp = p.takeProfit != null && p.takeProfit > 0;

    // 1) Repair missing SL/TP on bot positions quickly (checked once a minute per position).
    if ((!hasSl || !hasTp) && now - (protectTried.get(p.id) || 0) >= 60_000) {
      protectTried.set(p.id, now);
      try {
        const [spec, price] = await Promise.all([getSpecCached(p.symbol), tw.price(id, p.symbol, 5_000)]);
        const c1 = await getClosedCandles(p.symbol, "1m", 50).catch(() => [] as Candle[]);
        const atr = atrSeries(c1, 14).at(-1);
        if (atr && Number.isFinite(atr)) {
          const sd = Math.max(Number(s.slAtrMult || 1.5) * atr, spec.point * 10, (spec.stopsLevel || 0) * spec.point * 1.3, (price.ask - price.bid) * 3.5);
          const slv = hasSl ? p.stopLoss! : Number((isSell ? price.ask + sd : price.bid - sd).toFixed(spec.digits));
          const tpv = hasTp ? p.takeProfit! : Number((isSell ? price.ask - sd * (Number(s.tpStopMult) || 1.5) : price.bid + sd * (Number(s.tpStopMult) || 1.5)).toFixed(spec.digits));
          const r = await modifyTickwirePosition(p.id, slv, tpv, `bot-protect-${p.id}-${Math.floor(now / 60_000)}`);
          if (r.ok) addLog({ kind: "trade", symbol: p.symbol, text: `Restored missing SL/TP on bot ${isSell ? "SELL" : "BUY"} ${p.volume}.` });
        }
      } catch { /* retry next window */ }
    }

    // 2) R-based scalp exit / trail (evaluated every 15s per position).
    if (ageMs < 15_000 || now - (modifyTried.get(p.id) || 0) < 15_000) continue;
    try {
      const [spec, price, c1] = await Promise.all([
        getSpecCached(p.symbol), tw.price(id, p.symbol, 4_500),
        getClosedCandles(p.symbol, "1m", 40).catch(() => [] as Candle[]),
      ]);
      const atrM1 = atrSeries(c1, 14).at(-1) || 0;
      if (!(atrM1 > 0)) continue;
      const currentPrice = isSell ? price.ask : price.bid; // executable close price
      const spread = Math.max(0, price.ask - price.bid);
      const minStopDist = Math.max((spec.stopsLevel || 0) * spec.point * 1.3, spec.point * 12, spread * 3.5);
      const dec = evaluateScalpExit({
        isSell, openPrice: p.openPrice, currentPrice, stopLoss: p.stopLoss ?? null, takeProfit: p.takeProfit ?? null,
        netProfit: net, ageMs, atrM1, spreadPrice: spread, minStopDist, point: spec.point, digits: spec.digits,
        timeExitMinutes: Number(s.timeExitMinutes) > 0 ? Math.min(Number(s.timeExitMinutes), 30) : 20,
        maxHoldMinutes: DEMO_BOT_LIMITS.maxHoldMinutes, tpStopMult: Number(s.tpStopMult) || 1.5,
      });
      modifyTried.set(p.id, now);
      if (dec.action === "close") {
        if (now - (closeTried.get(p.id) || 0) < 45_000) continue;
        closeTried.set(p.id, now);
        const r = await closeTickwirePosition(p.id, `bot-exit-${p.id}-${Math.floor(now / 60_000)}`);
        if (r.ok) addLog({ kind: "trade", symbol: p.symbol, text: `Closed scalp ${isSell ? "SELL" : "BUY"} ${p.volume}: ${dec.reason} (P&L ${net >= 0 ? "+" : ""}${net.toFixed(2)}).` });
      } else if (dec.action === "modify" && dec.stopLoss) {
        const r = await modifyTickwirePosition(p.id, dec.stopLoss, p.takeProfit ?? null, `bot-trail-${p.id}-${Math.floor(now / 15_000)}`).catch((e) => ({ ok: false, message: e instanceof Error ? e.message : "modify failed" }));
        if (r.ok) addLog({ kind: "trade", symbol: p.symbol, text: `SL ${dec.reason} → ${dec.stopLoss} on ${p.volume} ${isSell ? "SELL" : "BUY"}.` });
        else addLog({ kind: "error", symbol: p.symbol, text: `Trail rejected by broker: ${r.message}`.slice(0, 150) });
      }
    } catch { /* transient read — retry next tick */ }
  }
}

export async function tick() {
  if (bot.busy || !tickwireConfigured()) return;
  bot.busy = true;
  try {
    const id = tickwireConfig().accountId;
    const s = await safeSettings();
    const now = Date.now();
    bot.lastTickAt = new Date(now).toISOString();
    await hydrateDayLock();

    const [positions, infoV] = await Promise.all([
      getPositionsCached(2_500),
      verifyDemoAccountCached(15_000).catch(() => null),
    ]);
    if (infoV?.ok && infoV.info && bot.baselineEquity == null) bot.baselineEquity = infoV.info.equity;

    const managedAll = positions.filter((p) => baseOfBrokerSymbol(p.symbol) !== null);
    const botPositions = positions.filter(isBotManagedPosition);
    bot.floatingProfit = computeFloatingProfit(botPositions);

    // Daily target & loss lock evaluation (latched in KV for the Johannesburg trading day).
    if (infoV?.info || scalpDayLockState.current?.lossLocked) {
      const info = infoV?.info;
      const realized = await computeTodayRealized();
      const dayStartEquity = info && realized != null ? Math.max(1, info.balance - realized) : (bot.baselineEquity ?? null);
      const prevLock = scalpDayLockState.current;
      const nextLock = evaluateScalpDayLock({
        startEquity: dayStartEquity, equity: info?.equity ?? null, target: bot.target,
        todayNet: realized != null ? realized + computeFloatingProfit(botPositions) : null,
        dailyLossPct: DEMO_BOT_LIMITS.dailyLossPct, existing: prevLock,
      });
      if (JSON.stringify(nextLock) !== JSON.stringify(prevLock)) commitDayLock(nextLock);
      bot.targetHit = nextLock.targetLocked;
      if (nextLock.lossLocked || nextLock.targetLocked) {
        // Close bot-owned positions on daily lock (never touch manual positions).
        for (const p of botPositions) {
          if (now - (closeTried.get(p.id) || 0) < 45_000) continue;
          closeTried.set(p.id, now);
          await closeTickwirePosition(p.id, `lock-close-${p.id}-${Math.floor(now / 60_000)}`).catch(() => undefined);
        }
        invalidateCache("tw:positions");
        if (bot.running) await stopBot(nextLock.reason || "Daily lock reached — robot stopped until tomorrow.");
        bot.status = { ...bot.status, account: nextLock.lossLocked ? "Daily loss lock" : "Daily target reached" };
        return;
      }
    }

    await protectAndManage(id, positions, s, now);
    if (!bot.running) return;

    // Sequential scan + sequential single-order placement (never parallel order bursts).
    for (const base of SCAN_BASES) {
      const selected = bot.symbols.includes(base);
      if (!selected) { bot.status[base] = "Not selected"; continue; }
      if (!isBrokerSessionOpen(base)) { bot.status[base] = "Market closed"; continue; }
      if (scalpDayLockState.current?.lossLocked || scalpDayLockState.current?.targetLocked) {
        bot.status[base] = scalpDayLockState.current.lossLocked ? "Daily loss lock" : "Target reached";
        continue;
      }
      try {
        const freshPos = await getPositionsCached(1_500).catch(() => positions);
        const m = await getMarketCached(base, 3_000);
        if (!m.symbol || !m.spec || !m.quote) { bot.status[base] = "Pair unavailable"; continue; }
        const openExact = freshPos.filter((p) => p.symbol === m.symbol).length;
        if (m.quote.marketOpen === false) { bot.status[base] = "Market closed"; continue; }
        if (m.quote.stale) { bot.status[base] = "Paused · stale quote"; continue; }
        if (openExact >= 1) { bot.status[base] = "In trade · managing scalp"; continue; }
        if (freshPos.length >= DEMO_BOT_LIMITS.maxPositions) { bot.status[base] = `Position cap (${DEMO_BOT_LIMITS.maxPositions}) reached`; continue; }
        if (now - (bot.lastScanAt[base] || 0) < SCAN_INTERVAL_MS) continue;
        bot.lastScanAt[base] = now;

        const [c1, c5raw, c15, c1h, c4h, c1d] = await Promise.all([
          getClosedCandles(m.symbol, "1m", 90),
          getClosedCandles(m.symbol, "5m", 140).catch(() => [] as Candle[]),
          getClosedCandles(m.symbol, "15m", 120).catch(() => [] as Candle[]),
          getClosedCandles(m.symbol, "1h", 160).catch(() => [] as Candle[]),
          getClosedCandles(m.symbol, "4h", 160).catch(() => [] as Candle[]),
          getClosedCandles(m.symbol, "1d", 160).catch(() => [] as Candle[]),
        ]);
        const c5 = c5raw.length >= 30 ? c5raw : groupM5(c1);
        const zones = buildZoneMap({ d1: c1d, h4: c4h, h1: c1h, m15: c15, m5: c5 }, 10);
        const bias = computeHtfBias(c1d, c4h, c1h);
        const ev = evaluateEagleSignal({
          m1: c1, m5: c5, zones, bias, point: m.spec.point, digits: m.spec.digits,
          spreadPrice: Number(m.quote.ask) - Number(m.quote.bid), stopsLevel: m.spec.stopsLevel,
          tpStopMult: Number(s.tpStopMult) || 1.5,
        });
        const brief = (z: Zone | null): ZoneBrief | null => z ? { low: z.low, high: z.high, touches: z.touches, timeframe: z.timeframe, confluence: z.confluenceTfs } : null;
        bot.diagnostics[base] = {
          bias: ev.bias, note: ev.note, atrM5: ev.atrM5, zoneCount: zones.length,
          support: brief(ev.support), resistance: brief(ev.resistance),
          topZones: zones.slice(0, 4).map((z) => brief(z)!).filter(Boolean), updatedAt: new Date(now).toISOString(),
        };

        if (!ev.signal) {
          bot.status[base] = ev.bias ? `Watching ${ev.bias === "range" ? "zones" : ev.bias} · ${zones.length} zones` : "Watching zones";
          if (bot.lastSkipNote[base] !== ev.note) {
            bot.lastSkipNote[base] = ev.note;
            addLog({ kind: "skip", symbol: m.symbol, text: `${ev.note} [bias ${ev.bias}, ${zones.length} active rectangles]` });
          }
          continue;
        }
        const cand = ev.signal;
        if ((bot.cooldownUntil[base] || 0) > now) {
          bot.status[base] = "Cooldown after last scalp";
          continue;
        }
        if (bot.lastCandle[base] === cand.candleTimeMs) {
          bot.status[base] = "Trigger checked · waiting next M1 close";
          continue;
        }
        // Never enter on a stale confirmation candle (>2.5 min after its open).
        if (now - cand.candleTimeMs > 150_000) {
          bot.lastCandle[base] = cand.candleTimeMs;
          continue;
        }
        const prevAtt = bot.attempts[base];
        const attemptsUsed = prevAtt && prevAtt.candle === cand.candleTimeMs ? prevAtt.count : 0;
        if (attemptsUsed >= 2) { bot.lastCandle[base] = cand.candleTimeMs; bot.status[base] = "Attempt limit on signal"; continue; }
        if (attemptsUsed > 0 && now - (prevAtt?.lastAt || 0) < 20_000) { bot.status[base] = "Order retry cooling down"; continue; }

        const plan = await planTrade(base, cand.direction, { atr: cand.atr, forRobot: true, draft: cand, zones, refPrice: c1[c1.length - 1].close });
        if (!plan.ok) {
          bot.attempts[base] = { candle: cand.candleTimeMs, count: attemptsUsed + 1, lastAt: now };
          const errMsg = String(plan.error || "Trade plan rejected.");
          bot.status[base] = `Plan skipped · ${errMsg.slice(0, 40)}`;
          addLog({ kind: "skip", symbol: m.symbol, text: `Skipped ${cand.direction.toUpperCase()}: ${errMsg}` });
          continue;
        }

        // Signal price freshness guard: one single market order with SL + TP and idempotency key.
        const r = await placeTickwireOrder({
          base, side: cand.direction, volume: plan.volume, stopLoss: plan.stopLoss, takeProfit: plan.takeProfit,
          idempotencyKey: `ew-${base}-${cand.candleTimeMs}`, source: "engine", prefetched: plan.prefetched,
        });
        invalidateCache("tw:positions");
        if (r.ok) {
          bot.lastCandle[base] = cand.candleTimeMs;
          delete bot.attempts[base];
          bot.cooldownUntil[base] = now + 5 * 60_000;
          bot.status[base] = `Opened ${cand.direction.toUpperCase()} ${plan.volume} · SL set`;
          addLog({
            kind: "trade", symbol: m.symbol,
            text: `Opened ${cand.direction.toUpperCase()} ${plan.volume} ${plan.symbol} @ ~${plan.entry.toFixed(m.spec!.digits)} · SL ${plan.stopLoss} · TP ${plan.takeProfit} (risk ${plan.riskBudget} cap, RR ${plan.rewardRatio?.toFixed(2) ?? "—"}). ${cand.reason}`,
          });
        } else {
          bot.status[base] = `Blocked · ${(r.code || "order").slice(0, 24)}`;
          addLog({ kind: r.state === "unknown" ? "error" : "skip", symbol: m.symbol, text: `Order ${r.state === "unknown" ? "OUTCOME UNKNOWN (not retried)" : "not placed"}: ${r.message}` });
          if (r.state === "unknown" || r.code === "RISK_BLOCKED") {
            // Unknown outcome is NEVER resent. Risk-blocked signal waits for a fresh candle.
            bot.lastCandle[base] = cand.candleTimeMs;
            delete bot.attempts[base];
          } else {
            bot.attempts[base] = { candle: cand.candleTimeMs, count: attemptsUsed + 1, lastAt: now };
          }
        }
      } catch (e) {
        bot.status[base] = "Reconnecting feed…";
        addLog({ kind: "error", symbol: base, text: (e instanceof Error ? e.message : "error").slice(0, 160) });
      }
    }
  } catch (e) {
    addLog({ kind: "error", text: (e instanceof Error ? e.message : "error").slice(0, 160) });
  } finally {
    bot.busy = false;
  }
}

let started = false;
export function startTickwireBotLoop() {
  if (started) return;
  started = true;
  void hydrateDayLock();
  getKv<{ running: boolean; symbols: TickwireBase[]; useAi: boolean; startedAt: string | null; target?: number }>("tw_bot").then((v) => {
    if (v?.running) {
      // Restore a running server bot after restart (never auto-start on browser refresh).
      const safeSyms = (v.symbols || []).filter((x): x is TickwireBase => (EAGLE_ROBOT_BASES as readonly string[]).includes(x));
      bot.symbols = safeSyms.length ? safeSyms : bot.symbols;
      bot.useAi = false;
      bot.startedAt = v.startedAt || new Date().toISOString();
      bot.target = v.target || 0;
      if (!scalpDayLockState.current?.lossLocked && !scalpDayLockState.current?.targetLocked) bot.running = true;
      addLog({ kind: "info", text: "Restored Eagle Way robot state after server restart (AI veto off, daily lock verified)." });
    }
  }).catch(() => undefined);
  const t = setInterval(() => void tick(), TICK_MS);
  t.unref?.();
}

export async function resetSession() {
  const at = new Date().toISOString();
  bot.log = [];
  bot.baselineEquity = null;
  bot.targetHit = false;
  bot.lastSkipNote = {};
  bot.attempts = {};
  bot.diagnostics = {};
  let seen: string[] = [];
  try {
    const deals = await getTodayDealsCached(0);
    seen = deals.map((d) => String(d.id)).filter(Boolean);
  } catch { /* still stamp */ }
  await setKv("tw_session", { at, seenIds: seen }).catch(() => undefined);
  // Resetting desk stats never clears a safety loss lock.
  addLog({ kind: "info", text: "Desk stats reset from this moment. Open trades unchanged; daily loss safety lock unchanged." });
  void persist();
  return { ok: true as const, sessionStartedAt: at, ignoredDeals: seen.length };
}

export async function getSession(): Promise<{ at: string; seenIds: string[] } | null> {
  const v = await getKv<{ at: string; seenIds?: string[] } | string>("tw_session").catch(() => null);
  if (!v) {
    const old = await getKv<string>("tw_session_start").catch(() => null);
    return old ? { at: old, seenIds: [] } : null;
  }
  if (typeof v === "string") return { at: v, seenIds: [] };
  return { at: v.at, seenIds: v.seenIds || [] };
}
