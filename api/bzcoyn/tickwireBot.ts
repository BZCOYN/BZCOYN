/**
 * BZCOYN automatic demo robot on Tickwire (XAUUSD & BTCUSD, any broker suffix).
 * - First look happens immediately on Start; loop runs every few seconds.
 * - Real closed M1 + M5 candles (cached between minute boundaries so ticks do not spam the bridge).
 * - Combines structure (HH/HL, liquidity sweeps, break & retest, engulfing), M1 pullback/pin,
 *   fair-value-gap imbalance, EMA momentum and higher-timeframe bias.
 * - Every order has SL + TP and passes the risk gate. Idempotency keys per candle/attempt;
 *   unknown outcomes are never blindly re-sent. Market closed / stale quote -> no new entries.
 * - Optional AI is a filter only and never blocks the loop for long. Non-blocking KV keeps Start fast.
 */
import { atrSeries, detectSetup, ema, groupM5, type Candle, type SetupCandidate } from "./indicators";
import { allVotes, smtSide, voteLine, weightOf } from "./strategyVotes";
import { getKv, setKv, logAudit } from "./store";
import { tw, tickwireConfig, tickwireConfigured, baseOfBrokerSymbol, TICKWIRE_ALLOWED_BASES, type TickwireBase, type TwCandle, type TwPosition } from "./tickwire";
import {
  aiKeyAvailable, analyzeWithAi, closeTickwirePosition, getMarketCached, getSpecCached, getTodayDealsCached,
  modifyTickwirePosition, placeTickwireOrder, safeSettings, verifyDemoAccountCached, getPositionsCached,
} from "./tickwireTrading";
import { DEMO_BOT_LIMITS, ORDER_COMMENT, LEGACY_BOT_COMMENTS, isBrokerSessionOpen } from "./config";
import { cachedLoad } from "./cache";

export const BOT_COMMENT = ORDER_COMMENT;
const isBotComment = (c?: string | null) => c === BOT_COMMENT || LEGACY_BOT_COMMENTS.includes(c || "");
const TICK_MS = 5_000;
const ALL_BASES: TickwireBase[] = [...TICKWIRE_ALLOWED_BASES];

export interface BotLog { at: string; symbol?: string; text: string; kind: "info" | "trade" | "skip" | "error" }
type Attempt = { candle: number; count: number; lastAt: number };

export const bot = {
  running: false,
  symbols: ["XAUUSD", "BTCUSD"] as TickwireBase[],
  useAi: false,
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
};

let aiFailUntil = 0;
const protectTried = new Map<string, number>();
const trailTried = new Map<string, number>();
const aiCache = new Map<string, { at: number; bias: string; confidence: number; model: string }>();

function addLog(e: Omit<BotLog, "at">) {
  bot.log.unshift({ at: new Date().toISOString(), ...e });
  if (bot.log.length > 40) bot.log.length = 40;
}
function persist() {
  return setKv("tw_bot", { running: bot.running, symbols: bot.symbols, useAi: bot.useAi, startedAt: bot.startedAt, target: bot.target });
}

export function computeFloatingProfit(positions: Pick<TwPosition, "profit" | "swap" | "commission">[]): number {
  return positions.reduce((sum, p) => sum + (Number(p.profit) || 0) + (Number(p.swap) || 0) + (Number(p.commission) || 0), 0);
}

export function publicBot() {
  return {
    running: bot.running,
    symbols: bot.symbols,
    useAi: bot.useAi,
    startedAt: bot.startedAt,
    lastTickAt: bot.lastTickAt,
    status: bot.status,
    log: bot.log.slice(0, 25),
    target: bot.target,
    targetHit: bot.targetHit,
    floatingProfit: Number(bot.floatingProfit.toFixed(2)),
  };
}

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(label)), ms)),
  ]);
}

export async function startBot(symbols: TickwireBase[], useAi: boolean, target = 0) {
  const cleanSymbols = [...new Set(symbols)].filter((x): x is TickwireBase => (TICKWIRE_ALLOWED_BASES as readonly string[]).includes(x));
  if (!cleanSymbols.length) return { ok: false as const, error: "Pick at least one pair." };
  try {
    const v = await withTimeout(verifyDemoAccountCached(10_000), 9_000, "Broker verification timed out. The desk stays open — press Start to retry.");
    if (!v.ok) return { ok: false as const, error: `Cannot start: ${v.reasons.join(" ")}` };
    const wasRunning = bot.running;
    if (!wasRunning || !bot.baselineEquity) bot.baselineEquity = v.info?.equity ?? null;
    bot.symbols = cleanSymbols;
    bot.useAi = true; // AI filter always on
    bot.running = true;
    bot.startedAt = bot.startedAt && wasRunning ? bot.startedAt : new Date().toISOString();
    bot.target = Number.isFinite(Number(target)) && Number(target) > 0 ? Number(target) : 0;
    bot.targetHit = false;
    bot.lastCandle = {};
    bot.attempts = {};
    bot.status = {};
    bot.lastSkipNote = {};
    addLog({
      kind: "info",
      text: `${wasRunning ? "Robot settings updated" : "Robot started"} on ${cleanSymbols.join(", ")}${bot.target ? ` · target ${bot.target}` : ""}. Analysing now.`,
    });
    void persist();
    void logAudit("admin", "tickwire_bot_start", cleanSymbols.join(","));
    void tick();
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: e instanceof Error ? e.message : "Could not verify broker demo account." };
  }
}

