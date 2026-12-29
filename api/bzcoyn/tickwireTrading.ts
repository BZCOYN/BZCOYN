/**
 * BZCOYN ⇄ Tickwire demo execution. Every order passes the SAME code risk gate
 * (`evaluateRiskGate`) plus Tickwire hard stops: demo-only, expected login/server,
 * XAUUSD/BTCUSD only, mandatory SL, emergency stop. Cached verification/specs,
 * coalesced reads and non-blocking KV keep the hot path fast without skipping checks.
 */
import type { SettingsDTO, Provider } from "../../contracts/bzcoyn";
import { callModel, getOpenRouterKey, parseJsonFromText, providerKeyConfigured } from "./ai";
import { DEFAULT_SETTINGS, DEMO_BOT_LIMITS, EAGLE_ROBOT_BASES, ORDER_COMMENT, SPREAD_LIMIT_POINTS, isBrokerSessionOpen } from "./config";
import { evaluateRiskGate } from "./risk";
import { getEconomicNews, scalpDayLockState } from "./scalpRisk";
import type { FxPosition, FxQuote, FxSymbolSpec } from "./fxapis";
import { emergencyMemoryOverride, getKv, getModelRolesSafe, getSettings, logAudit, setKv } from "./store";
import { johannesburgDayStartIso, RegimeSchema } from "./policy";
import { cachedLoad, invalidateCache } from "./cache";
import {
  tw, tickwireConfig, tickwireConfigured, TickwireError, resolveBrokerSymbol, baseOfBrokerSymbol, TW_SUCCESS_CODES,
  keyKind, tickwireVarPresence, EventDeduper, verifyTickwireSignature,
  type TwAccountInfo, type TwPosition, type TwPrice, type TwSpec, type TwHealth, type TwDeal, type TickwireBase,
} from "./tickwire";

export interface DemoVerification {
  ok: boolean; reasons: string[];
  isDemo: boolean | null; loginMatches: boolean | null; serverMatches: boolean | null;
  connected: boolean | null; tradeAllowed: boolean | null; investorMode: boolean | null;
  info: TwAccountInfo | null; health: TwHealth | null; state: string | null; connectionStatus: string | null;
}

/** Verify the configured Tickwire account is the expected DEMO account and is connected. Parallel broker reads. */
export async function verifyDemoAccount(): Promise<DemoVerification> {
  const c = tickwireConfig(); const reasons: string[] = [];
  const out: DemoVerification = { ok: false, reasons, isDemo: null, loginMatches: null, serverMatches: null, connected: null, tradeAllowed: null, investorMode: null, info: null, health: null, state: null, connectionStatus: null };
  if (!tickwireConfigured()) { reasons.push("TICKWIRE_API_KEY and TICKWIRE_ACCOUNT_ID must be set."); return out; }
  if (!c.expectedLogin) reasons.push("TICKWIRE_EXPECTED_LOGIN is not set.");
  if (!c.expectedServer) reasons.push("TICKWIRE_EXPECTED_SERVER is not set.");

  const [accR, healthR, infoR] = await Promise.allSettled([
    tw.account(c.accountId, 6_500),
    tw.health(c.accountId, 6_500),
    tw.info(c.accountId, 6_500),
  ]);
  const acc = accR.status === "fulfilled" ? accR.value : null;
  if (acc) { out.state = acc.state; out.connectionStatus = acc.connectionStatus; }
  else reasons.push("Account state could not be read from Tickwire.");
  out.health = healthR.status === "fulfilled" ? healthR.value : { status: "down", connected: false, reasons: [] };
  out.connected = out.health.connected === true && acc?.connectionStatus === "CONNECTED";
  if (!out.connected) reasons.push(`Tickwire terminal is not connected (state ${out.state ?? "?", acc ? out.connectionStatus : "unreachable"}, health ${out.health.status}).`);
  if (infoR.status === "fulfilled") out.info = infoR.value;
  else reasons.push("Account information unavailable from Tickwire.");

  const info = out.info;
  if (info) {
    out.isDemo = info.type === "ACCOUNT_TRADE_MODE_DEMO";
    if (!out.isDemo) reasons.push(`Account is not a demo account (terminal reports ${info.type || "unknown"}). BZCOYN never trades live money through Tickwire.`);
    out.loginMatches = c.expectedLogin ? String(info.login) === c.expectedLogin : null;
    if (out.loginMatches === false) reasons.push("Account login does not match TICKWIRE_EXPECTED_LOGIN.");
    const server = info.server || acc?.server || "";
    out.serverMatches = c.expectedServer ? server.toLowerCase() === c.expectedServer.toLowerCase() : null;
    if (out.serverMatches === false) reasons.push("Account server does not match TICKWIRE_EXPECTED_SERVER.");
    out.tradeAllowed = info.tradeAllowed; out.investorMode = info.investorMode ?? null;
    if (!info.tradeAllowed) reasons.push("Broker reports trading is not allowed on this login.");
    if (info.investorMode) reasons.push("Connected with the investor (read-only) password; trading is impossible.");
  }
  out.ok = reasons.length === 0;
  return out;
}

