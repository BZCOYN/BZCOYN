/**
 * BZCOYN automatic demo robot on Tickwire. Start/Stop from the website (owner only).
 * - Watches the selected pairs (XAUUSD / BTCUSD → broker names such as XAUUSD.m).
 * - Entry signal: the existing BZCOYN strategy `detectSetup` (M5 EMA50/200 trend + M1 EMA20 pullback).
 * - Optional AI filter (free OpenRouter models): skips a signal when the AI strongly disagrees. AI never places orders.
 * - Keeps trading a pair that already has open trades, up to DEMO_BOT_LIMITS.maxPerSymbol; adds a stop loss to any position missing one.
 * - Lot size: from the risk budget (maxBasketRiskPct of equity) and the stop distance, using the broker tick value,
 *   rounded down to the volume step and capped by the robot lot cap (settings.lotSize). Too-small accounts are skipped, not forced.
 * - Every order goes through placeTickwireOrder → evaluateRiskGate (demo-only, mandatory SL, daily caps, spread, margin).
 * - Time exit: closes robot positions after settings.timeExitMinutes.
 * State is kept in memory and mirrored to the KV table when the database works; after a restart without a DB it starts stopped (safe).
 */
import { atrSeries, detectSetup, ema, type Candle, type SetupCandidate } from "./indicators";
import { getKv, setKv, logAudit } from "./store";
import { tw, tickwireConfig, tickwireConfigured, baseOfBrokerSymbol, type TickwireBase, type TwCandle } from "./tickwire";
import { aiKeyAvailable, analyzeWithAi, closeTickwirePosition, getMarket, modifyTickwirePosition, placeTickwireOrder, safeSettings, verifyDemoAccount } from "./tickwireTrading";
import { DEMO_BOT_LIMITS, ORDER_COMMENT, LEGACY_BOT_COMMENTS } from "./config";

export const BOT_COMMENT = ORDER_COMMENT;
const isBotComment = (c?: string | null) => c === BOT_COMMENT || LEGACY_BOT_COMMENTS.includes(c || "");
const TICK_MS = 15_000;

export interface BotLog { at: string; symbol?: string; text: string; kind: "info" | "trade" | "skip" | "error" }
export const bot = {
  running: false, symbols: ["XAUUSD", "BTCUSD"] as TickwireBase[], useAi: false,
  startedAt: null as string | null, lastTickAt: null as string | null, status: {} as Record<string, string>,
  lastCandle: {} as Record<string, number>, log: [] as BotLog[], busy: false,
};
let aiFailUntil = 0;
const protectTried = new Map<string, number>();
const aiCache = new Map<string, { at: number; bias: string; confidence: number; model: string }>();

function addLog(e: Omit<BotLog, "at">) { bot.log.unshift({ at: new Date().toISOString(), ...e }); if (bot.log.length > 40) bot.log.length = 40; }
function persist() { return setKv("tw_bot", { running: bot.running, symbols: bot.symbols, useAi: bot.useAi, startedAt: bot.startedAt }).catch(() => undefined); }

export function publicBot() {
  return { running: bot.running, symbols: bot.symbols, useAi: bot.useAi, startedAt: bot.startedAt, lastTickAt: bot.lastTickAt, status: bot.status, log: bot.log.slice(0, 25) };
}

export async function startBot(symbols: TickwireBase[], useAi: boolean) {
  const v = await verifyDemoAccount();
  if (!v.ok) return { ok: false as const, error: `Cannot start: ${v.reasons.join(" ")}` };
  bot.symbols = symbols; bot.useAi = useAi; bot.running = true; bot.startedAt = new Date().toISOString(); bot.status = {};
  addLog({ kind: "info", text: `Robot started on ${symbols.join(", ")}${useAi ? " with AI filter" : ""}.` });
  await persist(); await logAudit("admin", "tickwire_bot_start", symbols.join(",")).catch(() => undefined);
  void tick();
  return { ok: true as const };
}
export async function stopBot() {
  bot.running = false; bot.status = {}; addLog({ kind: "info", text: "Robot stopped. Open trades keep their stop loss and take profit." });
  await persist(); await logAudit("admin", "tickwire_bot_stop", "").catch(() => undefined);
  return { ok: true as const };
}

