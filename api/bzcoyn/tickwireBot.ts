/**
 * BZCOYN automatic demo robot on Tickwire.
 * Fast path: looks for a trade the moment it starts, then on every closed 1-minute candle.
 * Optional AI is a filter only. A slow AI call never blocks a start or a trade.
 * Daily target is floating profit for the day. Hit it and the robot stops.
 * Lot starts at the broker minimum and steps up as equity grows, still inside the risk cap.
 */
import { atrSeries, detectSetup, ema, type Candle, type SetupCandidate } from "./indicators";
import { getKv, setKv, logAudit } from "./store";
import { tw, tickwireConfig, tickwireConfigured, baseOfBrokerSymbol, type TickwireBase, type TwCandle } from "./tickwire";
import { aiKeyAvailable, analyzeWithAi, closeTickwirePosition, getMarket, modifyTickwirePosition, placeTickwireOrder, safeSettings, verifyDemoAccount } from "./tickwireTrading";
import { DEMO_BOT_LIMITS, ORDER_COMMENT, LEGACY_BOT_COMMENTS, isBrokerSessionOpen } from "./config";

export const BOT_COMMENT = ORDER_COMMENT;
const isBotComment = (c?: string | null) => c === BOT_COMMENT || LEGACY_BOT_COMMENTS.includes(c || "");
const TICK_MS = 6_000;

export interface BotLog { at: string; symbol?: string; text: string; kind: "info" | "trade" | "skip" | "error" }
export const bot = {
  running: false, symbols: ["XAUUSD", "BTCUSD"] as TickwireBase[], useAi: false,
  startedAt: null as string | null, lastTickAt: null as string | null, status: {} as Record<string, string>,
  lastCandle: {} as Record<string, number>, log: [] as BotLog[], busy: false,
  target: 0, dayStartEquity: null as number | null, targetHit: false,
};
let aiFailUntil = 0;
const protectTried = new Map<string, number>();
const aiCache = new Map<string, { at: number; bias: string; confidence: number; model: string }>();

function addLog(e: Omit<BotLog, "at">) { bot.log.unshift({ at: new Date().toISOString(), ...e }); if (bot.log.length > 40) bot.log.length = 40; }
function persist() { return setKv("tw_bot", { running: bot.running, symbols: bot.symbols, useAi: bot.useAi, startedAt: bot.startedAt, target: bot.target }).catch(() => undefined); }

export function publicBot() {
  return { running: bot.running, symbols: bot.symbols, useAi: bot.useAi, startedAt: bot.startedAt, lastTickAt: bot.lastTickAt, status: bot.status, log: bot.log.slice(0, 25), target: bot.target, targetHit: bot.targetHit };
}

export async function startBot(symbols: TickwireBase[], useAi: boolean, target = 0) {
  const v = await Promise.race([
    verifyDemoAccount(),
    new Promise<{ ok: false; reasons: string[] }>((resolve) => setTimeout(() => resolve({ ok: false, reasons: ["Broker check was slow. Try again. The desk is still connected."] }), 12_000)),
  ]);
  if (!v.ok) return { ok: false as const, error: `Cannot start: ${v.reasons.join(" ")}` };
  bot.symbols = symbols; bot.useAi = useAi; bot.running = true; bot.startedAt = new Date().toISOString(); bot.status = {};
  bot.target = Number(target) > 0 ? Number(target) : bot.target; bot.targetHit = false; bot.dayStartEquity = null;
  bot.lastCandle = {};
  addLog({ kind: "info", text: `Robot started on ${symbols.join(", ")}${bot.target ? ` with target ${bot.target}` : ""}. Looking for a trade now.` });
  await persist(); await logAudit("admin", "tickwire_bot_start", symbols.join(",")).catch(() => undefined);
  void tick();
  return { ok: true as const };
}
export async function stopBot(reason = "Robot stopped. Open trades keep their stop loss and take profit.") {
  bot.running = false; bot.status = {}; addLog({ kind: "info", text: reason });
  await persist(); await logAudit("admin", "tickwire_bot_stop", reason).catch(() => undefined);
  return { ok: true as const };
}