/** Coalesced short-lived verification (10s TTL, single-flight) — verified OK states only are cached. */
export function verifyDemoAccountCached(ttlMs = 10_000): Promise<DemoVerification> {
  return cachedLoad("tw:verify", ttlMs, verifyDemoAccount, { timeoutMs: 9_000, staleForMs: 0, cacheIf: (v) => v.ok });
}

const symbolCache = { at: 0, list: [] as string[] };
async function brokerSymbols(): Promise<string[]> {
  if (Date.now() - symbolCache.at < 10 * 60_000 && symbolCache.list.length) return symbolCache.list;
  symbolCache.list = await tw.symbols(tickwireConfig().accountId, 8_000); symbolCache.at = Date.now(); return symbolCache.list;
}
export async function resolveAllowed(base: string): Promise<string | null> {
  const c = tickwireConfig(); const b = base.toUpperCase();
  // Eagle Way core pairs are always resolvable when the broker lists them; env TICKWIRE_SYMBOLS can extend for admin use.
  if (!(c.symbols as string[]).includes(b) && !(EAGLE_ROBOT_BASES as readonly string[]).includes(b)) return null;
  return resolveBrokerSymbol(b, await brokerSymbols());
}

export function toFxQuote(p: TwPrice, spec: TwSpec | null, nowMs = Date.now()): FxQuote {
  const ageMs = Math.max(0, nowMs - Date.parse(p.time));
  const point = spec?.point || null;
  const fresh = Number.isFinite(ageMs) && ageMs <= 120_000;
  const sessionOpen = isBrokerSessionOpen(p.symbol, new Date(nowMs));
  const modeOpen = spec?.tradeMode ? spec.tradeMode !== "SYMBOL_TRADE_MODE_DISABLED" : true;
  return { symbol: p.symbol, status: "ok", bid: String(p.bid), ask: String(p.ask), spread: point ? Math.round((p.ask - p.bid) / point) : null, digits: spec?.digits ?? null, observedAt: p.time, ageMs: Number.isFinite(ageMs) ? ageMs : null, stale: !fresh || ageMs > 20_000, marketOpen: sessionOpen && modeOpen && fresh };
}
export function toFxPosition(p: TwPosition): FxPosition {
  return { id: p.id, brokerPositionId: p.id, symbol: p.symbol, side: p.type === "POSITION_TYPE_SELL" ? "sell" : "buy", volume: String(p.volume), openPrice: String(p.openPrice), currentPrice: p.currentPrice == null ? null : String(p.currentPrice), stopLoss: p.stopLoss == null ? null : String(p.stopLoss), takeProfit: p.takeProfit == null ? null : String(p.takeProfit), swap: String(p.swap ?? 0), profit: String(p.profit ?? 0), openedAt: p.time, observedAt: new Date().toISOString() };
}

export async function safeSettings(): Promise<SettingsDTO> {
  try { return await getSettings(); }
  catch { return { ...DEFAULT_SETTINGS, symbols: [...DEFAULT_SETTINGS.symbols], liveTradingEnabled: false, emergencyStop: emergencyMemoryOverride, updatedAt: new Date().toISOString() } as SettingsDTO; }
}