/**
 * Fast M1 momentum scalp (used when the slower trend-pullback setup has no signal).
 * BUY: EMA5 > EMA13, EMA13 rising, last closed candle bullish with a real body (≥ 0.25 ATR), price not over-extended (< 1.5 ATR from EMA13).
 * SELL: mirror. Fires at most once per closed candle per pair. Needs no API keys.
 */
export function detectScalp(c1: Candle[]): SetupCandidate | null {
  if (c1.length < 40) return null;
  const close = c1.map((c) => c.close), e5 = ema(close, 5), e13 = ema(close, 13), atr = atrSeries(c1, 14);
  const i = c1.length - 1, last = c1[i], f = e5[i], m = e13[i], m3 = e13[i - 3], a = atr[i];
  if (f == null || m == null || m3 == null || a == null || !(a > 0)) return null;
  const body = last.close - last.open;
  if (f > m && m > m3 && body >= 0.25 * a && last.close > f && last.close - m < 1.5 * a) return { direction: "buy", candleTimeMs: last.timeMs, atr: a, ema20: m, reason: "M1 momentum scalp (EMA5 > EMA13, rising)" };
  if (f < m && m < m3 && -body >= 0.25 * a && last.close < f && m - last.close < 1.5 * a) return { direction: "sell", candleTimeMs: last.timeMs, atr: a, ema20: m, reason: "M1 momentum scalp (EMA5 < EMA13, falling)" };
  return null;
}

function toC(c: TwCandle): Candle { return { timeMs: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close, spread: c.spread ?? 0 }; }

/** Risk-based lot size and ATR stops for one order. Used by the robot and by the "Auto" button. */
export async function planTrade(base: TickwireBase, side: "buy" | "sell", opts: { atr?: number; forRobot?: boolean } = {}) {
  const id = tickwireConfig().accountId; const s = await safeSettings();
  const m = await getMarket(base);
  if (!m.symbol || !m.quote || !m.spec) return { ok: false as const, error: m.error || `No price for ${base}.` };
  const [price, info] = await Promise.all([tw.price(id, m.symbol), tw.info(id)]);
  const spec = m.spec;
  let atr = opts.atr;
  if (!atr) { const c1 = (await tw.candles(id, m.symbol, "1m", 120)).map(toC); atr = atrSeries(c1, 14).at(-1) ?? undefined; }
  if (!atr || !Number.isFinite(atr)) return { ok: false as const, error: "Not enough candle data to size the stop." };
  const minDist = Math.max(spec.point * 10, (spec.stopsLevel || 0) * spec.point * 1.5, (price.ask - price.bid) * 2);
  const sd = Math.max(Number(s.slAtrMult) * atr, minDist);
  const entry = side === "buy" ? price.ask : price.bid;
  const sl = side === "buy" ? entry - sd : entry + sd, tp = side === "buy" ? entry + sd * Number(s.tpStopMult) : entry - sd * Number(s.tpStopMult);
  const tickValue = price.lossTickValue ?? price.profitTickValue ?? null;
  if (!tickValue || !spec.tickSize) return { ok: false as const, error: "Broker tick value unavailable; cannot size the lot safely." };
  const lossPerLot = (sd / spec.tickSize) * tickValue;
  const riskBudget = info.equity * Number(s.maxBasketRiskPct) / 100;
  const cap = Math.min(Number(opts.forRobot ? s.lotSize : s.maxLotSize), spec.maxVolume);
  const step = spec.volumeStep || 0.01;
  let lot = Math.floor((riskBudget / lossPerLot) / step + 1e-9) * step;
  lot = Math.min(lot, cap);
  const dec = Math.max(0, (String(step).split(".")[1] || "").length);
  const minLotRisk = lossPerLot * spec.minVolume;
  const out = { symbol: m.symbol, side, entry, stopLoss: sl.toFixed(spec.digits), takeProfit: tp.toFixed(spec.digits), currency: info.currency, riskBudget: Number(riskBudget.toFixed(2)), minLotRisk: Number(minLotRisk.toFixed(2)), stopDistance: Number(sd.toFixed(spec.digits)) };
  // Robot on a small demo balance: use the broker minimum lot instead of skipping, if its risk stays within the demo cap.
  if (opts.forRobot && lot < spec.minVolume - 1e-9 && minLotRisk <= info.equity * DEMO_BOT_LIMITS.minLotMaxRiskPct / 100) lot = spec.minVolume;
  if (lot < spec.minVolume - 1e-9) return { ok: false as const, ...out, volume: spec.minVolume.toFixed(dec), error: `Account too small for ${m.symbol} right now: the smallest lot (${spec.minVolume}) risks about ${minLotRisk.toFixed(2)} ${info.currency} at this stop, more than ${opts.forRobot ? `${DEMO_BOT_LIMITS.minLotMaxRiskPct}% of equity (robot demo cap)` : `your risk limit of ${riskBudget.toFixed(2)} ${info.currency} (${s.maxBasketRiskPct}% of equity)`}.` };
  return { ok: true as const, ...out, volume: lot.toFixed(dec), risk: Number((lossPerLot * lot).toFixed(2)) };
}