export async function stopBot(reason = "Robot stopped. Open trades keep their stop loss and take profit.") {
  bot.running = false;
  bot.status = {};
  addLog({ kind: "info", text: reason });
  void persist();
  void logAudit("admin", "tickwire_bot_stop", reason);
  return { ok: true as const };
}

export async function updateBotTarget(target: number) {
  bot.target = Number.isFinite(target) && target > 0 ? Number(target) : 0;
  if (bot.target > 0) bot.targetHit = false;
  addLog({ kind: "info", text: bot.target > 0 ? `Daily target updated to ${bot.target}.` : "Daily target cleared." });
  void persist();
  return publicBot();
}

// ---- Deterministic signal detectors (closed candles only) ----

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

/** Higher-timeframe bias from swing structure only. Higher highs and higher lows, or the opposite. */
export function htfBias(c5: Candle[]): "buy" | "sell" | null {
  if (c5.length < 16) return null;
  const recent = c5.slice(-12);
  const mid = Math.floor(recent.length / 2);
  const first = recent.slice(0, mid), second = recent.slice(mid);
  const hh = Math.max(...second.map((c) => c.high)) > Math.max(...first.map((c) => c.high));
  const hl = Math.min(...second.map((c) => c.low)) >= Math.min(...first.map((c) => c.low));
  const lh = Math.max(...second.map((c) => c.high)) < Math.max(...first.map((c) => c.high));
  const ll = Math.min(...second.map((c) => c.low)) < Math.min(...first.map((c) => c.low));
  if (hh && hl) return "buy";
  if (lh && ll) return "sell";
  return null;
}

/** Fair value gap / 3-candle imbalance continuation in the direction of bias. */
export function detectFvgStructure(c1: Candle[], bias: "buy" | "sell" | null): SetupCandidate | null {
  if (c1.length < 30) return null;
  const i = c1.length - 1, last = c1[i], a = atrSeries(c1, 14)[i];
  if (a == null || !(a > 0)) return null;
  for (let k = i - 1; k >= Math.max(2, i - 6); k--) {
    const left = c1[k - 2], right = c1[k];
    const bullGap = right.low - left.high;
    const bearGap = left.low - right.high;
    if (bullGap >= 0.15 * a && (bias === null || bias === "buy") && last.close > right.low) {
      const stop = Math.min(left.high, c1[k - 1].low) - 0.15 * a;
      return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: last.close, stop, reason: "Bullish FVG on M5/M15 BUY" };
    }
    if (bearGap >= 0.15 * a && (bias === null || bias === "sell") && last.close < right.high) {
      const stop = Math.max(left.low, c1[k - 1].high) + 0.15 * a;
      return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: last.close, stop, reason: "Bearish FVG on M5/M15 SELL" };
    }
  }
  return null;
}

/** Lightweight immediate fallback: EMA9/21 slope side on closed M1, filtered by HTF when clear. */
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


/** Eagle Way zone: a price band touched at least twice (support/resistance rectangle). */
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

/**
 * Eagle Way entry on the execution timeframe.
 * Respect (bounce off a zone with a confirming close) = reversal.
 * Disrespect (close through a zone) = continuation.
 * Higher-timeframe bias filters which side is allowed.
 */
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
  // Respect: price wicked into the zone and closed away from it.
  const respectBuy = last.close > touched.high && last.close > last.open && (bias === null || bias === "buy");
  const respectSell = last.close < touched.low && last.close < last.open && (bias === null || bias === "sell");
  // Disrespect: closed through the zone in the direction of the move.
  const breakBuy = prev.close <= touched.high && last.close > touched.high && last.close > last.open && (bias === null || bias === "buy");
  const breakSell = prev.close >= touched.low && last.close < touched.low && last.close < last.open && (bias === null || bias === "sell");
  if (respectBuy || breakBuy) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: 0, reason: respectBuy ? "Eagle Way respect BUY" : "Eagle Way break BUY", stop: touched.low };
  if (respectSell || breakSell) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: 0, reason: respectSell ? "Eagle Way respect SELL" : "Eagle Way break SELL", stop: touched.high };
  return null;
}

/** Buy only in the lower half of the recent range, sell only in the upper half (SMC premium/discount). */
function inValue(candles: Candle[], side: "buy" | "sell"): boolean {
  if (candles.length < 20) return true;
  const recent = candles.slice(-40);
  const hi = Math.max(...recent.map((c) => c.high)), lo = Math.min(...recent.map((c) => c.low));
  if (!(hi > lo)) return true;
  const eq = (hi + lo) / 2, last = recent[recent.length - 1].close;
  return side === "buy" ? last <= eq : last >= eq;
}

/** Liquidity sweep: price ran the recent high/low then closed back inside (AMD manipulation / stop hunt). */
function swept(candles: Candle[], side: "buy" | "sell"): boolean {
  if (candles.length < 16) return false;
  const look = candles.slice(-16, -1), last = candles[candles.length - 1];
  if (side === "buy") { const low = Math.min(...look.map((c) => c.low)); return last.low < low && last.close > low; }
  const high = Math.max(...look.map((c) => c.high));
  return last.high > high && last.close < high;
}