export function detectSniper(c1: Candle[], c5: Candle[]): SetupCandidate | null {
  if (c1.length < 40 || c5.length < 30) return null;
  const cl1 = c1.map((c) => c.close), e9 = ema(cl1, 9), e21 = ema(cl1, 21), atr = atrSeries(c1, 14);
  const cl5 = c5.map((c) => c.close), m20 = ema(cl5, 20);
  const i = c1.length - 1, j = c5.length - 1, a = atr[i], f = e9[i], m = e21[i], t = m20[j], t3 = m20[j - 3];
  if (a == null || !(a > 0) || f == null || m == null || t == null || t3 == null) return null;
  const last = c1[i], prev = c1[i - 1], range = last.high - last.low;
  if (range < 0.3 * a) return null;
  const win = c1.slice(i - 3, i + 1), lo = Math.min(...win.map((c) => c.low)), hi = Math.max(...win.map((c) => c.high));
  const upTrend = c5[j].close > t && t > t3 && f > m, downTrend = c5[j].close < t && t < t3 && f < m;
  if (upTrend) {
    const pulled = lo <= m + 0.3 * a && lo >= m - 0.5 * a;
    const engulf = last.close > last.open && prev.close < prev.open && last.close >= prev.open && last.open <= prev.close;
    const pin = last.close > last.open && (Math.min(last.open, last.close) - last.low) >= 0.4 * range;
    if (pulled && (engulf || pin) && last.close > f && last.close - m < 1.2 * a)
      return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: m, stop: lo - 0.15 * a, reason: `M1 sniper BUY` };
  }
  if (downTrend) {
    const pulled = hi >= m - 0.3 * a && hi <= m + 0.5 * a;
    const engulf = last.close < last.open && prev.close > prev.open && last.close <= prev.open && last.open >= prev.close;
    const pin = last.close < last.open && (last.high - Math.max(last.open, last.close)) >= 0.4 * range;
    if (pulled && (engulf || pin) && last.close < f && m - last.close < 1.2 * a)
      return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: m, stop: hi + 0.15 * a, reason: `M1 sniper SELL` };
  }
  return null;
}

export function detectScalp(c1: Candle[]): SetupCandidate | null {
  if (c1.length < 20) return null;
  const close = c1.map((c) => c.close), e5 = ema(close, 5), e13 = ema(close, 13), atr = atrSeries(c1, 14);
  const i = c1.length - 1, last = c1[i], f = e5[i], m = e13[i], m3 = e13[i - 3], a = atr[i];
  if (f == null || m == null || m3 == null || a == null || !(a > 0)) return null;
  const body = last.close - last.open;
  if (f > m && body > 0 && last.close > f) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: m, reason: "M1 scalp BUY on closed candle" };
  if (f < m && body < 0 && last.close < f) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: m, reason: "M1 scalp SELL on closed candle" };
  return null;
}

export function detectMomentum(c1: Candle[]): SetupCandidate | null {
  if (c1.length < 6) return null;
  const atr = atrSeries(c1, 14);
  const i = c1.length - 1, last = c1[i], a = atr[i];
  if (a == null || !(a > 0)) return null;
  const recent = c1.slice(-5);
  const up = recent.filter((c) => c.close > c.open).length;
  const down = recent.filter((c) => c.close < c.open).length;
  const drift = last.close - c1[i - 4].close;
  if (up >= 3 && drift > 0) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: last.close, reason: "Momentum BUY on recent candles" };
  if (down >= 3 && drift < 0) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: last.close, reason: "Momentum SELL on recent candles" };
  return null;
}

function toC(c: TwCandle): Candle { return { timeMs: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close, spread: c.spread ?? 0 }; }

function equityLotCap(equity: number): number {
  if (equity < 3000) return 0.01;
  if (equity < 10000) return 0.02;
  if (equity < 30000) return 0.05;
  if (equity < 100000) return 0.1;
  return 0.2;
}