async function aiAgrees(base: TickwireBase, dir: "buy" | "sell"): Promise<{ ok: boolean; note: string }> {
  // AI is optional: with no AI key, or while the AI is failing, the robot trades on strategy rules alone (no waiting).
  if (!(await aiKeyAvailable())) return { ok: true, note: "no AI key — strategy rules only" };
  if (aiFailUntil > Date.now()) return { ok: true, note: "AI paused after an error — strategy rules only" };
  let a = aiCache.get(base);
  if (!a || Date.now() - a.at > 15 * 60_000) {
    const r = await analyzeWithAi(base, { timeoutMs: 15_000 }).catch((e) => ({ ok: false as const, error: e instanceof Error ? e.message : "error" }));
    if (!r.ok) { aiFailUntil = Date.now() + 10 * 60_000; addLog({ kind: "info", text: `AI unavailable, trading on rules only for 10 min: ${String(r.error).slice(0, 160)}` }); return { ok: true, note: "AI unavailable — strategy rules only" }; }
    a = { at: Date.now(), bias: r.analysis.bias, confidence: r.analysis.confidence, model: r.underlyingModel || r.model }; aiCache.set(base, a);
  }
  const against = (dir === "buy" && a.bias === "bearish") || (dir === "sell" && a.bias === "bullish");
  if (against && a.confidence >= 0.6) return { ok: false, note: `AI (${a.model}) is ${a.bias} ${Math.round(a.confidence * 100)}%` };
  return { ok: true, note: `AI ${a.bias} ${Math.round(a.confidence * 100)}%` };
}