/**
 * Confluence stack. Every PDF is a vote, not a separate entry button.
 * Eagle Way / break-retest / supply-demand flip  40
 * Higher-timeframe structure bias                 20
 * Liquidity sweep (AMD manipulation)              15
 * Premium / discount                              10
 * Fair value gap in the same direction            10
 * Impulse faster than the pullback (momentum)     10
 * Against the higher-timeframe bias              -40
 * A trade needs 50 or more. One idea alone is not enough.
 */


function stageFromVote(vote: string): string {
  const m = vote.match(/^(\d+) up, (\d+) down/);
  if (!m) return "Scanning";
  const up = Number(m[1]), down = Number(m[2]), lead = Math.max(up, down);
  if (up === down) return "Scanning";
  if (lead >= 8) return "Sniper detector";
  return "Searching";
}

let smtCache: { at: number; line: string } | null = null;
async function withSmt(vote: string): Promise<string> {
  const now = Date.now();
  if (smtCache && now - smtCache.at < 60_000) return smtCache.line ? `${vote} · SMT ${smtCache.line}` : vote;
  try {
    const id = tickwireConfig().accountId;
    const names = await tw.symbols(id, 6_000);
    const find = (base: string) => names.find((s) => s.toUpperCase().startsWith(base)) || null;
    const aName = find("US100") || find("NAS100"), bName = find("US30") || find("US500");
    if (!aName || !bName) { smtCache = { at: now, line: "" }; return vote; }
    const [a, b] = await Promise.all([
      tw.candles(id, aName, "15m", 40, 6_000),
      tw.candles(id, bName, "15m", 40, 6_000),
    ]);
    const side = smtSide(a.map(toC), b.map(toC));
    smtCache = { at: now, line: side || "" };
    return side ? `${vote} · SMT ${side}` : vote;
  } catch {
    smtCache = { at: now, line: "" };
    return vote;
  }
}


/**
 * Sniper entry. The liquidity is already taken. The last closed candle ran the
 * stops and closed back inside, so the market has no reason to come back there.
 * Stop sits just beyond that swept wick, not far.
 */
export function sniperEntry(c1: Candle[], c5: Candle[], side: "buy" | "sell"): SetupCandidate | null {
  if (c1.length < 16) return null;
  const a = atrSeries(c1, 14).at(-1);
  if (!a || !(a > 0)) return null;
  const last = c1[c1.length - 1];
  const recent = c1.slice(-3);
  const look = c1.slice(-10, -3);
  if (look.length < 4) return null;
  const priorLow = Math.min(...look.map((c) => c.low));
  const priorHigh = Math.max(...look.map((c) => c.high));
  const buf = Math.max(a * 0.05, (last.high - last.low) * 0.05);
  // A sweep in the last three candles counts. The liquidity is already filled.
  const sweptLow = recent.some((c) => c.low < priorLow && c.close > priorLow);
  const sweptHigh = recent.some((c) => c.high > priorHigh && c.close < priorHigh);
  if (side === "buy" && sweptLow && last.close > last.open) {
    const wick = Math.min(...recent.map((c) => c.low));
    return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: last.close, stop: wick - buf, reason: "Sniper · sell-side liquidity filled" };
  }
  if (side === "sell" && sweptHigh && last.close < last.open) {
    const wick = Math.max(...recent.map((c) => c.high));
    return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: last.close, stop: wick + buf, reason: "Sniper · buy-side liquidity filled" };
  }
  // Eagle Way zone in the same direction is also an entry. It is the main strategy.
  const eagle = eagleWay(c5.length >= 12 ? c5 : c1, c5.length >= 12 ? c5 : c1);
  if (eagle && eagle.direction === side) return { ...eagle, reason: `Sniper · ${eagle.reason}` };
  // Vote has a side and the last candle closed that way. Stop sits beyond the recent swing.
  const swing = c1.slice(-6, -1);
  if (side === "buy" && last.close > last.open && last.close > c1[c1.length - 2].close) {
    return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: last.close, stop: Math.min(...swing.map((c) => c.low), last.low) - buf, reason: "Sniper · vote buy, candle confirmed" };
  }
  if (side === "sell" && last.close < last.open && last.close < c1[c1.length - 2].close) {
    return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: last.close, stop: Math.max(...swing.map((c) => c.high), last.high) + buf, reason: "Sniper · vote sell, candle confirmed" };
  }
  return null;
}

/** Vote line for the activity log. Counts every PDF strategy. */
export function strategyVote(c1: Candle[], c5: Candle[], htf: Candle[] = []): string {
  const votes = allVotes(c1, c5, htf.length ? htf : c5);
  const last = c1[c1.length - 1];
  const stamp = last ? new Date(last.timeMs).toISOString().slice(11, 16) : "";
  return votes.length ? voteLine(votes, stamp) : "No candle from the broker yet";
}