export async function planTrade(base: TickwireBase, side: "buy" | "sell", opts: { atr?: number; forRobot?: boolean; stop?: number } = {}) {
  const id = tickwireConfig().accountId; const s = await safeSettings();
  const m = await getMarket(base);
  if (!m.symbol || !m.quote || !m.spec) return { ok: false as const, error: m.error || `No price for ${base}.` };
  const [price, info] = await Promise.all([tw.price(id, m.symbol), tw.info(id)]);
  const spec = m.spec;
  let atr = opts.atr;
  if (!atr) { const c1 = (await tw.candles(id, m.symbol, "1m", 40)).map(toC); atr = atrSeries(c1, 14).at(-1) ?? undefined; }
  if (!atr || !Number.isFinite(atr)) return { ok: false as const, error: "Not enough candle data to size the stop." };
  const minDist = Math.max(spec.point * 10, (spec.stopsLevel || 0) * spec.point * 1.5, (price.ask - price.bid) * 2);
  const entry = side === "buy" ? price.ask : price.bid;
  const structural = opts.stop != null && Number.isFinite(opts.stop) ? (side === "buy" ? entry - opts.stop : opts.stop - entry) : NaN;
  const sd = Number.isFinite(structural) && structural > 0 ? Math.min(Math.max(structural, minDist), 2 * atr) : Math.max(Number(s.slAtrMult) * atr, minDist);
  const sl = side === "buy" ? entry - sd : entry + sd, tp = side === "buy" ? entry + sd * Number(s.tpStopMult) : entry - sd * Number(s.tpStopMult);
  const tickValue = price.lossTickValue ?? price.profitTickValue ?? null;
  if (!tickValue || !spec.tickSize) return { ok: false as const, error: "Broker tick value unavailable; cannot size the lot safely." };
  const lossPerLot = (sd / spec.tickSize) * tickValue;
  const riskBudget = info.equity * Number(s.maxBasketRiskPct) / 100;
  const grown = opts.forRobot ? equityLotCap(info.equity) : Number(s.maxLotSize);
  const cap = Math.min(Math.max(Number(opts.forRobot ? s.lotSize : s.maxLotSize), grown), spec.maxVolume);
  const step = spec.volumeStep || 0.01;
  let lot = Math.floor((riskBudget / lossPerLot) / step + 1e-9) * step;
  lot = Math.min(lot, cap);
  const dec = Math.max(0, (String(step).split(".")[1] || "").length);
  const minLotRisk = lossPerLot * spec.minVolume;
  const out = { symbol: m.symbol, side, entry, stopLoss: sl.toFixed(spec.digits), takeProfit: tp.toFixed(spec.digits), currency: info.currency, riskBudget: Number(riskBudget.toFixed(2)), minLotRisk: Number(minLotRisk.toFixed(2)), stopDistance: Number(sd.toFixed(spec.digits)) };
  if (opts.forRobot && lot < spec.minVolume - 1e-9 && minLotRisk <= info.equity * DEMO_BOT_LIMITS.minLotMaxRiskPct / 100) lot = spec.minVolume;
  if (lot < spec.minVolume - 1e-9) return { ok: false as const, ...out, volume: spec.minVolume.toFixed(dec), error: `Account too small for ${m.symbol} right now.` };
  return { ok: true as const, ...out, volume: lot.toFixed(dec), risk: Number((lossPerLot * lot).toFixed(2)) };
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
    if (!r.ok) { aiFailUntil = Date.now() + 5 * 60_000; return { ok: true, note: "AI skipped" }; }
    a = { at: Date.now(), bias: r.analysis.bias, confidence: r.analysis.confidence, model: r.underlyingModel || r.model }; aiCache.set(base, a);
  }
  const against = (dir === "buy" && a.bias === "bearish") || (dir === "sell" && a.bias === "bullish");
  if (against && a.confidence >= 0.75) return { ok: false, note: `AI ${a.bias}` };
  return { ok: true, note: `AI ${a.bias}` };
}