export async function tick() {
  if (!bot.running || bot.busy || !tickwireConfigured()) return;
  bot.busy = true;
  try {
    const id = tickwireConfig().accountId; const s = await safeSettings(); const now = Date.now();
    bot.lastTickAt = new Date().toISOString();
    const positions = await tw.positions(id);
    // Safety: any XAUUSD/BTCUSD position without a stop loss gets one (ATR-based), so nothing runs unprotected.
    for (const p of positions) {
      const b = baseOfBrokerSymbol(p.symbol);
      if (!b || (p.stopLoss != null && p.stopLoss > 0) || (protectTried.get(p.id) ?? 0) > now - 5 * 60_000) continue;
      protectTried.set(p.id, now);
      try {
        const [price, spec] = await Promise.all([tw.price(id, p.symbol), tw.spec(id, p.symbol)]);
        const atr = atrSeries((await tw.candles(id, p.symbol, "1m", 120)).map(toC), 14).at(-1);
        if (!atr || !Number.isFinite(atr)) continue;
        const sd = Math.max(Number(s.slAtrMult) * atr, spec.point * 10, (spec.stopsLevel || 0) * spec.point * 1.5, (price.ask - price.bid) * 2);
        const isSell = p.type.endsWith("SELL");
        const slv = Number((isSell ? price.ask + sd : price.bid - sd).toFixed(spec.digits));
        const r = await modifyTickwirePosition(p.id, slv, p.takeProfit ?? null, `bot-protect-${p.id}-${Math.floor(now / 300_000)}`);
        addLog({ kind: r.ok ? "trade" : "error", symbol: p.symbol, text: r.ok ? `Added missing stop loss ${slv} to ${isSell ? "SELL" : "BUY"} ${p.volume}.` : `Could not add stop loss: ${r.message}` });
      } catch (e) { addLog({ kind: "error", symbol: p.symbol, text: `Could not add stop loss: ${e instanceof Error ? e.message.slice(0, 160) : "error"}` }); }
    }
    // Time exit for robot trades.
    for (const p of positions) {
      if (!isBotComment(p.comment) || !baseOfBrokerSymbol(p.symbol)) continue;
      if (now - Date.parse(p.time) >= s.timeExitMinutes * 60_000) {
        const r = await closeTickwirePosition(p.id, `bot-exit-${p.id}`);
        addLog({ kind: r.ok ? "trade" : "error", symbol: p.symbol, text: r.ok ? `Closed after ${s.timeExitMinutes} min (profit ${p.profit}).` : `Time-exit close failed: ${r.message}` });
      }
    }
    for (const base of bot.symbols) {
      try {
        const m = await getMarket(base); if (!m.symbol) { bot.status[base] = m.error || "Not available"; continue; }
        const openHere = positions.filter((p) => baseOfBrokerSymbol(p.symbol) === base).length;
        if (openHere >= DEMO_BOT_LIMITS.maxPerSymbol) { bot.status[base] = `${openHere} trades open on ${m.symbol} (max ${DEMO_BOT_LIMITS.maxPerSymbol}) — managing`; continue; }
        const inTrade = openHere > 0 ? ` (${openHere} open)` : "";
        const [r1, r5] = await Promise.all([tw.candles(id, m.symbol, "1m", 120), tw.candles(id, m.symbol, "5m", 320)]);
        const c1 = r1.map(toC).filter((c) => c.timeMs + 60_000 <= now - 1000), c5 = r5.map(toC).filter((c) => c.timeMs + 300_000 <= now - 1000);
        const cand = detectSetup(c1, c5) ?? detectScalp(c1);
        if (!cand) { bot.status[base] = `Watching ${m.symbol}${inTrade} — scanning for the next scalp`; continue; }
        if (bot.lastCandle[base] === cand.candleTimeMs) continue;
        bot.lastCandle[base] = cand.candleTimeMs;
        let aiNote = "";
        if (bot.useAi) { const a = await aiAgrees(base, cand.direction); aiNote = ` · ${a.note}`; if (!a.ok) { bot.status[base] = `Skipped ${cand.direction} — ${a.note}`; addLog({ kind: "skip", symbol: m.symbol, text: `Skipped ${cand.direction.toUpperCase()}: ${a.note}.` }); continue; } }
        const plan = await planTrade(base, cand.direction, { atr: cand.atr, forRobot: true });
        if (!plan.ok) { bot.status[base] = "Skipped — see log"; addLog({ kind: "skip", symbol: m.symbol, text: `Skipped ${cand.direction.toUpperCase()}: ${plan.error}` }); continue; }
        const r = await placeTickwireOrder({ base, side: cand.direction, volume: plan.volume, stopLoss: plan.stopLoss, takeProfit: plan.takeProfit, idempotencyKey: `bot-${base}-${cand.candleTimeMs}`, source: "engine" });
        bot.status[base] = r.ok ? `Opened ${cand.direction.toUpperCase()} ${plan.volume}` : "Order blocked — see log";
        addLog({ kind: r.ok ? "trade" : "skip", symbol: m.symbol, text: r.ok ? `${cand.direction.toUpperCase()} ${plan.volume} lot at ${r.result?.price ?? plan.entry}, SL ${plan.stopLoss}, TP ${plan.takeProfit} (risk ≈ ${plan.risk} ${plan.currency})${aiNote}.` : `${cand.direction.toUpperCase()} not placed: ${r.message}` });
      } catch (e) { bot.status[base] = "Error — see log"; addLog({ kind: "error", symbol: base, text: e instanceof Error ? e.message.slice(0, 200) : "error" }); }
    }
  } catch (e) { addLog({ kind: "error", text: e instanceof Error ? e.message.slice(0, 200) : "error" }); }
  finally { bot.busy = false; }
}

let started = false;
export function startTickwireBotLoop() {
  if (started) return; started = true;
  getKv<{ running: boolean; symbols: TickwireBase[]; useAi: boolean; startedAt: string | null }>("tw_bot").then((v) => {
    if (v?.running) { bot.running = true; bot.symbols = v.symbols?.length ? v.symbols : bot.symbols; bot.useAi = v.useAi !== false; bot.startedAt = v.startedAt; addLog({ kind: "info", text: "Robot resumed after a server restart." }); }
  }).catch(() => undefined);
  const t = setInterval(() => void tick(), TICK_MS); t.unref?.();
}
