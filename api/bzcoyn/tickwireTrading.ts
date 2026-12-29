import crypto from "node:crypto";
import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { config } from "../lib/env";
import { getSettings, setKv, getKv, logAudit } from "../bzcoyn/store";
import { getSessionUser } from "../bzcoyn/auth";
import { cachedLoad, invalidateCache } from "../bzcoyn/cache";
import { computeFloatingProfit, getTickwireBotState } from "../bzcoyn/tickwireBot";
import { computeMetrics, currentDealStats, memoryTradeStats, recordMemoryDeal, recordMemoryTradeClose } from "../bzcoyn/metrics";
import {
  AI_MODELS,
  tw,
  twConfigured,
  type TwAccount,
  type TwOrderResult,
  type TwPosition,
  type TwSymbolInfo,
  type TwTick,
  type TwCandle,
} from "./tickwire";
import { evaluateRiskGate, type AccountInfo, type FxQuote, type SymbolSpec } from "./risk";
import { DEMO_BOT_LIMITS } from "./config";
import type { SettingsMap } from "../db/schema";
import { parseSymbolList } from "./symbols";

const WEBHOOK_COOKIE = "bzcoyn_tw_hook";
const WEBHOOK_TTL_SEC = 60 * 15;

export function webhookCookieValue(): string | null {
  const secret = process.env.TICKWIRE_WEBHOOK_SECRET || config.sessionSecret;
  if (!secret) return null;
  return crypto.createHmac("sha256", secret).update("bzcoyn-tickwire-webhook-v1").digest("hex");
}