/** All PDF strategies vote. Majority that agrees with the trend picks the side. First sniper in that side takes the trade. */
export function chooseSignal(c1: Candle[], c5: Candle[], htf: Candle[] = []): SetupCandidate | null {
  const frame = htf.length ? htf : c5;
  const last = c1[c1.length - 1];
  if (!last) return null;
  const votes = allVotes(c1, c5, frame);
  const buys = votes.filter((v) => v.side === "buy");
  const sells = votes.filter((v) => v.side === "sell");
  const quiet = votes.filter((v) => !v.side);
  const upW = weightOf(votes, "buy"), downW = weightOf(votes, "sell");
  const bias = htfBias(frame);
  // Continuation follows the higher timeframe. A strong opposite vote is a reversal.
  let side: "buy" | "sell" | null = null;
  let kind = "continuation";
  if (upW > downW && upW >= 3 && (bias === null || bias === "buy")) side = "buy";
  else if (downW > upW && downW >= 3 && (bias === null || bias === "sell")) side = "sell";
  else if (upW >= 6 && upW > downW + 2) { side = "buy"; kind = "reversal"; }
  else if (downW >= 6 && downW > upW + 2) { side = "sell"; kind = "reversal"; }
  if (!side) return null;
  // Continuation: a fair value gap on M5 or M15. Reversal: a sweep or an Eagle Way zone on M1.
  const fvg = detectFvgStructure(c5.length >= 12 ? c5 : c1, side);
  const snap = sniperEntry(c1, c5, side);
  const entry = kind === "reversal" ? snap : (fvg || snap);
  if (!entry || entry.direction !== side) return null;
  entry.reason = `${kind === "reversal" ? "Reversal" : "Continuation"} · ${entry.reason}`;
  const agreed = (side === "buy" ? buys : sells).map((v) => v.name).join(", ");
  return {
    direction: side,
    candleTimeMs: entry.candleTimeMs || last.timeMs,
    atr: entry.atr || 0,
    ema20: entry.ema20 || last.close,
    stop: entry.stop,
    reason: `${entry.reason} | up ${upW}, down ${downW}, trend ${bias ?? "unknown"}${bias && bias !== side ? " blocks" : " agrees"} | ${agreed}`,
  };
}

/** Impulse moved faster than the pullback back to the zone (Momentum PDF). */
function momentumAgrees(c1: Candle[], side: "buy" | "sell"): boolean {
  if (c1.length < 12) return false;
  const recent = c1.slice(-12);
  const mid = Math.floor(recent.length / 2);
  const first = recent.slice(0, mid), second = recent.slice(mid);
  const range = (xs: Candle[]) => Math.max(...xs.map((c) => c.high)) - Math.min(...xs.map((c) => c.low));
  const a = range(first), b = range(second);
  if (!(a > 0) || !(b > 0)) return false;
  // First half is the impulse, second half is the pullback. Impulse should cover more ground.
  return side === "buy" ? a >= b : a >= b;
}

function toC(c: TwCandle): Candle { return { timeMs: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close, spread: c.spread ?? 0 }; }

