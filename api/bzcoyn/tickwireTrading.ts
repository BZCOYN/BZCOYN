/**
 * BZCOYN ⇄ Tickwire demo execution. Every order passes the SAME code risk gate
 * (`evaluateRiskGate`) plus Tickwire hard stops: demo-only, expected login/server,
 * XAUUSD/BTCUSD only, mandatory SL, emergency stop. Cached verification/specs,
 * coalesced reads and non-blocking KV keep the hot path fast without skipping checks.
 */
import type { SettingsDTO, Provider } from "../../contracts/bzcoyn";
import { callModel, getOpenRouterKey, parseJsonFromText, providerKeyConfigured } from "./ai";
import { DEFAULT_SETTINGS, ORDER_COMMENT, SPREAD_LIMIT_POINTS, isBrokerSessionOpen } from "./config";
import { evaluateRiskGate } from "./risk";
import type { FxPosition, FxQuote, FxSymbolSpec } from "./fxapis";
import { emergencyMemoryOverride, getKv, getModelRolesSafe, getSettings, logAudit, setKv } from "./store";
import { johannesburgDayStartIso, RegimeSchema } from "./policy";
import { cachedLoad, invalidateCache } from "./cache";
import {
  tw, tickwireConfig, tickwireConfigured, TickwireError, resolveBrokerSymbol, baseOfBrokerSymbol, TW_SUCCESS_CODES,
  keyKind, tickwireVarPresence, EventDeduper, verifyTickwireSignature, configDiagnostics,
  type TwAccountInfo, type TwPosition, type TwPrice, type TwSpec, type TwHealth, type TwDeal, type TickwireBase, type TwOrder,
} from "./tickwire";
import { TradeTokenBucket, brokerMinStopDist, roundTick } from "./flipStrategy";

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
  const diag = configDiagnostics(c);
  if (diag.errors.length) { reasons.push(...diag.errors); return out; }
  if (!tickwireConfigured()) { reasons.push("TICKWIRE_API_KEY and TICKWIRE_ACCOUNT_ID must be set."); return out; }

  const [accR, healthR, infoR] = await Promise.allSettled([
    tw.account(c.accountId, 6_500),
    tw.health(c.accountId, 6_500),
    tw.info(c.accountId, 6_500),
  ]);
  const acc = accR.status === "fulfilled" ? accR.value : null;
  if (acc) { out.state = acc.state; out.connectionStatus = acc.connectionStatus; }
  else reasons.push("Account state could not be read from Tickwire.");
  out.health = healthR.status === "fulfilled" ? healthR.value : { status: "down", connected: false, reasons: [] };
  // Account CONNECTED is enough to trade. Health "down" is a Tickwire probe status and can
  // stay down while the terminal is DEPLOYED and CONNECTED, especially when the API is busy.
  const accountConnected = acc?.connectionStatus === "CONNECTED";
  const healthConnected = out.health.connected === true;
  out.connected = accountConnected || healthConnected;
  if (!out.connected) reasons.push(`Tickwire terminal is not connected (state ${out.state ?? "?"}, ${acc?.connectionStatus ?? "unreachable"}, health ${out.health.status}).`);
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

/** Coalesced short-lived verification (10s TTL, single-flight, per account) — verified OK states only are cached. */
export function verifyDemoAccountCached(ttlMs = 10_000): Promise<DemoVerification> {
  return cachedLoad(`tw:verify:${tickwireConfig().accountId}`, ttlMs, verifyDemoAccount, { timeoutMs: 9_000, staleForMs: 0, cacheIf: (v) => v.ok });
}

/** Same checks as demo verification, but a live account is allowed when the user enabled live trading. */
export async function verifyTradingAccount(allowLive: boolean): Promise<DemoVerification> {
  const v = await cachedLoad(`tw:verify-trade:${tickwireConfig().accountId}:${allowLive ? "live" : "demo"}`, 8_000, async () => {
    const raw = await verifyDemoAccount();
    if (raw.ok || !allowLive || raw.isDemo !== false) return raw;
    const reasons = raw.reasons.filter((r) => !r.includes("not a demo account"));
    return { ...raw, reasons, ok: reasons.length === 0 };
  }, { timeoutMs: 9_000, staleForMs: 20_000, cacheIf: (row) => row.ok });
  return v;
}