export function getSpecCached(symbol: string): Promise<TwSpec> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:spec:${symbol}`, 5 * 60_000, () => tw.spec(id, symbol, 6_000), { timeoutMs: 7_000, staleForMs: 60 * 60_000 });
}

export function getPositionsCached(ttlMs = 2_500): Promise<TwPosition[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad("tw:positions", ttlMs, () => tw.positions(id, 6_000), { timeoutMs: 7_000, staleForMs: 20_000 });
}

export function getTodayDealsCached(ttlMs = 15_000): Promise<TwDeal[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad("tw:deals:today", ttlMs, () => tw.deals(id, johannesburgDayStartIso(), new Date(Date.now() + 60_000).toISOString(), 7_000), { timeoutMs: 8_000, staleForMs: 15 * 60_000 });
}

export async function getMarket(base: TickwireBase) {
  const id = tickwireConfig().accountId; const symbol = await resolveAllowed(base);
  if (!symbol) return { base, symbol: null, quote: null, spec: null, tickValue: null, rawPrice: null, error: `${base} is not available on this broker account.` };
  const [priceR, specR] = await Promise.allSettled([tw.price(id, symbol, 6_000), getSpecCached(symbol)]);
  if (priceR.status !== "fulfilled") return { base, symbol, quote: null, spec: null, tickValue: null, rawPrice: null, error: "Broker quote did not answer in time." };
  const price = priceR.value, spec = specR.status === "fulfilled" ? specR.value : null;
  return { base, symbol, quote: toFxQuote(price, spec), spec, tickValue: price.lossTickValue ?? price.profitTickValue ?? null, rawPrice: price, error: null };
}

export function getMarketCached(base: TickwireBase, ttlMs = 2_500) {
  return cachedLoad(`tw:market:${base}`, ttlMs, () => getMarket(base), { timeoutMs: 9_000, staleForMs: 45_000 });
}

export async function getManagedPositions() {
  const all = await getPositionsCached(2_500);
  return all.filter((p) => baseOfBrokerSymbol(p.symbol) !== null);
}

export interface TwOrderOutcome { ok: boolean; state: "filled" | "rejected" | "not_sent" | "unknown"; code?: string; message: string; reasons?: string[]; result?: { orderId: string | null; positionId: string | null; price: number | null; stringCode: string; numericCode: number; outcome: string | null; replayed: boolean } }

const recentOrders = new Map<string, TwOrderOutcome>();
const memoryTradeStats = { day: "", entries: 0, realized: 0 };
function noteMemoryFill() {
  const day = new Date().toISOString().slice(0, 10);
  if (memoryTradeStats.day !== day) { memoryTradeStats.day = day; memoryTradeStats.entries = 0; memoryTradeStats.realized = 0; }
  memoryTradeStats.entries += 1;
}

/** Demo market order with mandatory SL/TP through the risk gate. Fast cached verification, non-blocking KV. */
export async function placeTickwireOrder(p: {
  base: string; side: "buy" | "sell"; volume: string; stopLoss: string; takeProfit?: string; idempotencyKey: string;
  source?: "manual" | "engine"; prefetched?: { price: TwPrice; spec?: TwSpec | null; at: number };
}): Promise<TwOrderOutcome> {
  const c = tickwireConfig(); const id = c.accountId;
  const isRobot = p.source === "engine";
  const prev = recentOrders.get(p.idempotencyKey) || await getKv<TwOrderOutcome>(`tw_order:${p.idempotencyKey}`);
  if (prev) return { ...prev, message: `${prev.message} (existing idempotent order, not re-sent)` };

  const v = await verifyDemoAccountCached(12_000);
  if (!v.ok) return { ok: false, state: "not_sent", code: "DEMO_VERIFICATION_FAILED", message: v.reasons.join(" "), reasons: v.reasons };
  const symbol = await resolveAllowed(p.base);
  if (!symbol) return { ok: false, state: "not_sent", code: "SYMBOL_NOT_ALLOWED", message: "Only XAUUSD and BTCUSD can be traded." };
  if (isRobot && !isBrokerSessionOpen(p.base)) {
    return { ok: false, state: "not_sent", code: "MARKET_CLOSED", message: `Market is closed for ${p.base}; no order sent.` };
  }
  const base = await safeSettings();
  // Robot scalp orders ALWAYS enforce hard caps: 0.01 lot ceiling, 1 per symbol, daily loss %, news guard.
  // There is no KV flag that can disable daily loss or news protection for robot orders.
  const s0 = isRobot
    ? {
        ...base,
        lotSize: String(DEMO_BOT_LIMITS.maxLotSize),
        maxLotSize: String(DEMO_BOT_LIMITS.maxLotSize),
        maxPerSymbol: DEMO_BOT_LIMITS.maxPerSymbol,
        maxPositions: DEMO_BOT_LIMITS.maxPositions,
        maxDailyTrades: DEMO_BOT_LIMITS.maxDailyTrades,
        maxBasketRiskPct: String(DEMO_BOT_LIMITS.maxBasketRiskPct),
        dailyLossPct: String(DEMO_BOT_LIMITS.dailyLossPct),
        maxMarginUsagePct: String(DEMO_BOT_LIMITS.maxMarginUsagePct),
        minFreeMarginPct: String(DEMO_BOT_LIMITS.minFreeMarginPct),
        skipNews: true,
      }
    : base;
  const s = SPREAD_LIMIT_POINTS[p.base.toUpperCase()] != null
    ? { ...s0, maxSpreadPoints: Math.max(s0.maxSpreadPoints, SPREAD_LIMIT_POINTS[p.base.toUpperCase()]) }
    : s0;

  let price: TwPrice, spec: TwSpec, positionsRaw: TwPosition[];
  try {
    const usePre = p.prefetched && Date.now() - p.prefetched.at < 10_000 && p.prefetched.price.symbol === symbol;
    const [pr, sr, posR] = await Promise.allSettled([
      usePre ? Promise.resolve(p.prefetched!.price) : tw.price(id, symbol, 6_000),
      p.prefetched?.spec ? Promise.resolve(p.prefetched.spec) : getSpecCached(symbol),
      getPositionsCached(1_500),
    ]);
    if (pr.status !== "fulfilled" || sr.status !== "fulfilled" || posR.status !== "fulfilled") {
      return { ok: false, state: "not_sent", code: "BROKER_DATA_UNAVAILABLE", message: "Fresh broker price, specification or positions were unavailable; order not sent." };
    }
    price = pr.value; spec = sr.value; positionsRaw = posR.value;
  } catch (e) {
    return { ok: false, state: "not_sent", code: "BROKER_DATA_UNAVAILABLE", message: e instanceof Error ? e.message : "Broker data unavailable." };
  }

  const quote = toFxQuote(price, spec), positions = positionsRaw.map(toFxPosition), info = v.info!;
  const vol = Number(p.volume), sl = Number(p.stopLoss), entry = p.side === "buy" ? price.ask : price.bid;
  const deals = await getTodayDealsCached(15_000).catch(() => null);
  let todayNew = memoryTradeStats.day === new Date().toISOString().slice(0, 10) ? memoryTradeStats.entries : 0;
  let todayRealized = memoryTradeStats.day === new Date().toISOString().slice(0, 10) ? memoryTradeStats.realized : 0;
  const dealsOk = deals !== null;
  if (deals) {
    todayNew = 0; todayRealized = 0;
    for (const d of deals) {
      if (d.entryType === "DEAL_ENTRY_IN" && (d.type === "DEAL_TYPE_BUY" || d.type === "DEAL_TYPE_SELL")) todayNew += 1;
      if (d.type === "DEAL_TYPE_BUY" || d.type === "DEAL_TYPE_SELL") todayRealized += (d.profit || 0) + (d.commission || 0) + (d.swap || 0);
    }
  } else if (!isRobot) {
    return { ok: false, state: "not_sent", code: "DEALS_UNAVAILABLE", message: "Today's deal history could not be read; daily caps cannot be verified." };
  }

  const tickValue = price.lossTickValue ?? price.profitTickValue ?? null;
  const worst = tickValue && spec.tickSize ? (Math.abs(entry - sl) / spec.tickSize) * tickValue * vol : null;
  const basket = positionsRaw.reduce((sum, q) => {
    if (q.stopLoss == null || !tickValue || baseOfBrokerSymbol(q.symbol) !== baseOfBrokerSymbol(symbol)) return sum;
    return sum + (Math.abs((q.currentPrice ?? q.openPrice) - q.stopLoss) / spec.tickSize) * tickValue * q.volume;
  }, 0);
  let marginNeed: number | null = null;
  try { marginNeed = (await tw.margin(id, { type: p.side === "buy" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL", symbol, volume: vol, openPrice: entry }, 4_000)).margin ?? null; } catch { marginNeed = null; }
  // Fallback margin estimate from broker contract size & leverage when /calculate-margin is slow.
  if (marginNeed == null && spec.contractSize > 0) marginNeed = (vol * spec.contractSize * entry) / Math.max(info.leverage || 100, 1);

  const fxSpec: FxSymbolSpec = { name: symbol, description: "", digits: spec.digits, contractSize: spec.contractSize, volumeMin: spec.minVolume, volumeMax: spec.maxVolume, volumeStep: spec.volumeStep, tradable: true, currencyBase: "", currencyProfit: "" };
  const newsEvents = s.skipNews ? await getEconomicNews().catch(() => null) : [];
  // Day-start equity = current balance minus today's closed trade net (balance excludes floating P&L).
  const dayStartEquity = Math.max(1, info.balance - todayRealized);
  const dailyHalted = isRobot && Boolean(scalpDayLockState.current?.lossLocked || scalpDayLockState.current?.targetLocked);
  const risk = evaluateRiskGate({
    settings: s, environment: "demo", engineSource: p.source || "manual", engineRunning: true, aiReady: true, emergencyStop: s.emergencyStop || emergencyMemoryOverride,
    dailyHalted, todayNewTrades: todayNew, startEquity: dayStartEquity, currentEquity: info.equity,
    openPositions: positions, quote, symbolSpec: fxSpec, symbol, side: p.side, volume: p.volume, stopLoss: p.stopLoss, takeProfit: p.takeProfit,
    newsEvents, margin: String(info.margin), freeMargin: String(info.freeMargin), estimatedOrderMargin: marginNeed, worstCaseOrderLoss: worst, basketWorstCaseLoss: basket,
  });
  if (!dealsOk && isRobot) risk.reasons.push("Today's deal history could not be read; daily loss cap cannot be verified (fail-safe).");
  if (marginNeed == null) risk.reasons.push("Margin could not be estimated for this order (fail-safe).");
  if (worst == null) risk.reasons.push("Stop-loss risk could not be calculated from the broker tick value (fail-safe).");
  if (spec.volumeStep && Math.abs(vol / spec.volumeStep - Math.round(vol / spec.volumeStep)) > 1e-6) risk.reasons.push(`Volume must be a multiple of ${spec.volumeStep}.`);
  const reasons = [...new Set(risk.reasons)];
  if (reasons.length) return { ok: false, state: "not_sent", code: "RISK_BLOCKED", message: reasons.join(" "), reasons };

  const body: Record<string, unknown> = { actionType: p.side === "buy" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL", symbol, volume: vol, stopLoss: Number(sl.toFixed(spec.digits)), comment: ORDER_COMMENT };
  if (p.takeProfit) body.takeProfit = Number(Number(p.takeProfit).toFixed(spec.digits));
  let out: TwOrderOutcome;
  try {
    const r = await tw.trade(id, body, p.idempotencyKey, isRobot ? "BZCOYN robot demo order" : "BZCOYN manual demo order", 35_000);
    const okCode = TW_SUCCESS_CODES.has(r.numericCode) && r.outcome !== "rejected" && r.outcome !== "unknown";
    out = { ok: okCode, state: r.outcome === "unknown" ? "unknown" : okCode ? "filled" : "rejected", code: r.stringCode, message: r.outcome === "unknown" ? "Order outcome unknown — check positions before retrying; do not resend with a new key." : r.message,
      result: { orderId: r.orderId ?? null, positionId: r.positionId ?? null, price: r.price ?? null, stringCode: r.stringCode, numericCode: r.numericCode, outcome: r.outcome ?? null, replayed: Boolean(r.replayed) } };
    if (okCode) { noteMemoryFill(); invalidateCache("tw:positions"); invalidateCache("tw:deals"); }
  } catch (e) {
    const te = e instanceof TickwireError ? e : null;
    out = { ok: false, state: te && te.status >= 500 ? "unknown" : "rejected", code: te?.code || "ERROR", message: te ? te.message : "Unexpected order error — check positions before retrying." };
  }
  recentOrders.set(p.idempotencyKey, out); if (recentOrders.size > 500) recentOrders.delete(recentOrders.keys().next().value as string);
  void setKv(`tw_order:${p.idempotencyKey}`, out);
  void logAudit("session", "tickwire_order", `${p.side} ${p.volume} ${symbol} SL ${p.stopLoss} TP ${p.takeProfit || "-"} → ${out.state} ${out.code || ""}`);
  return out;
}

async function positionAction(positionId: string, body: Record<string, unknown>, key: string, reason: string): Promise<TwOrderOutcome> {
  const c = tickwireConfig(); const v = await verifyDemoAccountCached(15_000);
  if (!v.ok) return { ok: false, state: "not_sent", code: "DEMO_VERIFICATION_FAILED", message: v.reasons.join(" "), reasons: v.reasons };
  const pos = (await getPositionsCached(2_000)).find((p) => p.id === positionId);
  if (!pos) return { ok: false, state: "not_sent", code: "POSITION_NOT_FOUND", message: "Position not found on the Tickwire account." };
  if (!baseOfBrokerSymbol(pos.symbol)) return { ok: false, state: "not_sent", code: "SYMBOL_NOT_ALLOWED", message: "BZCOYN only manages XAUUSD and BTCUSD positions." };
  try {
    const r = await tw.trade(c.accountId, { ...body, positionId }, key, reason, 30_000);
    const ok = TW_SUCCESS_CODES.has(r.numericCode) && r.outcome !== "rejected" && r.outcome !== "unknown";
    if (ok) { invalidateCache("tw:positions"); invalidateCache("tw:deals"); }
    void logAudit("session", "tickwire_position", `${String(body.actionType)} ${positionId} → ${r.stringCode}`);
    return { ok, state: r.outcome === "unknown" ? "unknown" : ok ? "filled" : "rejected", code: r.stringCode, message: r.message, result: { orderId: r.orderId ?? null, positionId: r.positionId ?? null, price: r.price ?? null, stringCode: r.stringCode, numericCode: r.numericCode, outcome: r.outcome ?? null, replayed: Boolean(r.replayed) } };
  } catch (e) { const te = e instanceof TickwireError ? e : null; return { ok: false, state: te && te.status >= 500 ? "unknown" : "rejected", code: te?.code || "ERROR", message: te ? te.message : "Unexpected error." }; }
}
/** Closing always reduces risk, so only demo verification and symbol checks apply. */
export function closeTickwirePosition(positionId: string, key: string) { return positionAction(positionId, { actionType: "POSITION_CLOSE_ID" }, key, "BZCOYN close"); }
/** SL can be moved but never removed. */
export function modifyTickwirePosition(positionId: string, stopLoss: number, takeProfit: number | null, key: string) {
  if (!Number.isFinite(stopLoss) || stopLoss <= 0) return Promise.resolve<TwOrderOutcome>({ ok: false, state: "not_sent", code: "SL_REQUIRED", message: "A stop loss is mandatory." });
  return positionAction(positionId, { actionType: "POSITION_MODIFY", stopLoss, ...(takeProfit ? { takeProfit } : {}) }, key, "BZCOYN modify SL/TP");
}

// ---- Status monitoring ----
export const twMonitor = { lastEventAt: null as string | null, lastHealthEvent: null as unknown, recent: [] as { id: string; type: string; at: string }[], duplicates: 0, rejected: 0 };

/** Public-safe status: booleans and states only, cached 15s so public checks cannot overload the bridge. */
export async function publicTickwireStatus() {
  const c = tickwireConfig();
  const base = { variables: tickwireVarPresence(), apiKeyKind: keyKind(c.apiKey), tradingKeyKind: keyKind(c.tradingKey), symbolsAllowed: c.symbols, webhookPath: c.webhookPath, webhookSecretSet: Boolean(c.webhookSecret), webhookLastEventAt: twMonitor.lastEventAt, liveTrading: "disabled (demo only)" as const };
  const ai = await aiModelsPublic().catch(() => null);
  if (!tickwireConfigured()) return { ...base, ai, api: { ok: false, error: "TICKWIRE_API_KEY and TICKWIRE_ACCOUNT_ID must be set." } };
  try {
    const [v, symbols] = await Promise.all([verifyDemoAccountCached(15_000), brokerSymbols().catch(() => [] as string[])]);
    return { ...base, ai, api: { ok: true }, account: { state: v.state, connectionStatus: v.connectionStatus, health: v.health?.status ?? null, connected: v.connected, isDemo: v.isDemo, loginMatches: v.loginMatches, serverMatches: v.serverMatches, tradeAllowed: v.tradeAllowed, verified: v.ok, problems: v.reasons }, brokerSymbols: Object.fromEntries(c.symbols.map((b) => [b, resolveBrokerSymbol(b, symbols)])) };
  } catch (e) {
    const te = e instanceof TickwireError ? e : null;
    return { ...base, ai, api: { ok: false, status: te?.status ?? null, code: te?.code ?? "ERROR", error: te?.message ?? "Unexpected error", requestId: te?.requestId ?? null } };
  }
}

// ---- Webhook receiver ----
const deduper = new EventDeduper();
export async function handleTickwireWebhook(raw: string, h: (n: string) => string | undefined): Promise<{ status: number; body: Record<string, unknown> }> {
  const c = tickwireConfig();
  if (!c.webhookSecret) return { status: 503, body: { error: "webhook secret not configured" } };
  const check = verifyTickwireSignature(c.webhookSecret, { timestamp: h("x-tickwire-timestamp"), signature: h("x-tickwire-signature"), signatures: h("x-tickwire-signatures") }, raw);
  if (!check.ok) { twMonitor.rejected += 1; return { status: 401, body: { error: "invalid signature", reason: check.reason } }; }
  let evt: { id?: string; type?: string; created_at?: string; data?: Record<string, unknown> };
  try { evt = JSON.parse(raw); } catch { return { status: 400, body: { error: "invalid JSON" } }; }
  const eventId = h("x-tickwire-event-id") || h("webhook-id") || evt.id || "";
  const type = h("x-tickwire-event") || evt.type || "unknown";
  if (!eventId) return { status: 400, body: { error: "missing event id" } };
  if (deduper.has(eventId)) { twMonitor.duplicates += 1; return { status: 200, body: { ok: true, duplicate: true } }; }
  const persisted = await getKv<{ at: string }>(`tw_evt:${eventId}`).catch(() => null);
  if (persisted) { deduper.add(eventId); twMonitor.duplicates += 1; return { status: 200, body: { ok: true, duplicate: true } }; }
  deduper.add(eventId);
  await setKv(`tw_evt:${eventId}`, { at: new Date().toISOString() }).catch(() => undefined);
  twMonitor.lastEventAt = new Date().toISOString();
  twMonitor.recent.unshift({ id: eventId, type, at: twMonitor.lastEventAt }); if (twMonitor.recent.length > 20) twMonitor.recent.length = 20;
  return { status: 200, body: { ok: true } };
}

// ---- AI market read on Tickwire data (optional; never places orders) ----

const aiMem = { day: "", count: 0 };
const AI_DAILY_CAP_FALLBACK = 60;
const FREE_FALLBACKS = ["google/gemma-4-31b-it:free", "openrouter/free"];

export async function aiModelsPublic() {
  const r = await getModelRolesSafe();
  const badge = (m: typeof r.primary) => (m ? { provider: m.provider as Provider, modelId: m.modelId, label: m.label } : null);
  const keySet = Boolean(await getOpenRouterKey().catch(() => null));
  return { primary: badge(r.primary), reviewer: badge(r.reviewer), source: r.source, openRouterKeySet: keySet };
}

/** Extra OpenAI-compatible models (any provider): OPENAI_BASE_URL + OPENAI_API_KEY + AI_EXTRA_MODELS="model-a,model-b". Tried first. */
export function extraAiModels(): string[] {
  if (!process.env.OPENAI_API_KEY) return [];
  return (process.env.AI_EXTRA_MODELS || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 6);
}
export async function aiKeyAvailable() { return extraAiModels().length > 0 || Boolean(await getOpenRouterKey().catch(() => null)); }

export async function analyzeWithAi(base: TickwireBase, opts: { timeoutMs?: number } = {}) {
  const day = new Date().toISOString().slice(0, 10);
  if (aiMem.day !== day) { aiMem.day = day; aiMem.count = 0; }
  if (aiMem.count >= AI_DAILY_CAP_FALLBACK) return { ok: false as const, error: `Daily AI request cap reached (${AI_DAILY_CAP_FALLBACK}). Trading is unaffected.` };
  const roles = await getModelRolesSafe();
  const candidates = [roles.primary, roles.reviewer].filter((m): m is NonNullable<typeof m> => Boolean(m));
  for (const x of extraAiModels().reverse()) candidates.unshift({ ...(candidates[0] || {}), provider: "openai", modelId: x, label: x, priceIn: "0", priceOut: "0" } as (typeof candidates)[number]);
  for (const f of FREE_FALLBACKS) if (!candidates.some((c) => c.modelId === f)) candidates.push({ ...(candidates[0] || {}), provider: "openrouter", modelId: f, label: f, priceIn: "0", priceOut: "0" } as (typeof candidates)[number]);
  aiMem.count += 1;
  if (!candidates.length) return { ok: false as const, error: "No AI model selected." };
  const m = await getMarket(base);
  if (!m.symbol || !m.quote) return { ok: false as const, error: m.error || "No market data." };
  const candles = await tw.candles(tickwireConfig().accountId, m.symbol, "5m", 48);
  const ctx = { symbol: m.symbol, bid: m.quote.bid, ask: m.quote.ask, spreadPoints: m.quote.spread, m5: candles.map((c) => [c.time.slice(11, 16), c.open, c.high, c.low, c.close]) };
  const prompt = `You are an optional market-regime analyst for ${base}. You never place trades. Reply with JSON only: {"market_regime":"trend|range|high_volatility|uncertain","bias":"bullish|bearish|neutral","confidence":0..1,"reasons":[<=4 short strings],"risks":[<=4 short strings],"valid_until":"ISO time about 20 minutes after ${new Date().toISOString()}"}. Data (M5 candles time,open,high,low,close): ${JSON.stringify(ctx).slice(0, 3500)}`;
  const errors: string[] = [];
  for (const role of candidates) {
    if (role.provider !== "openrouter" && !providerKeyConfigured(role.provider as Provider)) { errors.push(`${role.modelId}: ${role.provider} key not set`); continue; }
    try {
      const r = await callModel({ provider: role.provider as Provider, modelId: role.modelId, role: "tickwire-analyst", prompt, priceIn: role.priceIn, priceOut: role.priceOut, maxOutputTokens: 350, timeoutMs: opts.timeoutMs ?? 40_000 });
      const analysis = parseJsonFromText(r.text, RegimeSchema);
      return { ok: true as const, model: role.modelId, underlyingModel: r.underlyingModel || role.modelId, symbol: m.symbol, analysis, note: "AI read only — it does not place or approve orders." };
    } catch (e) { errors.push(`${role.modelId}: ${e instanceof Error ? e.message : "error"}`); }
  }
  return { ok: false as const, error: errors.join(" | ").slice(0, 600) };
}