export async function tick() {
  if (!bot.running || bot.busy || !tickwireConfigured()) return;
  bot.busy = true;
  try {
    const id = tickwireConfig().accountId; const s = await safeSettings(); const now = Date.now();
    bot.lastTickAt = new Date().toISOString();
    const positions = await tw.positions(id);
    const info = await tw.info(id).catch(() => null);
    if (info && bot.dayStartEquity == null) bot.dayStartEquity = info.equity;
    const profit = info && bot.dayStartEquity != null ? info.equity - bot.dayStartEquity : 0;
    if (bot.target > 0 && profit >= bot.target) {
      bot.targetHit = true;
      await stopBot(`Target hit. Profit ${profit.toFixed(2)}. Set a new target to start again.`);
      return;
    }
    for (const p of positions) {
      const b = baseOfBrokerSymbol(p.symbol);
      const hasSl = p.stopLoss != null && p.stopLoss > 0, hasTp = p.takeProfit != null && p.takeProfit > 0;
      if (!b || !isBrokerSessionOpen(b) || (hasSl && hasTp) || (protectTried.get(p.id) ?? 0) > now - 5 * 60_000) continue;
      protectTried.set(p.id, now);
      try {
        const [price, spec] = await Promise.all([tw.price(id, p.symbol), tw.spec(id, p.symbol)]);
        const atr = atrSeries((await tw.candles(id, p.symbol, "1m", 40)).map(toC), 14).at(-1);
        if (!atr || !Number.isFinite(atr)) continue;
        const sd = Math.max(Number(s.slAtrMult) * atr, spec.point * 10, (spec.stopsLevel || 0) * spec.point * 1.5, (price.ask - price.bid) * 2);
        const isSell = p.type.endsWith("SELL");
        const slv = hasSl ? p.stopLoss! : Number((isSell ? price.ask + sd : price.bid - sd).toFixed(spec.digits));
        const entryP = p.openPrice, tpv = hasTp ? p.takeProfit! : Number((isSell ? Math.min(entryP, price.bid) - sd * Number(s.tpStopMult) : Math.max(entryP, price.ask) + sd * Number(s.tpStopMult)).toFixed(spec.digits));
        const r = await modifyTickwirePosition(p.id, slv, tpv, `bot-protect-${p.id}-${Math.floor(now / 300_000)}`);
        if (r.ok) addLog({ kind: "trade", symbol: p.symbol, text: `Protected ${isSell ? "SELL" : "BUY"} ${p.volume}.` });
      } catch { /* next tick */ }
    }
    for (const p of positions) {
      const baseSym = baseOfBrokerSymbol(p.symbol);
      if (!isBotComment(p.comment) || !baseSym || !isBrokerSessionOpen(baseSym)) continue;
      if (now - Date.parse(p.time) >= s.timeExitMinutes * 60_000) {
        const r = await closeTickwirePosition(p.id, `bot-exit-${p.id}`);
        if (r.ok) addLog({ kind: "trade", symbol: p.symbol, text: `Closed after ${s.timeExitMinutes} min.` });
      }
    }
    for (const base of bot.symbols) {
      try {
        if (!isBrokerSessionOpen(base)) { bot.status[base] = "Market closed"; continue; }
        const m = await getMarket(base); if (!m.symbol) { bot.status[base] = m.error || "Not available"; continue; }
        if (m.quote?.marketOpen === false || m.quote?.stale) { bot.status[base] = "Market closed"; continue; }
        const openHere = positions.filter((p) => baseOfBrokerSymbol(p.symbol) === base).length;
        if (openHere >= DEMO_BOT_LIMITS.maxPerSymbol) { bot.status[base] = `${openHere} open, managing`; continue; }
        const r1 = await tw.candles(id, m.symbol, "1m", 60);
        const c1 = r1.map(toC).filter((c) => c.timeMs + 60_000 <= now - 200);
        const cand = detectScalp(c1) ?? detectMomentum(c1) ?? detectSniper(c1, []) ?? detectSetup(c1, []);
        if (!cand) { bot.status[base] = `Watching ${m.symbol}`; continue; }
        if (bot.lastCandle[base] === cand.candleTimeMs) { bot.status[base] = `Waiting for the next 1m candle on ${m.symbol}`; continue; }
        bot.lastCandle[base] = cand.candleTimeMs;
        if (bot.useAi) { const a = await aiAgrees(base, cand.direction); if (!a.ok) { bot.status[base] = `Skipped ${cand.direction}`; continue; } }
        const plan = await planTrade(base, cand.direction, { atr: cand.atr, forRobot: true, stop: cand.stop });
        if (!plan.ok) { bot.status[base] = "Skipped"; addLog({ kind: "skip", symbol: m.symbol, text: `Skipped: ${plan.error}` }); continue; }
        const r = await placeTickwireOrder({ base, side: cand.direction, volume: plan.volume, stopLoss: plan.stopLoss, takeProfit: plan.takeProfit, idempotencyKey: `bot-${base}-${cand.candleTimeMs}`, source: "engine" });
        bot.status[base] = r.ok ? `Opened ${cand.direction.toUpperCase()} ${plan.volume}` : "Order blocked";
        addLog({ kind: r.ok ? "trade" : "skip", symbol: m.symbol, text: r.ok ? `${cand.direction.toUpperCase()} ${plan.volume} at ${r.result?.price ?? plan.entry}. ${cand.reason}.` : `${cand.direction.toUpperCase()} not placed: ${r.message}` });
      } catch (e) { bot.status[base] = "Retrying"; addLog({ kind: "error", symbol: base, text: e instanceof Error ? e.message.slice(0, 160) : "error" }); }
    }
  } catch (e) { addLog({ kind: "error", text: e instanceof Error ? e.message.slice(0, 160) : "error" }); }
  finally { bot.busy = false; }
}

let started = false;
export function startTickwireBotLoop() {
  if (started) return; started = true;
  getKv<{ running: boolean; symbols: TickwireBase[]; useAi: boolean; startedAt: string | null; target?: number }>("tw_bot").then((v) => {
    if (v?.running) { bot.running = true; bot.symbols = v.symbols?.length ? v.symbols : bot.symbols; bot.useAi = v.useAi !== false; bot.startedAt = v.startedAt; bot.target = v.target || 0; }
  }).catch(() => undefined);
  const t = setInterval(() => void tick(), TICK_MS); t.unref?.();
}