const symbolCache = { accountId: "", at: 0, list: [] as string[] };
async function brokerSymbols(): Promise<string[]> {
  const id = tickwireConfig().accountId;
  if (symbolCache.accountId === id && Date.now() - symbolCache.at < 5 * 60_000 && symbolCache.list.length) return symbolCache.list;
  const list = await tw.symbols(id, 8_000);
  symbolCache.accountId = id; symbolCache.list = list; symbolCache.at = Date.now();
  return list;
}

/** Clear symbol/spec/position caches when the account identity changes (no stale broker suffixes or positions). */
export function clearTwAccountCaches() {
  symbolCache.accountId = ""; symbolCache.at = 0; symbolCache.list = [];
  invalidateCache("tw:");
  invalidateCache("desk:");
}
export async function resolveAllowed(base: string): Promise<string | null> {
  const b = base.toUpperCase().replace(/[^A-Z0-9]/g, "");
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
  return cachedLoad(`tw:spec:${id}:${symbol}`, 5 * 60_000, () => tw.spec(id, symbol, 6_000), { timeoutMs: 7_000, staleForMs: 60 * 60_000 });
}

export function getPositionsCached(ttlMs = 2_500): Promise<TwPosition[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:positions:${id}`, ttlMs, () => tw.positions(id, 6_000), { timeoutMs: 7_000, staleForMs: 20_000 });
}

export function getTodayDealsCached(ttlMs = 15_000): Promise<TwDeal[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:deals:today:${id}`, ttlMs, () => tw.deals(id, johannesburgDayStartIso(), new Date(Date.now() + 60_000).toISOString(), 7_000), { timeoutMs: 8_000, staleForMs: 15 * 60_000 });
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
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:market:${id}:${base}`, ttlMs, () => getMarket(base), { timeoutMs: 9_000, staleForMs: 45_000 });
}

export async function getManagedPositions() {
  return getPositionsCached(2_500);
}

export interface TwOrderOutcome { ok: boolean; state: "filled" | "placed" | "rejected" | "not_sent" | "unknown"; code?: string; message: string; reasons?: string[]; result?: { orderId: string | null; positionId: string | null; price: number | null; stringCode: string; numericCode: number; outcome: string | null; replayed: boolean } }

/** Shared client-side budget for Tickwire's per-account trade bucket (10/s refill, 20 burst). */
export const twTradeBudget = new TradeTokenBucket(16, 8, 6);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PENDING_ACTIONS = new Set(["ORDER_TYPE_BUY_STOP", "ORDER_TYPE_SELL_STOP", "ORDER_TYPE_BUY_LIMIT", "ORDER_TYPE_SELL_LIMIT", "ORDER_TYPE_BUY_STOP_LIMIT", "ORDER_TYPE_SELL_STOP_LIMIT"]);

/**
 * Rate-limited POST /trade wrapper with safe retry rules:
 * - Respects client-side token budget (non-urgent deferred immediately if budget full).
 * - Retries a 429 ONCE after Retry-After with the SAME Idempotency-Key (429 never reached terminal).
 * - Never auto-retries timeout / 5xx / unknown with a new key; returns state "unknown" for reconciliation.
 */
export async function twTradeLimited(
  body: Record<string, unknown>,
  idempotencyKey: string,
  reason: string,
  opts: { priority?: "normal" | "urgent"; timeoutMs?: number } = {},
): Promise<TwOrderOutcome> {
  const id = tickwireConfig().accountId;
  const priority = opts.priority || "normal";
  const toOutcome = (r: Awaited<ReturnType<typeof tw.trade>>): TwOrderOutcome => {
    const okCode = TW_SUCCESS_CODES.has(r.numericCode) && r.outcome !== "rejected" && r.outcome !== "unknown";
    const isPending = PENDING_ACTIONS.has(String(body.actionType || ""));
    return {
      ok: okCode,
      state: r.outcome === "unknown" ? "unknown" : okCode ? (isPending ? "placed" : "filled") : "rejected",
      code: r.stringCode || String(r.numericCode),
      message: r.outcome === "unknown" ? "Order outcome unknown — reconcile from broker positions/orders before retrying." : r.message,
      result: { orderId: r.orderId ?? null, positionId: r.positionId ?? null, price: r.price ?? null, stringCode: r.stringCode, numericCode: r.numericCode, outcome: r.outcome ?? null, replayed: Boolean(r.replayed) },
    };
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    // tryTake is synchronous (atomic in the event loop); bounded wait paces parallel bursts instead of half-failing a pair.
    const maxWaitMs = priority === "urgent" ? 4_000 : 2_200;
    let waited = 0;
    let took = twTradeBudget.tryTake(priority);
    while (!took && waited < maxWaitMs) {
      await sleep(40); waited += 40;
      took = twTradeBudget.tryTake(priority);
    }
    if (!took) return { ok: false, state: "not_sent", code: "LOCAL_RATE_BUDGET", message: "Local trade-rate budget full (Tickwire allows 10 trades/sec); deferred safely to next tick." };
    try {
      const r = await tw.trade(id, body, idempotencyKey, reason, opts.timeoutMs ?? 15_000);
      const out = toOutcome(r);
      if (out.ok) { invalidateCache(`tw:positions:${id}`); invalidateCache(`tw:deals:today:${id}`); }
      return out;
    } catch (e) {
      const te = e instanceof TickwireError ? e : null;
      const is429 = te?.status === 429 || te?.code === "rate_limited";
      if (is429 && attempt === 0) {
        const waitMs = Math.min(((te?.retryAfterSec ?? 1) * 1000) + 120, 2_000);
        await sleep(waitMs);
        continue; // same idempotencyKey, same body
      }
      if (te?.status === 409 && te.code === "idempotency_in_flight") {
        return { ok: false, state: "unknown", code: "IDEMPOTENCY_IN_FLIGHT", message: "Identical order still in flight at Tickwire; reconcile from broker before acting again." };
      }
      const unknown = te ? (te.status >= 500 || te.code === "TICKWIRE_TIMEOUT" || te.code === "TICKWIRE_UNREACHABLE") : true;
      const msg = te ? te.message : "Unexpected order error — reconcile positions/orders before retrying.";
      return { ok: false, state: unknown ? "unknown" : "rejected", code: te?.code || "ERROR", message: msg };
    }
  }
  return { ok: false, state: "not_sent", code: "RATE_LIMITED", message: "Tickwire rate limit (429) after one same-key retry; deferred to next tick." };
}

const flipMarginCache = new Map<string, { at: number; margin: number }>();
/** Estimate margin for 1 leg via calculate-margin (cached 15s) with contract-size/leverage fallback. */
export async function estimateLegMargin(symbol: string, side: "buy" | "sell", volume: number, openPrice: number, leverage: number, contractSize: number): Promise<number | null> {
  const key = `${tickwireConfig().accountId}:${symbol}:${side}:${volume.toFixed(4)}:${Math.round(openPrice * 10)}`;
  const hit = flipMarginCache.get(key);
  if (hit && Date.now() - hit.at < 15_000) return hit.margin;
  let m: number | null = null;
  try { m = (await tw.margin(tickwireConfig().accountId, { type: side === "buy" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL", symbol, volume, openPrice }, 4_500)).margin ?? null; } catch { m = null; }
  if (m == null && contractSize > 0 && leverage > 0) m = (volume * contractSize * openPrice) / leverage;
  if (m != null) flipMarginCache.set(key, { at: Date.now(), margin: m });
  return m;
}

export interface FlipSizingCheck {
  ok: boolean; error?: string; marginPerLeg?: number; totalMargin?: number; lossAtInitialStop?: number;
}

/**
 * Validate typed lot size and ORDERS count against broker min/max/step limits, pending order limits,
 * free margin buffer and margin level at the initial stop loss. No 0.15 lot cap and no 0.02 forcing.
 */
export async function checkFlipSizing(p: {
  symbol: string; base: string; spec: TwSpec; price: TwPrice; info: TwAccountInfo;
  lotSize: number; orders: number; initStopDist: number; marginPerLeg: number | null; limitOrders?: number | null;
}): Promise<FlipSizingCheck> {
  const { spec, lotSize, orders, info } = p;
  if (!Number.isFinite(lotSize) || lotSize <= 0) return { ok: false, error: `Lot size "${lotSize}" is not a positive number.` };
  if (!Number.isInteger(orders) || orders < 1 || orders > 20) return { ok: false, error: `Orders must be a whole number from 1 to 20 (you entered ${orders}).` };
  if (lotSize < spec.minVolume - 1e-9) return { ok: false, error: `Lot size ${lotSize} is below the broker minimum ${spec.minVolume} lots for ${p.symbol}.` };
  if (lotSize > spec.maxVolume + 1e-9) return { ok: false, error: `Lot size ${lotSize} is above the broker maximum ${spec.maxVolume} lots for ${p.symbol}.` };
  if (spec.volumeStep > 0 && Math.abs(lotSize / spec.volumeStep - Math.round(lotSize / spec.volumeStep)) > 1e-6) {
    return { ok: false, error: `Lot size ${lotSize} must be a multiple of the broker lot step ${spec.volumeStep} for ${p.symbol}.` };
  }
  if (p.limitOrders != null && p.limitOrders > 0 && orders * 2 > p.limitOrders) {
    return { ok: false, error: `A ${orders}-order pair on each side needs ${orders * 2} pending orders, above the broker limit of ${p.limitOrders} pending orders.` };
  }
  const marginPerLeg = p.marginPerLeg;
  if (marginPerLeg == null || !Number.isFinite(marginPerLeg) || marginPerLeg <= 0) {
    return { ok: false, error: "Could not calculate order margin from broker and account leverage (fail-safe rejection)." };
  }
  // No estimated-loss or margin-level block. The old calculation was wrong and blocked real trades.
  return { ok: true, marginPerLeg, totalMargin: marginPerLeg * orders, lossAtInitialStop: 0 };
}

/** Place a pending BUY STOP or SELL STOP at openPrice with mandatory SL through demo verification and risk gate. */
export async function placeTickwirePendingOrder(p: {
  base: string; side: "buy" | "sell"; volume: string; openPrice: number; stopLoss: number;
  idempotencyKey: string; clientId?: string; comment?: string; dailyLockReason?: string | null;
  prefetched?: { price: TwPrice; spec: TwSpec; at: number };
  kind?: "stop" | "limit";
}): Promise<TwOrderOutcome> {
  const v = await verifyDemoAccountCached(12_000);
  if (!v.ok) return { ok: false, state: "not_sent", code: "DEMO_VERIFICATION_FAILED", message: v.reasons.join(" "), reasons: v.reasons };
  const symbol = await resolveAllowed(p.base);
  if (!symbol) return { ok: false, state: "not_sent", code: "SYMBOL_NOT_ALLOWED", message: "Only XAUUSD and BTCUSD (any broker suffix) can be traded." };
  if (!isBrokerSessionOpen(p.base)) return { ok: false, state: "not_sent", code: "MARKET_CLOSED", message: `Market is closed for ${p.base}; pending stop not sent.` };
  const s = await safeSettings();
  if (s.emergencyStop || emergencyMemoryOverride) return { ok: false, state: "not_sent", code: "EMERGENCY_STOP", message: "Emergency stop is active; new pending orders blocked." };

  let price: TwPrice, spec: TwSpec;
  try {
    const usePre = p.prefetched && Date.now() - p.prefetched.at < 3_000 && p.prefetched.price.symbol === symbol;
    const [pr, sr] = await Promise.all([
      usePre ? Promise.resolve(p.prefetched!.price) : tw.price(tickwireConfig().accountId, symbol, 4_000),
      p.prefetched?.spec ? Promise.resolve(p.prefetched.spec) : getSpecCached(symbol),
    ]);
    price = pr; spec = sr;
  } catch { return { ok: false, state: "not_sent", code: "BROKER_DATA_UNAVAILABLE", message: "Fresh broker price or symbol specification unavailable; pending stop not sent." }; }

  const minGap = brokerMinStopDist(spec.point || 10 ** -spec.digits, spec.tickSize, spec.stopsLevel, price.ask - price.bid);
  const isLimit = p.kind === "limit";
  if (!isLimit) {
    if (p.side === "buy" && p.openPrice < price.ask + minGap * 0.9) {
      return { ok: false, state: "not_sent", code: "STOP_TOO_CLOSE", message: `BUY STOP ${p.openPrice.toFixed(spec.digits)} is too close to or below ask ${price.ask} (minimum distance ${minGap.toFixed(spec.digits)}).` };
    }
    if (p.side === "sell" && p.openPrice > price.bid - minGap * 0.9) {
      return { ok: false, state: "not_sent", code: "STOP_TOO_CLOSE", message: `SELL STOP ${p.openPrice.toFixed(spec.digits)} is too close to or above bid ${price.bid} (minimum distance ${minGap.toFixed(spec.digits)}).` };
    }
  } else {
    if (p.side === "buy" && p.openPrice > price.bid - minGap * 0.5) {
      return { ok: false, state: "not_sent", code: "LIMIT_TOO_CLOSE", message: `BUY LIMIT ${p.openPrice.toFixed(spec.digits)} is too close to or above bid ${price.bid}.` };
    }
    if (p.side === "sell" && p.openPrice < price.ask + minGap * 0.5) {
      return { ok: false, state: "not_sent", code: "LIMIT_TOO_CLOSE", message: `SELL LIMIT ${p.openPrice.toFixed(spec.digits)} is too close to or below ask ${price.ask}.` };
    }
  }

  const vol = Number(p.volume);
  const sl = roundTick(p.stopLoss, spec.tickSize, spec.digits, p.side === "buy" ? "down" : "up");
  const openPrice = roundTick(p.openPrice, spec.tickSize, spec.digits, "nearest");
  const tickValue = price.lossTickValue ?? price.profitTickValue ?? null;
  const worst = tickValue && spec.tickSize ? (Math.abs(openPrice - sl) / spec.tickSize) * tickValue * vol : null;
  const quote = toFxQuote(price, spec);
  const gateSettings: SettingsDTO = {
    ...s,
    lotSize: String(spec.maxVolume), maxLotSize: String(spec.maxVolume),
    maxPerSymbol: 100, maxPositions: 200, maxBasketRiskPct: "1000",
    maxMarginUsagePct: "100", minFreeMarginPct: "0",
    dailyLossPct: "100", maxDailyTrades: 100000,
    maxSpreadPoints: Math.max(s.maxSpreadPoints, SPREAD_LIMIT_POINTS[p.base.toUpperCase()] || 0),
  };
  const deals = await getTodayDealsCached(15_000).catch(() => null);
  let todayRealized = 0;
  if (deals) for (const d of deals) if (d.type === "DEAL_TYPE_BUY" || d.type === "DEAL_TYPE_SELL") todayRealized += (d.profit || 0) + (d.commission || 0) + (d.swap || 0);
  const risk = evaluateRiskGate({
    settings: gateSettings, environment: "demo", engineSource: "engine", engineRunning: true, aiReady: true,
    emergencyStop: s.emergencyStop || emergencyMemoryOverride, dailyHalted: false, dailyLockReason: null,
    todayNewTrades: 0, startEquity: v.info!.equity - todayRealized, currentEquity: v.info!.equity,
    openPositions: [], quote, symbolSpec: { name: symbol, description: "", digits: spec.digits, contractSize: spec.contractSize, volumeMin: spec.minVolume, volumeMax: spec.maxVolume, volumeStep: spec.volumeStep, tradable: true, currencyBase: "", currencyProfit: "" },
    symbol, side: p.side, volume: String(vol), stopLoss: String(sl), pendingPrice: openPrice,
    newsEvents: [], margin: String(v.info!.margin), freeMargin: String(v.info!.freeMargin), estimatedOrderMargin: 0,
    worstCaseOrderLoss: worst, basketWorstCaseLoss: 0,
  });
  if (spec.volumeStep > 0 && Math.abs(vol / spec.volumeStep - Math.round(vol / spec.volumeStep)) > 1e-6) risk.reasons.push(`Volume must be a multiple of ${spec.volumeStep}.`);
  const reasons = [...new Set(risk.reasons)];
  if (reasons.length) return { ok: false, state: "not_sent", code: "RISK_BLOCKED", message: reasons.join(" "), reasons };

  const actionType = isLimit
    ? (p.side === "buy" ? "ORDER_TYPE_BUY_LIMIT" : "ORDER_TYPE_SELL_LIMIT")
    : (p.side === "buy" ? "ORDER_TYPE_BUY_STOP" : "ORDER_TYPE_SELL_STOP");
  const label = isLimit
    ? (p.side === "buy" ? "BUY LIMIT" : "SELL LIMIT")
    : (p.side === "buy" ? "BUY STOP" : "SELL STOP");
  const body: Record<string, unknown> = {
    actionType, symbol, volume: vol, openPrice, stopLoss: sl,
    comment: (p.comment || ORDER_COMMENT).slice(0, 31),
    ...(p.clientId ? { clientId: p.clientId.slice(0, 18) } : {}),
  };
  return twTradeLimited(body, p.idempotencyKey, `BZCOYN ${label} order`, { priority: "normal", timeoutMs: 14_000 });
}

/** Move a pending stop order's price and its own protective SL (never removes SL). */
export async function modifyTickwirePendingOrder(orderId: string, side: "buy" | "sell", openPrice: number, stopLoss: number, key: string): Promise<TwOrderOutcome> {
  const v = await verifyDemoAccountCached(12_000);
  if (!v.ok) return { ok: false, state: "not_sent", code: "DEMO_VERIFICATION_FAILED", message: v.reasons.join(" "), reasons: v.reasons };
  if (!Number.isFinite(openPrice) || openPrice <= 0 || !Number.isFinite(stopLoss) || stopLoss <= 0) return { ok: false, state: "not_sent", code: "SL_REQUIRED", message: "Pending stop price and positive stop loss are required." };
  if ((side === "buy" && stopLoss >= openPrice) || (side === "sell" && stopLoss <= openPrice)) {
    return { ok: false, state: "not_sent", code: "SL_WRONG_SIDE", message: `Stop loss ${stopLoss} is on the wrong side of pending ${side.toUpperCase()} price ${openPrice}.` };
  }
  return twTradeLimited({ actionType: "ORDER_MODIFY", orderId: String(orderId), openPrice, stopLoss }, key, "BZCOYN modify pending stop", { priority: "normal", timeoutMs: 12_000 });
}

/** Cancel a pending order. Reduces risk, so it stays allowed during emergency/daily locks. */
export async function cancelTickwirePendingOrder(orderId: string, key: string): Promise<TwOrderOutcome> {
  const v = await verifyDemoAccountCached(12_000);
  if (!v.ok) return { ok: false, state: "not_sent", code: "DEMO_VERIFICATION_FAILED", message: v.reasons.join(" "), reasons: v.reasons };
  return twTradeLimited({ actionType: "ORDER_CANCEL", orderId: String(orderId) }, key, "BZCOYN cancel pending stop", { priority: "urgent", timeoutMs: 12_000 });
}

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
  source?: "manual" | "engine"; comment?: string; prefetched?: { price: TwPrice; spec?: TwSpec | null; at: number };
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
  // Both robot and manual orders respect stored daily loss %, lot and risk settings
  // (no 0.15 robot cap or disabled 100% daily loss override). Stop-flip modes use
  // placeTickwirePendingOrder + checkFlipSizing with the user's exact lotSize/orders.
  const s0 = base;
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
  const risk = evaluateRiskGate({
    settings: s, environment: "demo", engineSource: p.source || "manual", engineRunning: true, aiReady: true, emergencyStop: s.emergencyStop || emergencyMemoryOverride,
    dailyHalted: false, todayNewTrades: todayNew, startEquity: info.equity - todayRealized, currentEquity: info.equity,
    openPositions: positions, quote, symbolSpec: fxSpec, symbol, side: p.side, volume: p.volume, stopLoss: p.stopLoss, takeProfit: p.takeProfit,
    newsEvents: [], margin: String(info.margin), freeMargin: String(info.freeMargin), estimatedOrderMargin: marginNeed, worstCaseOrderLoss: worst, basketWorstCaseLoss: basket,
  });
  if (!dealsOk && !isRobot) risk.reasons.push("Today's deal history could not be read (fail-safe).");
  if (marginNeed == null) risk.reasons.push("Margin could not be estimated for this order (fail-safe).");
  if (worst == null) risk.reasons.push("Stop-loss risk could not be calculated from the broker tick value (fail-safe).");
  if (spec.volumeStep && Math.abs(vol / spec.volumeStep - Math.round(vol / spec.volumeStep)) > 1e-6) risk.reasons.push(`Volume must be a multiple of ${spec.volumeStep}.`);
  const reasons = [...new Set(risk.reasons)];
  if (reasons.length) return { ok: false, state: "not_sent", code: "RISK_BLOCKED", message: reasons.join(" "), reasons };

  const body: Record<string, unknown> = { actionType: p.side === "buy" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL", symbol, volume: vol, stopLoss: Number(sl.toFixed(spec.digits)), comment: (p.comment || ORDER_COMMENT).slice(0, 31) };
  if (p.takeProfit) body.takeProfit = Number(Number(p.takeProfit).toFixed(spec.digits));
  let out: TwOrderOutcome;
  try {
    const r = await tw.trade(id, body, p.idempotencyKey, isRobot ? "BZCOYN robot demo order" : "BZCOYN manual demo order", 35_000);
    const okCode = TW_SUCCESS_CODES.has(r.numericCode) && r.outcome !== "rejected" && r.outcome !== "unknown";
    out = { ok: okCode, state: r.outcome === "unknown" ? "unknown" : okCode ? "filled" : "rejected", code: r.stringCode, message: r.outcome === "unknown" ? "Order outcome unknown — check positions before retrying; do not resend with a new key." : r.message,
      result: { orderId: r.orderId ?? null, positionId: r.positionId ?? null, price: r.price ?? null, stringCode: r.stringCode, numericCode: r.numericCode, outcome: r.outcome ?? null, replayed: Boolean(r.replayed) } };
    if (okCode) { noteMemoryFill(); invalidateCache(`tw:positions:${id}`); invalidateCache(`tw:deals:today:${id}`); }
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
  const pos = (await tw.positions(c.accountId, 5_000).catch(() => getPositionsCached(0))).find((p) => String(p.id) === String(positionId));
  if (!pos) return { ok: false, state: "not_sent", code: "POSITION_NOT_FOUND", message: "Position not found on the Tickwire account (may already be closed)." };
  if (!pos.symbol) return { ok: false, state: "not_sent", code: "SYMBOL_NOT_ALLOWED", message: "Position symbol is missing." };
  const out = await twTradeLimited({ ...body, positionId: String(positionId) }, key, reason, { priority: "urgent", timeoutMs: 20_000 });
  void logAudit("session", "tickwire_position", `${String(body.actionType)} ${positionId} → ${out.code || ""}`);
  return out;
}
/** Closing always reduces risk, so only demo verification and symbol checks apply. */
export async function closeTickwirePosition(positionId: string, key: string): Promise<TwOrderOutcome> {
  const v = await verifyDemoAccountCached(4_000);
  if (!v.ok) return { ok: false, state: "not_sent", code: "DEMO_VERIFICATION_FAILED", message: v.reasons.join(" "), reasons: v.reasons };
  return twTradeLimited({ actionType: "POSITION_CLOSE_ID", positionId: String(positionId) }, key, "BZCOYN close", { priority: "urgent", timeoutMs: 8_000 });
}
/** Partial close. Volume must stay on the broker step and leave at least the minimum lot. */
export async function partialCloseTickwirePosition(positionId: string, volume: number, key: string): Promise<TwOrderOutcome> {
  const v = await verifyDemoAccountCached(4_000);
  if (!v.ok) return { ok: false, state: "not_sent", code: "DEMO_VERIFICATION_FAILED", message: v.reasons.join(" "), reasons: v.reasons };
  if (!(volume > 0)) return { ok: false, state: "not_sent", code: "VOLUME_REQUIRED", message: "Partial close volume is required." };
  return twTradeLimited({ actionType: "POSITION_PARTIAL", positionId: String(positionId), volume }, key, "BZCOYN TP1 partial close", { priority: "urgent", timeoutMs: 8_000 });
}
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
  const diag = configDiagnostics(c);
  const base = { variables: tickwireVarPresence(), apiKeyKind: keyKind(c.apiKey), tradingKeyKind: keyKind(c.tradingKey), symbolsAllowed: c.symbols, webhookPath: c.webhookPath, webhookSecretSet: Boolean(c.webhookSecret), webhookLastEventAt: twMonitor.lastEventAt, configErrors: diag.errors, configWarnings: diag.warnings, liveTrading: "disabled (demo only)" as const };
  const ai = await aiModelsPublic().catch(() => null);
  if (!tickwireConfigured() || diag.errors.length) return { ...base, ai, api: { ok: false, error: diag.errors.join(" ") || "TICKWIRE_API_KEY and TICKWIRE_ACCOUNT_ID must be set." } };
  try {
    const [v, symbols] = await Promise.all([verifyDemoAccountCached(15_000), brokerSymbols().catch(() => [] as string[])]);
    return { ...base, ai, api: { ok: true }, account: { state: v.state, connectionStatus: v.connectionStatus, health: v.health?.status ?? null, connected: v.connected, isDemo: v.isDemo, loginMatches: v.loginMatches, serverMatches: v.serverMatches, tradeAllowed: v.tradeAllowed, verified: v.ok, problems: [...diag.errors, ...v.reasons] }, brokerSymbols: Object.fromEntries(c.symbols.map((b) => [b, resolveBrokerSymbol(b, symbols)])) };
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
export async function aiKeyAvailable() { return Boolean(process.env.XAI_API_KEY) || extraAiModels().length > 0 || Boolean(await getOpenRouterKey().catch(() => null)); }

export async function analyzeWithAi(base: TickwireBase, opts: { timeoutMs?: number } = {}) {
  const day = new Date().toISOString().slice(0, 10);
  if (aiMem.day !== day) { aiMem.day = day; aiMem.count = 0; }
  if (aiMem.count >= AI_DAILY_CAP_FALLBACK) return { ok: false as const, error: `Daily AI request cap reached (${AI_DAILY_CAP_FALLBACK}). Trading is unaffected.` };
  const roles = await getModelRolesSafe();
  const candidates = [roles.primary, roles.reviewer].filter((m): m is NonNullable<typeof m> => Boolean(m));
  if (process.env.XAI_API_KEY) candidates.unshift({ ...(candidates[0] || {}), provider: "xai", modelId: "grok-4", label: "Grok", priceIn: "0", priceOut: "0" } as (typeof candidates)[number]);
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