export function verifyWebhookSignature(rawBody: string, signature: string | undefined): boolean {
  const secret = process.env.TICKWIRE_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature.replace(/^sha256=/, ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function setWebhookCookie(c: Context) {
  const val = webhookCookieValue();
  if (!val) return;
  setCookie(c, WEBHOOK_COOKIE, val, { httpOnly: true, sameSite: "Lax", secure: config.isProd, path: "/", maxAge: WEBHOOK_TTL_SEC });
}

export function clearWebhookCookie(c: Context) {
  deleteCookie(c, WEBHOOK_COOKIE, { path: "/" });
}

const botInflight = new Map<string, Promise<unknown>>();
const recentOrders = new Map<string, { key: string; at: number; result: TwOrderResult }>();
const seenWebhookEvents = new Map<string, number>();
const twMonitor = { lastTickAt: 0, lastAccountAt: 0, ticks: 0, errors: 0, lastError: "" };

export function markTickwireActivity(kind: "tick" | "account" | "error", err?: string) {
  if (kind === "tick") { twMonitor.lastTickAt = Date.now(); twMonitor.ticks++; }
  if (kind === "account") twMonitor.lastAccountAt = Date.now();
  if (kind === "error") { twMonitor.errors++; twMonitor.lastError = err || "error"; }
}

export interface DemoVerification {
  ok: boolean;
  reason?: string;
  login?: number;
  server?: string;
  tradeMode?: string;
  currency?: string;
  leverage?: number;
  marginFree?: number;
  equity?: number;
  balance?: number;
  company?: string;
  name?: string;
  account?: TwAccount;
  verifiedAt: number;
}

export async function verifyDemoAccount(): Promise<DemoVerification> {
  if (!twConfigured()) return { ok: false, reason: "Tickwire is not configured on this server", verifiedAt: Date.now() };
  const expectedLogin = Number(process.env.TICKWIRE_MT5_LOGIN || 0) || undefined;
  const expectedServer = (process.env.TICKWIRE_MT5_SERVER || "").trim();
  const t0 = Date.now();
  const [accR, healthR, infoR] = await Promise.allSettled([
    tw.account(6_500) as Promise<TwAccount>,
    tw.health(6_500) as Promise<Record<string, unknown>>,
    expectedLogin || expectedServer
      ? (tw.info(6_500) as Promise<{ login?: number; server?: string }>)
      : Promise.resolve(null),
  ]);
  if (accR.status === "rejected") {
    return { ok: false, reason: `Tickwire account read failed: ${String(accR.reason?.message || accR.reason)}`, verifiedAt: Date.now() };
  }
  const account = accR.value;
  const login = Number(account.login || infoR.status === "fulfilled" ? (infoR.value?.login || account.login) : account.login) || undefined;
  const server = String(account.server || (infoR.status === "fulfilled" ? infoR.value?.server : "") || "");
  const tradeMode = String(account.tradeMode || account.trade_mode || "");
  const base: DemoVerification = {
    ok: false,
    login,
    server,
    tradeMode,
    currency: account.currency,
    leverage: account.leverage,
    marginFree: account.marginFree ?? account.margin_free,
    equity: account.equity,
    balance: account.balance,
    company: account.company,
    name: account.name,
    account,
    verifiedAt: Date.now(),
  };
  if (tradeMode && tradeMode !== "ACCOUNT_TRADE_MODE_DEMO") {
    return { ...base, reason: `Refusing non-demo MT5 account (${tradeMode}). Only demo accounts can trade.` };
  }
  if (expectedLogin && Number(login) !== expectedLogin) {
    return { ...base, reason: `Connected MT5 login ${login} does not match configured demo #${expectedLogin}` };
  }
  if (expectedServer && server && server.toLowerCase() !== expectedServer.toLowerCase()) {
    return { ...base, reason: `Connected MT5 server ${server} does not match configured ${expectedServer}` };
  }
  const health = healthR.status === "fulfilled" ? healthR.value : null;
  if (health && health.connected === false) {
    return { ...base, reason: "MT5 terminal is disconnected from the broker" };
  }
  if (account.connected === false) {
    return { ...base, reason: "MT5 account is disconnected" };
  }
  const tradeAllowed = account.tradeAllowed ?? account.trade_allowed;
  if (tradeAllowed === false) {
    return { ...base, reason: "Trading is not allowed on this MT5 account (check algo trading / investor password)" };
  }
  if (account.investorMode === true) {
    return { ...base, reason: "MT5 account is in investor (read-only) mode" };
  }
  void t0;
  return { ...base, ok: true };
}

export function verifyDemoAccountCached(ttlMs = 10_000): Promise<DemoVerification> {
  return cachedLoad("tw:verify", ttlMs, verifyDemoAccount, {
    timeoutMs: 9_000,
    staleForMs: 0,
    cacheIf: (v) => v.ok,
  });
}

export function getSpecCached(symbol: string): Promise<TwSymbolInfo> {
  return cachedLoad(`tw:spec:${symbol}`, 5 * 60_000, () => tw.symbol(symbol, 7_000) as Promise<TwSymbolInfo>, { timeoutMs: 8_500 });
}

export function getPositionsCached(ttlMs = 2_500): Promise<TwPosition[]> {
  return cachedLoad("tw:positions", ttlMs, () => tw.positions(7_000) as Promise<TwPosition[]>, { timeoutMs: 8_000, staleForMs: 30_000 });
}

export function getTodayDealsCached(ttlMs = 15_000) {
  return cachedLoad("tw:deals:today", ttlMs, () => tw.dealsToday(8_000), { timeoutMs: 9_500, staleForMs: 60_000 });
}

export async function getMarket(symbol: string) {
  const s = symbol.toUpperCase();
  const [tick, info] = await Promise.all([
    tw.tick(s, 7_000) as Promise<TwTick>,
    getSpecCached(s),
  ]);
  const bid = Number(tick.bid || 0);
  const ask = Number(tick.ask || 0);
  const digits = Number(info.digits ?? tick.digits ?? (s.startsWith("BTC") ? 2 : 3));
  const point = Number(info.point || Math.pow(10, -digits));
  const rawPrice = Number(tick.time || 0) * 1000;
  return {
    symbol: s,
    bid,
    ask,
    last: Number(tick.last || (bid + ask) / 2),
    spread: Math.max(0, Number(((ask - bid) / Math.max(point, 1e-9)).toFixed(1))),
    digits,
    point,
    tickValue: Number(info.tickValue || info.tradeTickValue || 0),
    contractSize: Number(info.contractSize || 100),
    time: Number(tick.time || 0),
    ageMs: rawPrice > 0 ? Math.max(0, Date.now() - rawPrice) : 0,
    rawPrice,
  };
}

export function getMarketCached(symbol: string) {
  const s = symbol.toUpperCase();
  return cachedLoad(`tw:market:${s}`, 2_500, () => getMarket(s), {
    timeoutMs: 8_500,
    staleForMs: 45_000,
  });
}

export function toFxQuote(m: Awaited<ReturnType<typeof getMarket>>): FxQuote {
  return {
    symbol: m.symbol,
    bid: m.bid,
    ask: m.ask,
    digits: m.digits,
    point: m.point,
    tickValue: m.tickValue,
    contractSize: m.contractSize,
    time: m.time,
    ageMs: m.rawPrice > 0 ? Math.max(0, Date.now() - m.rawPrice) : m.ageMs,
    stale: m.bid <= 0 || m.ask <= 0 || (m.rawPrice > 0 && m.ageMs > 20_000),
  };
}

export async function placeTickwireOrder(input: {
  symbol: string;
  side: "buy" | "sell";
  volume: number;
  stopLoss: number;
  takeProfit: number;
  clientId?: string;
  source?: "manual" | "engine" | "ai";
  prefetched?: {
    s0?: SettingsMap;
    verify?: DemoVerification;
    market?: Awaited<ReturnType<typeof getMarket>>;
    positions?: TwPosition[];
    spec?: SymbolSpec;
    deals?: { profit: number; time?: string | number }[] | null;
    info?: AccountInfo | null;
  };
}) {
  const sym = input.symbol.toUpperCase();
  const s0 = input.prefetched?.s0 || (await getSettings());
  const verify = input.prefetched?.verify || (await verifyDemoAccountCached(12_000));
  if (!verify.ok) throw new Error(verify.reason || "Demo MT5 account not verified");

  const robot = input.source === "engine";
  const settings: SettingsMap = robot
    ? { ...s0, lotSize: String(DEMO_BOT_LIMITS.maxLotSize), maxLotSize: String(DEMO_BOT_LIMITS.maxLotSize) }
    : s0;
  const [market, positions, specRaw, deals, info] = await Promise.all([
    input.prefetched?.market ? Promise.resolve(input.prefetched.market) : getMarketCached(sym),
    input.prefetched?.positions ? Promise.resolve(input.prefetched.positions) : getPositionsCached(),
    input.prefetched?.spec
      ? Promise.resolve(input.prefetched.spec)
      : getSpecCached(sym).then((s) => ({
          symbol: sym,
          digits: Number(s.digits || 3),
          point: Number(s.point || 0.001),
          contractSize: Number(s.contractSize || 100),
          tickValue: Number(s.tickValue || s.tradeTickValue || 0),
          tickSize: Number(s.tickSize || s.tradeTickSize || s.point || 0.001),
          volumeMin: Number(s.volumeMin || 0.01),
          volumeMax: Number(s.volumeMax || 100),
          volumeStep: Number(s.volumeStep || 0.01),
          stopsLevel: Number(s.stopsLevel || 0),
          freezeLevel: Number(s.freezeLevel || 0),
          tradeMode: s.tradeMode,
        } as SymbolSpec)),
    input.prefetched?.deals !== undefined
      ? Promise.resolve(input.prefetched.deals)
      : getTodayDealsCached(15_000)
          .then((d) => d as { profit: number; time?: string | number }[])
          .catch(() => null),
    input.prefetched?.info !== undefined
      ? Promise.resolve(input.prefetched.info)
      : Promise.resolve(verify.account ? {
          login: verify.login,
          server: verify.server,
          balance: Number(verify.account.balance || 0),
          equity: Number(verify.account.equity || 0),
          margin: Number(verify.account.margin || 0),
          marginFree: Number(verify.account.marginFree ?? verify.account.margin_free ?? 0),
          leverage: Number(verify.account.leverage || 100),
          currency: verify.account.currency || "USD",
          tradeMode: verify.tradeMode || "ACCOUNT_TRADE_MODE_DEMO",
        } as AccountInfo : null),
  ]);

  const quote = toFxQuote(market);
  const volume = Number(input.volume);
  if (!Number.isFinite(volume) || volume <= 0) throw new Error("Volume must be positive");
  if (!Number.isFinite(input.stopLoss) || !Number.isFinite(input.takeProfit) || input.stopLoss <= 0 || input.takeProfit <= 0) {
    throw new Error("Stop loss and take profit are required on every order");
  }

  const entry = input.side === "buy" ? quote.ask : quote.bid;
  let marginRequired = 0;
  try {
    const m = await tw.calculateMargin(sym, input.side === "buy" ? 0 : 1, volume, entry, 5_000) as { margin?: number };
    marginRequired = Number(m.margin || 0);
  } catch {
    marginRequired = (volume * specRaw.contractSize * entry) / Math.max(info?.leverage || 100, 1);
  }

  let closedTodayProfit = 0;
  let todayTrades = 0;
  if (deals) {
    for (const d of deals) {
      closedTodayProfit += Number(d.profit || 0);
      todayTrades++;
    }
  } else if (robot) {
    const mem = memoryTradeStats();
    closedTodayProfit = mem.todayClosedProfit;
    todayTrades = mem.todayTrades;
  }

  const botState = robot ? await getTickwireBotState().catch(() => null) : null;
  const gate = evaluateRiskGate({
    settings,
    account: info || {
      balance: Number(verify.balance || 0),
      equity: Number(verify.equity || 0),
      margin: 0,
      marginFree: Number(verify.marginFree || 0),
      leverage: Number(verify.leverage || 100),
      currency: verify.currency || "USD",
      tradeMode: "ACCOUNT_TRADE_MODE_DEMO",
    },
    symbol: specRaw,
    quote,
    positions: positions.map((p) => ({
      symbol: String(p.symbol).toUpperCase(),
      volume: Number(p.volume || 0),
      profit: computeFloatingProfit(p, quote.bid, quote.ask, specRaw),
    })),
    closedTodayProfit: closedTodayProfit + (robot ? 0 : 0),
    todayTrades,
    volume,
    marginRequired,
    side: input.side,
    entryPrice: entry,
    stopLoss: input.stopLoss,
    takeProfit: input.takeProfit,
    robotActive: robot ? Boolean(botState?.running) : undefined,
    dailyTargetReached: robot ? Boolean(botState?.targetHit) : undefined,
  });
  if (!gate.ok) throw new Error(gate.reasons.join("; "));

  // Extra guardrails for the robot outside normal market hours or when quote is stale
  if (quote.stale) throw new Error("Quote is stale — refusing to open blind");
  const slDist = Math.abs(entry - input.stopLoss);
  const tpDist = Math.abs(input.takeProfit - entry);
  if (slDist < specRaw.stopsLevel * specRaw.point || tpDist < specRaw.stopsLevel * specRaw.point) {
    throw new Error(`SL/TP closer than broker minimum distance (${specRaw.stopsLevel} points)`);
  }

  const clientKey = (input.clientId || crypto.randomUUID()).slice(0, 80);
  const existing = recentOrders.get(clientKey);
  if (existing && Date.now() - existing.at < 60_000) return { ...existing.result, deduplicated: true };

  const order = {
    symbol: sym,
    type: input.side === "buy" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL",
    volume,
    price: Number(entry.toFixed(specRaw.digits)),
    sl: Number(input.stopLoss.toFixed(specRaw.digits)),
    tp: Number(input.takeProfit.toFixed(specRaw.digits)),
    deviation: 30,
    comment: input.source === "engine" ? "BZCOYN-HF" : "BZCOYN",
  };

  const result = (await tw.trade(order, clientKey)) as TwOrderResult;
  const ok = result.retcode === 10009 || result.retcode === 10008 || result.ok === true;
  if (ok) {
    recentOrders.set(clientKey, { key: clientKey, at: Date.now(), result });
    void setKv(`tw:order:${clientKey}`, { at: Date.now(), symbol: sym, volume, result });
    invalidateCache("tw:positions");
    invalidateCache("tw:deals");
    void logAudit("tw_order_placed", { symbol: sym, volume, source: input.source || "manual", retcode: result.retcode });
  }
  return result;
}

export async function positionAction(action: "close" | "modify", positionId: string | number, sl?: number, tp?: number) {
  const verify = await verifyDemoAccountCached(15_000);
  if (!verify.ok) throw new Error(verify.reason || "Demo account not verified");
  if (action === "close") {
    const positions = await getPositionsCached(2_000).catch(() => null);
    const before = positions?.find((p) => String(p.ticket || p.id) === String(positionId));
    const res = (await tw.closePosition(positionId)) as TwOrderResult;
    invalidateCache("tw:positions");
    invalidateCache("tw:deals");
    invalidateCache("desk:");
    if (before && (res.retcode === 10009 || res.retcode === 10008 || res.ok === true)) {
      recordMemoryTradeClose(before, Number(res.price || before.priceCurrent || 0));
      recordMemoryDeal(Math.abs(Number(before.profit || 0)));
    }
    return res;
  }
  const body: Record<string, unknown> = { position: Number(positionId) };
  const pos = await getPositionsCached(2_000)
    .then((list) => list.find((p) => String(p.ticket || p.id) === String(positionId)))
    .catch(() => null);
  // Never remove an existing SL on modify
  if (sl && sl > 0) body.sl = sl;
  else if (pos && Number(pos.sl) > 0) body.sl = Number(pos.sl);
  if (tp && tp > 0) body.tp = tp;
  else if (pos && Number(pos.tp) > 0) body.tp = Number(pos.tp);
  const res = (await tw.modifyPosition(positionId, { sl: body.sl, tp: body.tp })) as TwOrderResult;
  invalidateCache("tw:positions");
  invalidateCache("desk:");
  return res;
}

export async function publicTickwireStatus() {
  const s = await getSettings();
  const verify = await verifyDemoAccountCached(15_000).catch(() => null);
  const bot = await getTickwireBotState().catch(() => null);
  return {
    configured: twConfigured(),
    verified: Boolean(verify?.ok),
    reason: verify?.reason,
    login: verify?.login,
    server: verify?.server,
    tradeMode: verify?.tradeMode,
    equity: verify?.equity,
    balance: verify?.balance,
    currency: verify?.currency,
    account: verify?.account,
    bot: bot ? { running: bot.running, note: bot.note } : null,
    settings: { allowedSymbols: parseSymbolList(s.allowedSymbols), lotSize: s.lotSize, maxPositions: s.maxPositions },
    monitor: twMonitor,
  };
}

export async function handleTickwireWebhook(c: Context) {
  const raw = await c.req.text();
  const sig = c.req.header("x-tickwire-signature") || c.req.header("x-signature");
  if (!verifyWebhookSignature(raw, sig)) return c.json({ error: "Invalid signature" }, 401);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return c.json({ error: "Invalid JSON" }, 400); }
  const eventId = String(body.eventId || body.id || body.event_id || "");
  if (eventId) {
    const prev = seenWebhookEvents.get(eventId);
    if (prev && Date.now() - prev < 10 * 60_000) return c.json({ ok: true, deduplicated: true });
    seenWebhookEvents.set(eventId, Date.now());
    if (seenWebhookEvents.size > 2000) {
      const cutoff = Date.now() - 10 * 60_000;
      for (const [k, t] of seenWebhookEvents) if (t < cutoff) seenWebhookEvents.delete(k);
    }
  }
  const type = String(body.type || body.event || "");
  if (type.includes("tick") || type.includes("quote")) markTickwireActivity("tick");
  else if (type.includes("deal") || type.includes("order") || type.includes("position") || type.includes("account")) {
    markTickwireActivity("account");
    invalidateCache("tw:positions");
    invalidateCache("tw:deals");
    invalidateCache("desk:");
  }
  void body;
  return c.json({ ok: true });
}

export function aiModelsPublic() {
  return AI_MODELS;
}

export function extraAiModels() {
  return [] as { id: string; label: string; provider: string }[];
}

export function aiKeyAvailable() {
  return Boolean(process.env.OPENROUTER_API_KEY);
}

export async function analyzeWithAi(input: {
  model: string;
  symbol: string;
  candles?: TwCandle[];
  prompt?: string;
}) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return { ok: false, text: "AI filter is not configured on this server (OPENROUTER_API_KEY missing)." };
  const model = AI_MODELS.some((m) => m.id === input.model) ? input.model : AI_MODELS[0].id;
  const market = await getMarketCached(input.symbol).catch(() => null);
  const prompt = [
    `You are a concise XAUUSD/BTCUSD desk analyst. Symbol: ${input.symbol.toUpperCase()}.`,
    market ? `Bid ${market.bid} Ask ${market.ask} Spread ${market.spread} points.` : "",
    input.candles?.length ? `Recent M5 closes: ${input.candles.slice(-15).map((c) => c.close).join(", ")}` : "",
    input.prompt || "Give bias (BUY, SELL, or WAIT) and one short reason in under 60 words.",
  ].filter(Boolean).join("\n");
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], max_tokens: 220 }),
      signal: AbortSignal.timeout(20_000),
    });
    const j = await res.json() as { choices?: { message?: { content?: string } }[]; error?: { message?: string } };
    if (!res.ok) return { ok: false, text: j.error?.message || "AI request failed" };
    return { ok: true, model, text: j.choices?.[0]?.message?.content || "" };
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : "AI timeout" };
  }
}

void getSessionUser;
void computeMetrics;
void currentDealStats;
void botInflight;
void getCookie;
export { twMonitor };
export type { TwPosition };