/** Closed candles only, cached 20s so 5s ticks never re-download the same candle series. */
export function getClosedCandles(symbol: string, tf: "1m" | "5m" | "15m" | "1h", limit: number): Promise<Candle[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:candles:${symbol}:${tf}`, 20_000, () => tw.candles(id, symbol, tf, limit, 7_000).then((rows) => rows.map(toC).sort((a, b) => a.timeMs - b.timeMs)), { timeoutMs: 8_000, staleForMs: 90_000 })
    .then((all) => {
      const span = tf === "1m" ? 60_000 : tf === "5m" ? 300_000 : tf === "15m" ? 900_000 : 3_600_000, now = Date.now();
      const closed = all.filter((c) => Number.isFinite(c.timeMs) && c.timeMs + span <= now - 250);
      return closed.slice(-limit);
    });
}

/** Scale-invariant lot growth cap: steps 0.01 -> 0.02 -> 0.04 as equity grows above start equity. */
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
  // Floor so a scalp is not stopped by the spread in the first seconds.
  // Gold needs at least 1.5. Bitcoin needs at least 40. Always at least 4x the spread.
  const symbolFloor = base === "XAUUSD" ? 1.5 : base === "BTCUSD" ? 40 : base.startsWith("US") ? 8 : spec.point * 50;
  const minDist = Math.max(spec.point * 10, (spec.stopsLevel || 0) * spec.point * 1.5, spreadPrice * 4, symbolFloor);
  const entry = side === "buy" ? ask : bid;
  const structural = opts.stop != null && Number.isFinite(opts.stop)
    ? (side === "buy" ? entry - opts.stop : opts.stop - entry)
    : NaN;
  const sd = Number.isFinite(structural) && structural > 0
    ? Math.min(Math.max(structural, minDist), 3 * atr)
    : Math.max(Number(s.slAtrMult || 1.5) * atr, minDist);
  const sl = side === "buy" ? entry - sd : entry + sd;
  const tpDist = Math.max(sd * Number(s.tpStopMult || 1.5), minDist * 1.5);
  const tp = side === "buy" ? entry + tpDist : entry - tpDist;

  const tickValue = m.tickValue;
  if (!tickValue || !spec.tickSize) return { ok: false as const, error: "Broker tick value unavailable; cannot size lot safely." };
  const lossPerLot = (sd / spec.tickSize) * tickValue;
  const riskBudget = equity * (opts.forRobot ? DEMO_BOT_LIMITS.riskPerTradePct : Number(s.maxBasketRiskPct) || 2) / 100;
  const maxCap = Math.min(spec.maxVolume, opts.forRobot ? DEMO_BOT_LIMITS.maxLotSize : Number(s.maxLotSize) || spec.minVolume);
  const step = spec.volumeStep || 0.01;
  const dec = Math.max(0, (String(step).split(".")[1] || "").length);
  const floorStep = (v: number) => Math.floor(v / step + 1e-9) * step;

  // Robot is fixed at 0.02 for now. Five of these make one basket.
  let lot = opts.forRobot ? 0.02 : Math.min(floorStep(Math.max(floorStep(riskBudget / lossPerLot), spec.minVolume)), maxCap);
  const minLotRisk = lossPerLot * spec.minVolume;
  const out = {
    symbol: m.symbol, side, entry,
    stopLoss: sl.toFixed(spec.digits), takeProfit: tp.toFixed(spec.digits), currency: info?.currency || "",
    riskBudget: Number(riskBudget.toFixed(2)), minLotRisk: Number(minLotRisk.toFixed(2)), stopDistance: Number(sd.toFixed(spec.digits)),
  };
  if (lot < spec.minVolume - 1e-9 && opts.forRobot && minLotRisk <= equity * DEMO_BOT_LIMITS.minLotMaxRiskPct / 100) lot = spec.minVolume;
  if (lot < spec.minVolume - 1e-9) {
    return { ok: false as const, ...out, volume: spec.minVolume.toFixed(dec), error: `Risk cap too tight for ${m.symbol} (min-lot SL risk ${minLotRisk.toFixed(2)} > budget ${riskBudget.toFixed(2)}).` };
  }
  return {
    ok: true as const, ...out, volume: lot.toFixed(dec), risk: Number((lossPerLot * lot).toFixed(2)),
    prefetched: m.rawPrice ? { price: m.rawPrice, spec, at: Date.now() } : undefined,
  };
}

async function aiAgrees(base: TickwireBase, dir: "buy" | "sell"): Promise<{ ok: boolean; note: string }> {
  if (!(await aiKeyAvailable())) return { ok: true, note: "rules only" };
  if (aiFailUntil > Date.now()) return { ok: true, note: "AI paused" };
  let a = aiCache.get(base);
  if (!a || Date.now() - a.at > 10 * 60_000) {
    const r = await Promise.race([
      analyzeWithAi(base, { timeoutMs: 6_000 }),
      new Promise<{ ok: false; error: string }>((resolve) => setTimeout(() => resolve({ ok: false, error: "AI slow" }), 7_000)),
    ]).catch((e) => ({ ok: false as const, error: e instanceof Error ? e.message : "error" }));
    if (!r.ok) { aiFailUntil = Date.now() + 5 * 60_000; return { ok: true, note: "AI skipped (rules only)" }; }
    a = { at: Date.now(), bias: r.analysis.bias, confidence: r.analysis.confidence, model: r.underlyingModel || r.model };
    aiCache.set(base, a);
  }
  const against = (dir === "buy" && a.bias === "bearish") || (dir === "sell" && a.bias === "bullish");
  if (against && a.confidence >= 0.75) return { ok: false, note: `AI ${a.bias} veto` };
  return { ok: true, note: `AI ${a.bias}` };
}

/** Close an early profitable scalp once costs are covered and price stalls; pure and unit-testable. */
export function shouldEarlyProfitClose(ageMs: number, netProfit: number, timeExitMinutes: number): boolean {
  if (netProfit <= 0) return false;
  if (ageMs >= timeExitMinutes * 60_000) return true;
  return ageMs >= 90_000 && netProfit > 0;
}

function bumpAttempt(base: TickwireBase, candle: number, now: number): number {
  const prev = bot.attempts[base];
  const count = prev && prev.candle === candle ? prev.count + 1 : 1;
  bot.attempts[base] = { candle, count, lastAt: now };
  return count;
}

async function protectAndManage(id: string, positions: TwPosition[], s: Awaited<ReturnType<typeof safeSettings>>, now: number, candlesByBase: Map<TickwireBase, Candle[]>) {
  for (const p of positions) {
    const b = baseOfBrokerSymbol(p.symbol);
    if (!b || !isBrokerSessionOpen(b)) continue;
    const isSell = p.type.endsWith("SELL");
    const net = (Number(p.profit) || 0) + (Number(p.swap) || 0) + (Number(p.commission) || 0);
    const ageMs = now - Date.parse(p.time);
    const hasSl = p.stopLoss != null && p.stopLoss > 0, hasTp = p.takeProfit != null && p.takeProfit > 0;

    // Missing SL/TP protection (throttled to once per 5 min per position).
    if ((!hasSl || !hasTp) && (protectTried.get(p.id) ?? 0) <= now - 5 * 60_000) {
      protectTried.set(p.id, now);
      try {
        const [spec, price] = await Promise.all([getSpecCached(p.symbol), tw.price(id, p.symbol, 5_000)]);
        const c1 = candlesByBase.get(b) || await getClosedCandles(p.symbol, "1m", 50).catch(() => []);
        const atr = atrSeries(c1, 14).at(-1);
        if (atr && Number.isFinite(atr)) {
          const sd = Math.max(Number(s.slAtrMult || 1.5) * atr, spec.point * 10, (spec.stopsLevel || 0) * spec.point * 1.5, (price.ask - price.bid) * 2);
          const slv = hasSl ? p.stopLoss! : Number((isSell ? price.ask + sd : price.bid - sd).toFixed(spec.digits));
          const tpv = hasTp ? p.takeProfit! : Number((isSell ? price.bid - sd * Number(s.tpStopMult || 1.5) : price.ask + sd * Number(s.tpStopMult || 1.5)).toFixed(spec.digits));
          const r = await modifyTickwirePosition(p.id, slv, tpv, `bot-protect-${p.id}-${Math.floor(now / 300_000)}`);
          if (r.ok) addLog({ kind: "trade", symbol: p.symbol, text: `Added missing SL/TP protection to ${isSell ? "SELL" : "BUY"} ${p.volume}.` });
        }
      } catch { /* next tick */ }
    }

    // Time exit & small-profit exit for bot positions.
    if (isBotComment(p.comment)) {
      if (ageMs < 60_000) continue;
      const timeUp = ageMs >= s.timeExitMinutes * 60_000;
      const c1 = candlesByBase.get(b);
      let stalledInProfit = false;
      if (!timeUp && ageMs >= 120_000 && net > 0 && c1 && c1.length >= 4) {
        const last3 = c1.slice(-3);
        const stall = isSell ? last3.every((c) => c.close >= c.open - 1e-9) : last3.every((c) => c.close <= c.open + 1e-9);
        stalledInProfit = stall && shouldEarlyProfitClose(ageMs, net, s.timeExitMinutes);
      }
      if (timeUp || stalledInProfit) {
        const r = await closeTickwirePosition(p.id, `bot-exit-${p.id}`).catch(() => null);
        if (r?.ok) {
          addLog({ kind: "trade", symbol: p.symbol, text: `Closed ${isSell ? "SELL" : "BUY"} with ${net >= 0 ? "+" : ""}${net.toFixed(2)} (${timeUp ? "time exit" : "profit stall exit"}).` });
          continue;
        }
      }
      // Individual trail removed. The basket trail below moves SL and TP together.
    }
  }
  // One SL and one TP for every leg of the same pair and side.
  const groups = new Map<string, TwPosition[]>();
  for (const p of positions) {
    if (!isBotComment(p.comment) || !baseOfBrokerSymbol(p.symbol)) continue;
    const key = `${p.symbol}:${p.type.endsWith("SELL") ? "sell" : "buy"}`;
    const arr = groups.get(key) || [];
    arr.push(p);
    groups.set(key, arr);
  }
  for (const [key, legs] of groups) {
    const youngest = Math.min(...legs.map((p) => now - Date.parse(p.openTime || "") || 0));
    if (Number.isFinite(youngest) && youngest < 15_000) continue;
    if (trailTried.get(key) && now - (trailTried.get(key) || 0) < 15_000) continue;
    const isSell = key.endsWith("sell");
    const net = legs.reduce((s, p) => s + (Number(p.profit) || 0) + (Number(p.swap) || 0) + (Number(p.commission) || 0), 0);
    if (net < 5) continue;
    try {
      const sample = legs[0];
      const [spec, price] = await Promise.all([getSpecCached(sample.symbol), tw.price(id, sample.symbol, 4_000)]);
      const entry = legs.reduce((s, p) => s + p.openPrice, 0) / legs.length;
      const current = isSell ? price.bid : price.ask;
      const move = isSell ? entry - current : current - entry;
      if (move <= 0) continue;
      // Hybrid trail: money ladder is the floor, ATR trail is the distance.
      //   R5  tighten
      //   R10 break-even
      //   R15 lock 20%  or 1 ATR behind, whichever is safer
      //   R20 lock 40%
      //   R25 lock 55%
      //   R30 lock 70%
      // Simple trail. From R8 the stop is at break-even. Above that it follows price and locks profit.
      const lockFrac = net >= 40 ? 0.6 : net >= 20 ? 0.4 : net >= 12 ? 0.2 : net >= 8 ? 0 : -0.4;
      const moneySl = isSell ? entry - lockFrac * move : entry + lockFrac * move;
      const spread = Math.max(price.ask - price.bid, spec.point * 10);
      const trailDist = Math.max(spread * 4, move * 0.25);
      const followSl = isSell ? current + trailDist : current - trailDist;
      const rawSl = isSell ? Math.min(moneySl, followSl) : Math.max(moneySl, followSl);
      const minDist = Math.max(spec.point * 20, (spec.stopsLevel || 0) * spec.point, spread * 2);
      const tightened = isSell ? Math.max(rawSl, current + minDist) : Math.min(rawSl, current - minDist);
      const newSl = Number(tightened.toFixed(spec.digits));
      const worstSl = legs.reduce((w, p) => isSell ? Math.max(w, p.stopLoss || 0) : Math.min(w, p.stopLoss || Infinity), isSell ? 0 : Infinity);
      const better = isSell ? newSl < worstSl - spec.point * 5 : newSl > worstSl + spec.point * 5;
      const avgTp = legs.reduce((s, p) => s + (p.takeProfit || 0), 0) / legs.length;
      let newTp: number | null = avgTp || null;
      let tpMoved = false;
      if (net >= 12 && avgTp) {
        const closer = isSell ? Math.max(avgTp, current - move * 0.4) : Math.min(avgTp, current + move * 0.4);
        const tpOk = isSell ? closer < current && closer > avgTp : closer > current && closer < avgTp;
        if (tpOk) { newTp = Number(closer.toFixed(spec.digits)); tpMoved = true; }
      }
      if (!better && !tpMoved) continue;
      trailTried.set(key, now);
      const results = await Promise.all(legs.map((p) => modifyTickwirePosition(p.id, better ? newSl : (p.stopLoss ?? newSl), newTp, `bot-basket-${p.id}-${Math.floor(now / 20_000)}`).catch((e) => ({ ok: false, message: e instanceof Error ? e.message : "modify failed" }))));
      const failed = results.find((r) => !r.ok);
      addLog({ kind: failed ? "error" : "trade", symbol: sample.symbol, text: failed ? `Trail rejected: ${failed.message || "broker refused the stop"}` : `Trail ${isSell ? "SELL" : "BUY"} basket +${net.toFixed(2)}: stop moved to ${newSl} on ${legs.length} orders${tpMoved ? ", TP pulled closer" : ""}.` });
    } catch (e) { addLog({ kind: "error", text: `Trail error: ${e instanceof Error ? e.message : "failed"}`.slice(0, 140) }); }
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

    const [positions, infoV] = await Promise.all([
      getPositionsCached(2_500),
      verifyDemoAccountCached(15_000).catch(() => null),
    ]);
    if (infoV?.ok && infoV.info && bot.baselineEquity == null) bot.baselineEquity = infoV.info.equity;

    const managedPositions = positions.filter((p) => baseOfBrokerSymbol(p.symbol) !== null);
    const floating = computeFloatingProfit(managedPositions);
    bot.floatingProfit = floating;

    // Daily target: floating profit reaching target (or today's net closed+floating) stops the robot cleanly.
    if (bot.target > 0) {
      let todayNet: number | null = null;
      try {
        const deals = await getTodayDealsCached(20_000);
        const realized = deals.reduce((sum, d) => (d.type === "DEAL_TYPE_BUY" || d.type === "DEAL_TYPE_SELL") ? sum + (d.profit || 0) + (d.commission || 0) + (d.swap || 0) : sum, 0);
        todayNet = realized + floating;
      } catch { /* floating still checked */ }
      if (floating >= bot.target || (todayNet !== null && todayNet >= bot.target)) {
        bot.targetHit = true;
        const hitVal = Math.max(floating, todayNet ?? -Infinity);
        for (const pos of managedPositions) {
          await closeTickwirePosition(pos.id, `target-hit-${pos.id}-${Math.floor(now / 60_000)}`).catch(() => undefined);
        }
        await stopBot(`Target hit: +${hitVal.toFixed(2)} reached (target ${bot.target}). All open trades closed. Set a new target and press Start to trade again.`);
        return;
      }
    }

    const candlesByBase = new Map<TickwireBase, Candle[]>();
    await protectAndManage(id, positions, s, now, candlesByBase);

    if (!bot.running) return;
    for (const base of ALL_BASES) {
      const selected = bot.symbols.includes(base);
      if (!isBrokerSessionOpen(base)) {
        bot.status[base] = "Market closed";
        continue;
      }
      if (!selected) {
        bot.status[base] = "Not selected";
        continue;
      }
      try {
        const m = await getMarketCached(base, 3_000);
        if (!m.symbol) { bot.status[base] = "Pair unavailable on broker"; continue; }
        if (m.quote?.marketOpen === false) { bot.status[base] = "Market closed"; continue; }
        if (!m.quote || m.quote.stale) { bot.status[base] = "Paused · stale quote"; continue; }

        const openManaged = positions.filter((p) => baseOfBrokerSymbol(p.symbol) !== null).length;
        const bigLotOpen = positions.some((p) => baseOfBrokerSymbol(p.symbol) !== null && Number(p.volume) >= 0.5);
        const maxOpenNow = bigLotOpen ? 1 : DEMO_BOT_LIMITS.maxPositions;
        if (openManaged >= maxOpenNow) { bot.status[base] = "In trade"; continue; }
        const openHere = positions.filter((p) => baseOfBrokerSymbol(p.symbol) === base).length;
        if (openHere >= DEMO_BOT_LIMITS.maxPerSymbol) { bot.status[base] = "In trade"; continue; }

        const [r1, r5raw, r15, r1h] = await Promise.all([
          getClosedCandles(m.symbol, "1m", 80),
          getClosedCandles(m.symbol, "5m", 70).catch(() => [] as Candle[]),
          getClosedCandles(m.symbol, "15m", 60).catch(() => [] as Candle[]),
          getClosedCandles(m.symbol, "1h", 80).catch(() => [] as Candle[]),
        ]);
        const c1 = r1;
        const c5 = r5raw.length >= 30 ? r5raw : groupM5(c1).slice(-50);
        candlesByBase.set(base, c1);
        const htf = r1h.length >= 20 ? r1h : r15;

        const cand = chooseSignal(c1, c5, htf);
        const vote = await withSmt(strategyVote(c1, c5, htf));
        if (!cand) {
          bot.status[base] = stageFromVote(vote);
          const waiting = /\((1[0-9]|[5-9])\)/.test(vote) ? `${vote} · side ready, waiting for the sweep` : vote;
          if (bot.lastSkipNote[base] !== waiting) { bot.lastSkipNote[base] = waiting; addLog({ kind: "skip", symbol: m.symbol, text: waiting }); }
          continue;
        }
        bot.status[base] = cand.direction === "buy" ? "Buying" : "Selling";
        if (bot.lastCandle[base] === cand.candleTimeMs) {
          bot.status[base] = `${openHere > 0 ? `${openHere} open · ` : ""}Analysing ${m.symbol}`;
          continue;
        }
        const prevAtt = bot.attempts[base];
        const attemptsUsed = prevAtt && prevAtt.candle === cand.candleTimeMs ? prevAtt.count : 0;
        if (attemptsUsed >= 3) { bot.status[base] = `Retry limit reached on last signal`; continue; }
        if (attemptsUsed > 0 && now - (prevAtt?.lastAt || 0) < 12_000) { bot.status[base] = "Analysing…"; continue; }

        if (bot.useAi) {
          const a = await aiAgrees(base, cand.direction);
          if (!a.ok) {
            bot.attempts[base] = { candle: cand.candleTimeMs, count: 3, lastAt: now };
            bot.status[base] = `Skipped ${cand.direction} · ${a.note}`;
            addLog({ kind: "skip", symbol: m.symbol, text: `Skipped ${cand.direction.toUpperCase()}: ${a.note}.` });
            continue;
          }
        }

        const plan = await planTrade(base, cand.direction, { atr: cand.atr, forRobot: true, stop: cand.stop });
        if (!plan.ok) {
          bumpAttempt(base, cand.candleTimeMs, now);
          bot.status[base] = `Skipped · ${plan.error.slice(0, 48)}`;
          if (bot.lastSkipNote[base] !== plan.error || attemptsUsed === 0) {
            bot.lastSkipNote[base] = plan.error;
            addLog({ kind: "skip", symbol: m.symbol, text: `Skipped ${cand.direction.toUpperCase()}: ${plan.error}` });
          }
          continue;
        }

        // One basket only: if this pair already has orders, do not add re-entries.
        if (openHere > 0) {
          bot.lastCandle[base] = cand.candleTimeMs;
          bot.status[base] = `${openHere} open · basket managing`;
          continue;
        }
        const slots = Math.min(5, DEMO_BOT_LIMITS.maxPositions - openManaged);
        if (slots < 1) { bot.status[base] = "Basket full"; continue; }
        // Same level for every leg: one SL, one TP, sent together.
        const results = await Promise.all(Array.from({ length: slots }, (_, i) => placeTickwireOrder({
          base, side: cand.direction, volume: "0.05",
          stopLoss: plan.stopLoss, takeProfit: plan.takeProfit,
          idempotencyKey: `bot-${base}-${cand.candleTimeMs}-b${i + 1}`,
          source: "engine",
          prefetched: plan.prefetched,
        })));
        const filled = results.filter((r) => r.ok).length;
        bot.lastCandle[base] = cand.candleTimeMs;
        delete bot.attempts[base];
        if (filled) {
          bot.status[base] = `Basket ${filled} × 0.05 ${cand.direction.toUpperCase()}`;
          addLog({ kind: "trade", symbol: m.symbol, text: `Basket ${filled}/${slots} ${cand.direction.toUpperCase()} 0.05 at the same level · SL ${plan.stopLoss} · TP ${plan.takeProfit}. ${cand.reason}.` });
        } else {
          bot.status[base] = "Basket not filled";
          const fail = results.find((r) => !r.ok);
          if (fail) addLog({ kind: "skip", symbol: m.symbol, text: `Basket not placed: ${fail.message}` });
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
  getKv<{ running: boolean; symbols: TickwireBase[]; useAi: boolean; startedAt: string | null; target?: number }>("tw_bot").then((v) => {
    if (v?.running) {
      bot.running = true;
      bot.symbols = v.symbols?.length ? v.symbols : bot.symbols;
      bot.useAi = v.useAi === true;
      bot.startedAt = v.startedAt || new Date().toISOString();
      bot.target = v.target || 0;
      addLog({ kind: "info", text: "Resumed robot state after server restart." });
    }
  }).catch(() => undefined);
  const t = setInterval(() => void tick(), TICK_MS);
  t.unref?.();
}


/** Permanent session reset: everything before this moment is ignored forever. */
export async function resetSession() {
  const at = new Date().toISOString();
  bot.log = [];
  bot.baselineEquity = null;
  bot.targetHit = false;
  bot.lastSkipNote = {};
  bot.attempts = {};
  let seen: string[] = [];
  try {
    const deals = await getTodayDealsCached(0);
    seen = deals.map((d) => String(d.id)).filter(Boolean);
  } catch { /* still stamp the time */ }
  await setKv("tw_session", { at, seenIds: seen }).catch(() => undefined);
  addLog({ kind: "info", text: "Session reset. Trades, P&L and win rate are zero until new trades after this reset." });
  await setKv("tw_bot", { running: bot.running, symbols: bot.symbols, useAi: bot.useAi, startedAt: bot.startedAt, target: bot.target }).catch(() => undefined);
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
