import type {
  ChecklistStep, ConnectionStatus, LiveStateDTO, PositionDTO, QuoteDTO,
  ClosedResultDTO, SettingsDTO, BacktestResult, Provider,
} from "../../contracts/bzcoyn";
import {
  fx, FxApiError, fxapisConfigured, type FxAccount, type FxFigures,
  type FxNewsEvent, type FxPosition, type FxQuote, type FxStatus, type FxSymbolSpec,
} from "./fxapis";
import { TICK_INTERVAL_MS, LIFECYCLE_LABELS, NEEDS_ATTENTION } from "./config";
import { detectSetup, pointSizeFromDigits, runStrategyBacktest, toCandle, type Candle } from "./indicators";
import { ensureDailyAiBudget, callModel, listLiveModels, parseJsonFromText, DirectionSchema, ReviewSchema, providerKeyConfigured } from "./ai";
import { evaluateRiskGate } from "./risk";
import {
  getSettings, getModelRoles, ensureRuntime, setRuntime, listAllRuntimes,
  recordOrder, getOrderByKey, logAudit, linkSessionAccount, listActiveLinkedAccounts,
  type ModelRow,
} from "./store";
import { getDb } from "../queries/connection";
import { bzcoynRuntime } from "@db/schema";
import { eq } from "drizzle-orm";

const STEP_LABELS: ChecklistStep["label"][] = [
  "Server connection", "Account & balance", "Market data", "AI ready", "Engine online",
];
const STEP_KEYS: ChecklistStep["key"][] = ["server", "account", "market", "ai", "engine"];

function freshChecklist(): ChecklistStep[] {
  return STEP_KEYS.map((key, i) => ({ key, label: STEP_LABELS[i], state: "pending", detail: null, checkedAt: null }));
}

interface AccountMem {
  checklist: ChecklistStep[];
  checklistBusy?: Promise<ChecklistStep[]>;
  aiReadyAt: number | null;
  aiReadySignature: string | null;
  aiBusy?: Promise<{ ok: boolean; detail: string }>;
  symbols: { at: number; specs: FxSymbolSpec[] } | null;
  news: { at: number; events: FxNewsEvent[] | null } | null;
  candlesM1: Record<string, { at: number; candles: Candle[]; digits: number }>;
  candlesM5: Record<string, { at: number; candles: Candle[]; digits: number }>;
  lastCandleDone: Record<string, number>;
  lastAiErrorAt: Record<string, number>;
  closeKeys: Record<string, string>;
  dayCache: { at: number; count: number } | null;
  tickBusy: boolean;
}

const memMap = new Map<string, AccountMem>();
function memFor(id: string): AccountMem {
  let m = memMap.get(id);
  if (!m) {
    m = {
      checklist: freshChecklist(), aiReadyAt: null, aiReadySignature: null,
      symbols: null, news: null, candlesM1: {}, candlesM5: {}, lastCandleDone: {}, lastAiErrorAt: {}, closeKeys: {},
      dayCache: null, tickBusy: false,
    };
    memMap.set(id, m);
  }
  return m;
}

export const systemLoopState = { lastTickAt: null as string | null, running: false };
let schedulerStarted = false;
let globalTickInFlight = false;

function stepUpdate(list: ChecklistStep[], key: ChecklistStep["key"], state: ChecklistStep["state"], detail: string | null): ChecklistStep[] {
  return list.map((s) => s.key === key ? { ...s, state, detail, checkedAt: new Date().toISOString() } : s);
}

export function deriveConnectionStatus(lifecycle: string | null, hasFigures: boolean, hasStatusError: boolean): ConnectionStatus {
  if (hasStatusError || !lifecycle) return "Error";
  if (NEEDS_ATTENTION.includes(lifecycle) || ["error", "degraded"].includes(lifecycle)) return "Error";
  if (lifecycle === "ready" || lifecycle === "executing") return hasFigures ? "Connected" : "Connecting";
  if (["created", "standby", "cooling", "offline"].includes(lifecycle)) return "Disconnected";
  return "Connecting";
}

export function mapPosition(p: FxPosition): PositionDTO {
  const ageMinutes = p.openedAt ? Math.max(0, (Date.now() - new Date(p.openedAt).getTime()) / 60_000) : null;
  return {
    id: p.id, brokerPositionId: p.brokerPositionId, symbol: p.symbol, side: p.side, volume: p.volume,
    openPrice: p.openPrice, currentPrice: p.currentPrice, stopLoss: p.stopLoss, takeProfit: p.takeProfit,
    profit: p.profit, swap: p.swap, openedAt: p.openedAt, observedAt: p.observedAt,
    ageMinutes: ageMinutes == null ? null : Number(ageMinutes.toFixed(1)),
  };
}

function mapQuote(q: FxQuote): QuoteDTO {
  return {
    symbol: q.symbol, status: q.status, bid: q.bid, ask: q.ask, spread: q.spread, digits: q.digits,
    stale: q.stale, marketOpen: q.marketOpen, ageMs: q.ageMs,
  };
}

function numOrNull(v: string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function todayUtcStart(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}
function todayStr(): string { return todayUtcStart().toISOString().slice(0, 10); }

async function getSymbolSpecs(accountId: string, force = false): Promise<FxSymbolSpec[]> {
  const m = memFor(accountId);
  if (!force && m.symbols && Date.now() - m.symbols.at < 5 * 60_000) return m.symbols.specs;
  const r = await fx.symbols(accountId, 1000);
  m.symbols = { at: Date.now(), specs: r.data || [] };
  return m.symbols.specs;
}

function findSpec(specs: FxSymbolSpec[], symbol: string): FxSymbolSpec | undefined {
  return specs.find((s) => s.name === symbol) || specs.find((s) => s.name.toLowerCase() === symbol.toLowerCase());
}

async function getCachedCandles(accountId: string, symbol: string, tf: "M1" | "M5", count: number, maxAgeMs: number): Promise<{ candles: Candle[]; digits: number }> {
  const m = memFor(accountId);
  const cache = tf === "M1" ? m.candlesM1[symbol] : m.candlesM5[symbol];
  if (cache && Date.now() - cache.at < maxAgeMs && cache.candles.length >= Math.min(count, 50)) {
    return { candles: cache.candles, digits: cache.digits };
  }
  const r = await fx.candles(accountId, symbol, tf, count);
  const digits = r.data.digits ?? 5;
  const ps = pointSizeFromDigits(digits);
  const candles = (r.data.candles || []).map((c) => toCandle(c, ps)).sort((a, b) => a.timeMs - b.timeMs);
  if (tf === "M1") m.candlesM1[symbol] = { at: Date.now(), candles, digits };
  else m.candlesM5[symbol] = { at: Date.now(), candles, digits };
  return { candles, digits };
}

async function getNewsEvents(accountId: string, force = false): Promise<FxNewsEvent[] | null> {
  const m = memFor(accountId);
  if (!force && m.news && Date.now() - m.news.at < 5 * 60_000) return m.news.events;
  try {
    const today = todayStr();
    const tomorrow = new Date(todayUtcStart().getTime() + 86400_000).toISOString().slice(0, 10);
    const r = await fx.marketEvents(today, tomorrow, "high");
    const events = r.data?.events || [];
    m.news = { at: Date.now(), events };
    return events;
  } catch {
    m.news = { at: Date.now(), events: null };
    return null;
  }
}

async function getTodayNewTrades(accountId: string): Promise<number | null> {
  const m = memFor(accountId);
  if (m.dayCache && Date.now() - m.dayCache.at < 15_000) return m.dayCache.count;
  try {
    const r = await fx.orders({ accountId, since: todayUtcStart().toISOString(), limit: 200 });
    const count = (r.data || []).filter((o) => o.intent === "open" && !["rejected", "failed", "cancelled"].includes(o.state)).length;
    m.dayCache = { at: Date.now(), count };
    return count;
  } catch {
    return null;
  }
}

async function getDayBaseline(accountId: string, equity: string | null) {
  const rt = await ensureRuntime(accountId);
  const today = todayStr();
  const eqNum = numOrNull(equity);
  if (rt.dayStartDate !== today) {
    const reset = await setRuntime(accountId, { dayStartDate: today, dayStartEquity: equity, dailyHalted: false });
    return { startEquity: numOrNull(reset.dayStartEquity) ?? eqNum, dailyHalted: false };
  }
  const startEq = numOrNull(rt.dayStartEquity) ?? eqNum;
  const eqNow = eqNum ?? startEq;
  let halted = rt.dailyHalted;
  if (startEq && startEq > 0 && eqNow != null) {
    const s = await getSettings();
    if (((startEq - eqNow) / startEq) * 100 >= Number(s.dailyLossPct)) halted = true;
  }
  return { startEquity: startEq, dailyHalted: halted || rt.dailyHalted };
}

async function runAiReadiness(m: AccountMem, primary: ModelRow | null, reviewer: ModelRow | null): Promise<{ ok: boolean; detail: string }> {
  if (!primary || !primary.enabled) return { ok: false, detail: "No primary AI model is enabled in Admin." };
  if (!providerKeyConfigured(primary.provider as Provider)) {
    return { ok: false, detail: `${primary.provider === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY"} is not set on the server.` };
  }
  if (reviewer && reviewer.enabled && !providerKeyConfigured(reviewer.provider as Provider)) {
    return { ok: false, detail: `${reviewer.provider === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY"} (reviewer) is not set on the server.` };
  }
  const signature = `${primary.provider}:${primary.modelId}|${reviewer ? `${reviewer.provider}:${reviewer.modelId}` : "none"}`;
  if (m.aiBusy) return m.aiBusy;
  m.aiBusy = (async () => {
    try {
      const [pIds, rIds] = await Promise.all([
        listLiveModels(primary.provider as Provider),
        reviewer ? listLiveModels(reviewer.provider as Provider) : Promise.resolve([]),
      ]);
      if (!pIds.includes(primary.modelId)) {
        return { ok: false, detail: `Primary model ${primary.modelId} is not in the OpenAI key's live model list.` };
      }
      if (reviewer && !rIds.includes(reviewer.modelId)) {
        return { ok: false, detail: `Reviewer model ${reviewer.modelId} is not in the Gemini key's live model list.` };
      }
      if (m.aiReadyAt && Date.now() - m.aiReadyAt < 10 * 60_000 && m.aiReadySignature === signature) {
        return { ok: true, detail: `${primary.modelId}${reviewer ? ` + ${reviewer.modelId}` : ""} verified (${Math.round((Date.now() - m.aiReadyAt) / 1000)}s ago)` };
      }
      const pRes = await callModel({
        provider: primary.provider as Provider, modelId: primary.modelId, role: "test",
        prompt: 'Reply with JSON only: {"ok":true}', priceIn: primary.priceIn, priceOut: primary.priceOut,
        jsonMode: true, maxOutputTokens: 512, timeoutMs: 30_000,
      });
      let rNote = "";
      if (reviewer && reviewer.enabled) {
        const rRes = await callModel({
          provider: reviewer.provider as Provider, modelId: reviewer.modelId, role: "test",
          prompt: 'Reply with JSON only: {"ok":true}', priceIn: reviewer.priceIn, priceOut: reviewer.priceOut,
          jsonMode: true, maxOutputTokens: 512, timeoutMs: 30_000,
        });
        rNote = ` + reviewer ${reviewer.modelId} (${rRes.latencyMs}ms)`;
      }
      m.aiReadyAt = Date.now();
      m.aiReadySignature = signature;
      return { ok: true, detail: `Primary ${primary.modelId} tested OK (${pRes.latencyMs}ms)${rNote}` };
    } catch (err) {
      m.aiReadyAt = null;
      return { ok: false, detail: err instanceof Error ? err.message : "AI model test failed." };
    } finally {
      m.aiBusy = undefined;
    }
  })();
  return m.aiBusy;
}

export async function computeChecklist(accountId: string, forceAi = false): Promise<ChecklistStep[]> {
  const m = memFor(accountId);
  if (m.checklistBusy) return m.checklistBusy;
  m.checklistBusy = (async () => {
    let steps = freshChecklist();
    const now = () => new Date().toISOString();

    // 1. Server
    if (!fxapisConfigured()) {
      steps = stepUpdate(steps, "server", "error", "FXAPIS_API_KEY is not set on the server. Add it to server secrets.");
      return steps;
    }
    let st: FxStatus | null = null;
    try {
      const r = await fx.status(accountId);
      st = r.data;
    } catch (err) {
      steps = stepUpdate(steps, "server", "error", err instanceof FxApiError ? err.message : "Could not read broker server state.");
      return steps;
    }
    if (NEEDS_ATTENTION.includes(st.state) || ["error", "degraded"].includes(st.state) || st.tradingDisabled) {
      steps = stepUpdate(steps, "server", "error", LIFECYCLE_LABELS[st.state] || st.detail || `Broker state: ${st.state}`);
      return steps;
    }
    if (st.state !== "ready" && st.state !== "executing") {
      steps = stepUpdate(steps, "server", "active", `Broker is ${st.state}…`);
      return steps;
    }
    steps = stepUpdate(steps, "server", "done", `Broker session ${st.state}`);

    // 2. Account & balance
    try {
      const fig = (await fx.figures(accountId, true)).data;
      if (fig.balance != null && fig.equity != null) {
        steps = stepUpdate(steps, "account", "done", `Balance ${fig.balance} ${fig.currency || ""}`.trim());
      } else {
        steps = stepUpdate(steps, "account", "active", "Waiting for balance figures from broker…");
        return steps;
      }
    } catch (err) {
      steps = stepUpdate(steps, "account", "error", err instanceof Error ? err.message : "Balance read failed.");
      return steps;
    }

    // 3. Market data
    const s = await getSettings();
    try {
      const symbols = s.symbols.slice(0, 4);
      const qr = await fx.quotes(accountId, symbols);
      const candles = await getCachedCandles(accountId, symbols[0], "M5", 10, 20_000);
      const q0 = qr.data?.[0];
      if (candles.candles.length > 0 && q0 && q0.status === "ok" && (q0.bid != null || q0.ask != null)) {
        steps = stepUpdate(steps, "market", "done", `${symbols.join(", ")} · ${q0.marketOpen === false ? "market closed (latest close)" : "live quotes"}`);
      } else {
        steps = stepUpdate(steps, "market", "error", "Broker returned no usable quotes or candles for the selected symbols.");
        return steps;
      }
    } catch (err) {
      steps = stepUpdate(steps, "market", "error", err instanceof Error ? err.message : "Market data read failed.");
      return steps;
    }

    // 4. AI ready (real model test, never simulated)
    const roles = await getModelRoles();
    if (forceAi) m.aiReadyAt = null;
    m.checklist = stepUpdate(m.checklist, "ai", "active", "Testing primary and reviewer models…");
    const aiRes = await runAiReadiness(m, roles.primary, roles.reviewer);
    steps = stepUpdate(steps, "ai", aiRes.ok ? "done" : "error", aiRes.detail);
    if (!aiRes.ok) return steps;

    // 5. Engine online (heartbeat from real background loop)
    const hb = await getSystemHeartbeat();
    const hbFresh = hb && Date.now() - new Date(hb).getTime() < Math.max(20_000, TICK_INTERVAL_MS * 3);
    if (hbFresh) {
      steps = stepUpdate(steps, "engine", "done", `Background engine loop active (heartbeat ${Math.round((Date.now() - new Date(hb!).getTime()) / 1000)}s ago)`);
    } else {
      steps = stepUpdate(steps, "engine", "active", "Waiting for background engine heartbeat…");
    }
    m.checklist = steps.map((x) => ({ ...x, checkedAt: now() }));
    return steps;
  })();
  try {
    return await m.checklistBusy;
  } finally {
    m.checklistBusy = undefined;
  }
}

async function getSystemHeartbeat(): Promise<string | null> {
  try {
    const rows = await getDb().select().from(bzcoynRuntime).where(eq(bzcoynRuntime.fxAccountId, "__system__")).limit(1);
    return rows[0]?.lastTickAt?.toISOString() || null;
  } catch {
    return systemLoopState.lastTickAt;
  }
}

export async function writeSystemHeartbeat() {
  const now = new Date();
  systemLoopState.lastTickAt = now.toISOString();
  systemLoopState.running = true;
  try {
    await ensureRuntime("__system__");
    await setRuntime("__system__", { lastTickAt: now });
  } catch { /* non-fatal */ }
}

async function getManagedIds(accountId: string): Promise<string[]> {
  const rt = await ensureRuntime(accountId);
  try { return JSON.parse(rt.managedPositionIds || "[]"); } catch { return []; }
}

async function addManagedIds(accountId: string, ids: string[]) {
  if (!ids.length) return;
  const cur = await getManagedIds(accountId);
  const next = [...new Set([...cur, ...ids])].slice(-200);
  await setRuntime(accountId, { managedPositionIds: JSON.stringify(next) });
}

async function closePositionsList(accountId: string, positions: FxPosition[], keysMap?: Record<string, string>): Promise<{ positionId: string; symbol: string; ok: boolean; state: string; message: string }[]> {
  const results: { positionId: string; symbol: string; ok: boolean; state: string; message: string }[] = [];
  for (const p of positions) {
    const key = keysMap?.[p.brokerPositionId] || `close-${crypto.randomUUID()}`;
    if (keysMap && !keysMap[p.brokerPositionId]) keysMap[p.brokerPositionId] = key;
    try {
      const r = await fx.closePosition(accountId, p.brokerPositionId, undefined, key);
      const o = r.data;
      const ok = !["failed", "rejected"].includes(o.state);
      results.push({ positionId: p.brokerPositionId, symbol: p.symbol, ok, state: o.state, message: o.stateDetail || o.retcodeText || `Close order ${o.state}` });
    } catch (err) {
      results.push({ positionId: p.brokerPositionId, symbol: p.symbol, ok: false, state: "error", message: err instanceof Error ? err.message : "Close failed" });
    }
  }
  return results;
}

async function closeAllForAccount(accountId: string): Promise<{ closedCount: number; failedCount: number; results: { positionId: string; symbol: string; ok: boolean; state: string; message: string }[] }> {
  const r = await fx.positions(accountId);
  const open = r.data || [];
  const results = await closePositionsList(accountId, open);
  await fx.reconcile(accountId).catch(() => undefined);
  return { closedCount: results.filter((x) => x.ok).length, failedCount: results.filter((x) => !x.ok).length, results };
}

export async function tickAccount(accountId: string): Promise<void> {
  const m = memFor(accountId);
  if (m.tickBusy) return;
  m.tickBusy = true;
  try {
    await ensureRuntime(accountId);
    await setRuntime(accountId, { lastTickAt: new Date() });
    const settings = await getSettings();
    if (settings.emergencyStop) {
      await setRuntime(accountId, { engineRunning: false, pauseReason: "Emergency stop active" });
      return;
    }

    const [posR, figR] = await Promise.allSettled([fx.positions(accountId), fx.figures(accountId)]);
    const positions: FxPosition[] = posR.status === "fulfilled" ? posR.value.data || [] : [];
    const equity = figR.status === "fulfilled" ? figR.value.data.equity : null;
    const baseline = await getDayBaseline(accountId, equity);
    if (baseline.dailyHalted) {
      await setRuntime(accountId, { dailyHalted: true });
    }

    // Manage time exits on positions opened by this robot. SL/TP remain at broker.
    const managed = new Set(await getManagedIds(accountId));
    const toTimeClose = positions.filter((p) => {
      if (!managed.has(p.brokerPositionId)) return false;
      const ageMin = p.openedAt ? (Date.now() - new Date(p.openedAt).getTime()) / 60_000 : 0;
      return ageMin >= settings.timeExitMinutes;
    });
    if (toTimeClose.length) {
      await closePositionsList(accountId, toTimeClose, m.closeKeys);
      for (const p of toTimeClose) {
        const stillThere = positions.some((x) => x.brokerPositionId !== p.brokerPositionId);
        void stillThere;
      }
    }

    const rt = await ensureRuntime(accountId);
    if (!rt.engineRunning || baseline.dailyHalted) {
      if (baseline.dailyHalted) await setRuntime(accountId, { pauseReason: `Daily loss limit (${settings.dailyLossPct}%) reached` });
      return;
    }

    const st = (await fx.status(accountId)).data;
    if (!["ready", "executing"].includes(st.state) || st.tradingDisabled) {
      await setRuntime(accountId, { pauseReason: `Broker state: ${st.state}` });
      return;
    }

    const acctForEnv = await safeGetAccount(accountId);
    const acctEnv = acctForEnv?.environment ?? null;
    let specs: FxSymbolSpec[] = [];
    try { specs = await getSymbolSpecs(accountId); } catch { /* broker symbol volume checks optional */ }

    for (const symbol of settings.symbols.slice(0, 4)) {
      const qr = await fx.quotes(accountId, [symbol]);
      const quote = qr.data?.find((q) => q.symbol === symbol) || qr.data?.[0];
      if (!quote) continue;
      const m1 = await getCachedCandles(accountId, symbol, "M1", 120, 15_000);
      const m5 = await getCachedCandles(accountId, symbol, "M5", 320, 30_000);
      const now = Date.now();
      const closed1 = m1.candles.filter((c) => c.timeMs + 60_000 <= now - 1000);
      const closed5 = m5.candles.filter((c) => c.timeMs + 300_000 <= now - 1000);
      const candidate = detectSetup(closed1, closed5);
      if (!candidate) {
        await setRuntime(accountId, { pauseReason: `Watching ${symbol} — no 5m/1m EMA setup` });
        continue;
      }
      if (m.lastCandleDone[symbol] === candidate.candleTimeMs) continue;
      if (m.lastAiErrorAt[symbol] && Date.now() - m.lastAiErrorAt[symbol] < 10 * 60_000) {
        await setRuntime(accountId, { pauseReason: `AI error cooldown on ${symbol} — no new entries` });
        continue;
      }

      const entryRef = candidate.direction === "buy" ? Number(quote.ask) : Number(quote.bid);
      const digits = quote.digits ?? m1.digits;
      const slDist = Math.max(Number(settings.slAtrMult) * candidate.atr, pointSizeFromDigits(digits) * 10);
      const tpDist = slDist * Number(settings.tpStopMult);
      const sl = candidate.direction === "buy" ? entryRef - slDist : entryRef + slDist;
      const tp = candidate.direction === "buy" ? entryRef + tpDist : entryRef - tpDist;
      const slStr = sl.toFixed(digits);
      const tpStr = tp.toFixed(digits);

      const todayNew = (await getTodayNewTrades(accountId)) ?? 0;
      const news = await getNewsEvents(accountId);
      const preRisk = evaluateRiskGate({
        settings, environment: acctEnv,
        engineSource: "engine", engineRunning: true, aiReady: true,
        emergencyStop: settings.emergencyStop, dailyHalted: baseline.dailyHalted,
        todayNewTrades: todayNew, startEquity: baseline.startEquity, currentEquity: numOrNull(equity),
        openPositions: positions, quote, symbolSpec: findSpec(specs, symbol), symbol,
        side: candidate.direction, volume: settings.lotSize, stopLoss: slStr, takeProfit: tpStr, newsEvents: news,
      });
      const preReasons = preRisk.reasons;
      if (preReasons.length) {
        await setRuntime(accountId, { pauseReason: preReasons[0] });
        continue;
      }

      // AI sequence: primary direction -> reviewer only on a setup -> price-move check -> risk gate -> order.
      const roles = await getModelRoles();
      if (!roles.primary) {
        await setRuntime(accountId, { lastError: "No primary AI model configured in Admin." });
        break;
      }
      await ensureDailyAiBudget(settings.dailyAiCapUsd);
      const compactInput = {
        symbol,
        m1Closed: closed1.slice(-12).map((c) => [Number(c.open.toFixed(digits)), Number(c.high.toFixed(digits)), Number(c.low.toFixed(digits)), Number(c.close.toFixed(digits))]),
        m5Closed: closed5.slice(-8).map((c) => [Number(c.open.toFixed(digits)), Number(c.high.toFixed(digits)), Number(c.low.toFixed(digits)), Number(c.close.toFixed(digits))]),
        ema20_1m: Number(candidate.ema20.toFixed(digits)), atr14_1m: Number(candidate.atr.toFixed(digits)),
        spreadPoints: quote.spread, bid: quote.bid, ask: quote.ask,
        openPositions: positions.map((p) => ({ symbol: p.symbol, side: p.side, volume: p.volume })),
        placeholderSetup: candidate.reason,
      };
      const pRes = await callModel({
        provider: roles.primary.provider as Provider, modelId: roles.primary.modelId, role: "primary", jsonMode: true,
        priceIn: roles.primary.priceIn, priceOut: roles.primary.priceOut,
        prompt: `You are the direction model of an MT5 scalping robot. Using ONLY these numbers, decide whether to buy, sell, or stand aside for a short-term trade. Placeholder rule: trade with 5m EMA50/200 trend after a 1m EMA20 pullback. Never martingale or grid. Reply JSON only {"direction":"buy"|"sell"|"none","confidence":0..1,"reason":"short"}. Data: ${JSON.stringify(compactInput)}`,
        maxOutputTokens: 1200, timeoutMs: 25_000,
      });
      await setRuntime(accountId, { lastAiAt: new Date() });
      const decision = parseJsonFromText(pRes.text, DirectionSchema);
      if (decision.direction === "none" || decision.direction !== candidate.direction) {
        m.lastCandleDone[symbol] = candidate.candleTimeMs;
        await setRuntime(accountId, { pauseReason: `${symbol}: AI stood aside (${decision.reason || "no edge"})` });
        continue;
      }

      let reviewerReason = "no reviewer configured";
      if (roles.reviewer && roles.reviewer.enabled) {
        await ensureDailyAiBudget(settings.dailyAiCapUsd);
        const rRes = await callModel({
          provider: roles.reviewer.provider as Provider, modelId: roles.reviewer.modelId, role: "reviewer", jsonMode: true,
          priceIn: roles.reviewer.priceIn, priceOut: roles.reviewer.priceOut,
          prompt: `You are the reviewer risk model. Approve or reject this proposed MT5 trade given the numbers. Reject if spread, volatility, or counter-move risk is poor. Reply JSON only {"decision":"approve"|"reject","reason":"short"}. Trade: side=${decision.direction} symbol=${symbol} volume=${settings.lotSize} SL=${slStr} TP=${tpStr} current bid=${quote.bid} ask=${quote.ask} spread=${quote.spread}pt. Primary reason: ${decision.reason}. Context: ${JSON.stringify({ atr: candidate.atr, ema20: candidate.ema20 })}`,
          maxOutputTokens: 800, timeoutMs: 25_000,
        });
        const review = parseJsonFromText(rRes.text, ReviewSchema);
        reviewerReason = review.reason;
        if (review.decision !== "approve") {
          m.lastCandleDone[symbol] = candidate.candleTimeMs;
          await setRuntime(accountId, { pauseReason: `${symbol}: reviewer rejected (${review.reason || "rejected"})` });
          continue;
        }
      }

      // Price-move check after model latency: cancel if price moved more than half stop distance.
      const freshQ = (await fx.quotes(accountId, [symbol])).data.find((q) => q.symbol === symbol) || quote;
      const nowPrice = decision.direction === "buy" ? Number(freshQ.ask) : Number(freshQ.bid);
      const moved = decision.direction === "buy" ? nowPrice - entryRef : entryRef - nowPrice;
      if (moved > slDist * 0.5 || (decision.direction === "buy" && nowPrice < sl) || (decision.direction === "sell" && nowPrice > sl)) {
        m.lastCandleDone[symbol] = candidate.candleTimeMs;
        await setRuntime(accountId, { pauseReason: `${symbol}: cancelled — price moved too far while AI was thinking` });
        continue;
      }

      const result = await placeMarketOrder({
        accountId, environment: acctEnv, symbol, side: decision.direction,
        volume: settings.lotSize, stopLoss: sl.toFixed(digits), takeProfit: tp.toFixed(digits),
        idempotencyKey: `eng-${crypto.randomUUID()}`, source: "engine",
      });
      m.lastCandleDone[symbol] = candidate.candleTimeMs;
      if (result.ok) {
        await logAudit("engine", "order_opened", `${symbol} ${decision.direction} ${settings.lotSize} (${result.state}) reviewer: ${reviewerReason.slice(0, 120)}`);
        await setRuntime(accountId, { lastError: null, pauseReason: null });
      } else {
        await setRuntime(accountId, { lastError: result.message || "Order was not opened" });
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Engine tick failed";
    await setRuntime(accountId, { lastError: msg }).catch(() => undefined);
  } finally {
    m.tickBusy = false;
  }
}

async function safeGetAccount(id: string): Promise<FxAccount | null> {
  try { return (await fx.getAccount(id)).data; } catch { return null; }
}

export interface OrderOutcome {
  ok: boolean;
  code?: string;
  state: string;
  message: string;
  reasons?: string[];
  order?: {
    id: string; state: string; symbol: string; side: string; volume: string | null;
    filledPrice: string | null; stopLoss: string | null; takeProfit: string | null;
    retcodeText: string | null; brokerPositionId: string | null; needsReconciliation: boolean;
  };
}

export async function placeMarketOrder(params: {
  accountId: string; environment: string | null; symbol: string; side: "buy" | "sell";
  volume: string; stopLoss: string; takeProfit?: string; idempotencyKey: string;
  source: "manual" | "engine"; confirmLive?: boolean;
}): Promise<OrderOutcome> {
  const existing = await getOrderByKey(params.idempotencyKey);
  if (existing) {
    if (existing.fxAccountId !== params.accountId) {
      return { ok: false, state: "rejected", code: "KEY_REUSED", message: "Idempotency key was already used for a different account." };
    }
    if (existing.fxOrderId) {
      try {
        const fresh = await fx.orders({ accountId: params.accountId, limit: 20 });
        const found = (fresh.data || []).find((o) => o.id === existing.fxOrderId);
        if (found) {
          return { ok: !["failed", "rejected"].includes(found.state), state: found.state, message: "Existing idempotent order (not re-sent)", order: {
            id: found.id, state: found.state, symbol: found.symbol, side: found.side, volume: found.volume,
            filledPrice: found.filledPrice, stopLoss: null, takeProfit: null, retcodeText: found.retcodeText,
            brokerPositionId: found.brokerPositionId, needsReconciliation: found.needsReconciliation,
          } };
        }
      } catch { /* fall through to stored state */ }
    }
    return { ok: !["failed", "rejected"].includes(existing.state), state: existing.state, message: existing.error || "Existing order for this idempotency key (not re-sent)" };
  }

  const settings = await getSettings();
  const m = memFor(params.accountId);
  const [stR, figR, posR] = await Promise.allSettled([fx.status(params.accountId), fx.figures(params.accountId), fx.positions(params.accountId)]);
  if (stR.status !== "fulfilled" || !["ready", "executing"].includes(stR.value.data.state)) {
    return { ok: false, state: "not_sent", code: "BROKER_OFFLINE", message: "Broker session is not online and ready. Bring it online before sending orders." };
  }
  const positions = posR.status === "fulfilled" ? posR.value.data || [] : [];
  const equity = figR.status === "fulfilled" ? figR.value.data.equity : null;
  const baseline = await getDayBaseline(params.accountId, equity);
  const qr = await fx.quotes(params.accountId, [params.symbol]);
  const quote = qr.data?.find((q) => q.symbol === params.symbol) || qr.data?.[0];
  let specs: FxSymbolSpec[] = [];
  try { specs = await getSymbolSpecs(params.accountId); } catch { /* optional */ }
  const todayNew = (await getTodayNewTrades(params.accountId)) ?? 0;
  const news = await getNewsEvents(params.accountId);
  const acct = await safeGetAccount(params.accountId);

  const risk = evaluateRiskGate({
    settings, environment: params.environment, engineSource: params.source,
    engineRunning: true, aiReady: m.aiReadyAt != null,
    emergencyStop: settings.emergencyStop, dailyHalted: baseline.dailyHalted,
    todayNewTrades: todayNew, startEquity: baseline.startEquity, currentEquity: numOrNull(equity),
    openPositions: positions, quote, symbolSpec: findSpec(specs, params.symbol),
    symbol: params.symbol, side: params.side, volume: params.volume,
    stopLoss: params.stopLoss, takeProfit: params.takeProfit, newsEvents: news,
    confirmLive: params.confirmLive ?? params.source === "engine",
  });

  // Account-level trading-disabled flags
  if (acct?.tradingDisabled || acct?.tradeAllowed === false) risk.reasons.push("The broker reports trading is disabled on this login.");
  if (risk.reasons.length) {
    return { ok: false, code: "RISK_BLOCKED", state: "not_sent", reasons: risk.reasons, message: risk.reasons.join(" ") };
  }

  const shortId = crypto.randomUUID().replace(/-/g, "").slice(0, 28);
  try {
    const r = await fx.marketOrder(params.accountId, {
      symbol: params.symbol, side: params.side, volume: params.volume,
      stopLoss: Number(params.stopLoss).toFixed(quote?.digits ?? 5),
      ...(params.takeProfit ? { takeProfit: Number(params.takeProfit).toFixed(quote?.digits ?? 5) } : {}),
      comment: params.source === "engine" ? "bzcoyn-robot" : "bzcoyn-manual",
      clientOrderId: `bz-${shortId}`,
    }, params.idempotencyKey);
    const o = r.data;
    await recordOrder({
      idempotencyKey: params.idempotencyKey, fxAccountId: params.accountId, fxOrderId: o.id,
      symbol: params.symbol, side: params.side, volume: params.volume, stopLoss: params.stopLoss,
      takeProfit: params.takeProfit || null, source: params.source, state: o.state, error: o.stateDetail,
    });
    m.dayCache = null;
    if (o.brokerPositionId) await addManagedIds(params.accountId, [o.brokerPositionId]);
    const rejected = ["failed", "rejected"].includes(o.state);
    return {
      ok: !rejected, state: o.state,
      message: o.stateDetail || o.retcodeText || `Order ${o.state}`,
      order: {
        id: o.id, state: o.state, symbol: o.symbol, side: o.side, volume: o.volume,
        filledPrice: o.filledPrice, stopLoss: o.stopLoss, takeProfit: o.takeProfit,
        retcodeText: o.retcodeText, brokerPositionId: o.brokerPositionId, needsReconciliation: o.needsReconciliation,
      },
    };
  } catch (err) {
    m.dayCache = null;
    if (err instanceof FxApiError) {
      const unresolved = err.code === "ORDER_UNRESOLVED" || err.code === "IDEMPOTENCY_IN_FLIGHT" || (err.status === 503 && err.code !== "SEND_FAILED");
      const state = unresolved ? "unknown" : (err.code === "ORDER_REJECTED" || err.code === "NO_PRICE" ? "rejected" : "failed");
      await recordOrder({
        idempotencyKey: params.idempotencyKey, fxAccountId: params.accountId,
        symbol: params.symbol, side: params.side, volume: params.volume, stopLoss: params.stopLoss,
        takeProfit: params.takeProfit || null, source: params.source, state, error: err.message,
      }).catch(() => undefined);
      if (unresolved) {
        fx.reconcile(params.accountId).catch(() => undefined);
        return { ok: false, code: err.code, state: "unknown", message: "Order outcome is unknown — do NOT resend with a new key. Reconcile is running against broker records." };
      }
      return { ok: false, code: err.code, state, message: err.message };
    }
    return { ok: false, code: "ORDER_ERROR", state: "unknown", message: "Unexpected error placing order — check MT5 before retrying." };
  }
}

export async function startEngine(accountId: string): Promise<{ ok: boolean; message: string }> {
  const settings = await getSettings();
  if (settings.emergencyStop) return { ok: false, message: "Emergency stop is active. Release it in Admin first." };
  const st = await fx.status(accountId);
  if (!["ready", "executing"].includes(st.data.state)) return { ok: false, message: `Broker is not connected (state: ${st.data.state}).` };
  const m = memFor(accountId);
  const roles = await getModelRoles();
  const ai = await runAiReadiness(m, roles.primary, roles.reviewer);
  if (!ai.ok) return { ok: false, message: ai.detail };
  await setRuntime(accountId, { engineRunning: true, pauseReason: null, lastError: null });
  await logAudit("session", "engine_started", `Account ${accountId} robot engine started`);
  return { ok: true, message: "Robot engine started. Entries pass through the code risk gate." };
}

export async function stopEngine(accountId: string, reason = "Stopped by user"): Promise<void> {
  await setRuntime(accountId, { engineRunning: false, pauseReason: reason });
}

export async function closeAllForOwner(accountId: string): Promise<{ closedCount: number; failedCount: number; results: { positionId: string; symbol: string; ok: boolean; state: string; message: string }[] }> {
  return closeAllForAccount(accountId);
}

export async function engageEmergencyStop(closeOpenPositions: boolean) {
  const { updateSettings, setEmergencyMemoryOverride } = await import("./store");
  setEmergencyMemoryOverride(true); // immediate in-memory stop even before DB write resolves
  await updateSettings({ emergencyStop: true });
  const linked = await listActiveLinkedAccounts();
  const ids = [...new Set(linked.map((a) => a.fxAccountId))];
  for (const id of ids) await setRuntime(id, { engineRunning: false, pauseReason: "Emergency stop engaged" });
  const outcomes: { accountId: string; closedCount: number; failedCount: number }[] = [];
  if (closeOpenPositions && fxapisConfigured()) {
    for (const id of ids) {
      try {
        const r = await closeAllForAccount(id);
        outcomes.push({ accountId: id, closedCount: r.closedCount, failedCount: r.failedCount });
      } catch {
        outcomes.push({ accountId: id, closedCount: 0, failedCount: -1 });
      }
    }
  }
  await logAudit("admin", "emergency_stop", `Emergency stop engaged; closePositions=${closeOpenPositions}; outcomes=${JSON.stringify(outcomes)}`);
  return outcomes;
}

export async function releaseEmergencyStop() {
  const { updateSettings, setEmergencyMemoryOverride } = await import("./store");
  setEmergencyMemoryOverride(false);
  await updateSettings({ emergencyStop: false });
  await logAudit("admin", "emergency_stop_release", "Emergency stop released. Engines remain stopped until Start.");
}

async function globalTick() {
  if (globalTickInFlight) return;
  globalTickInFlight = true;
  try {
    await writeSystemHeartbeat();
    const running = await listAllRuntimes();
    for (const r of running) {
      if (r.fxAccountId === "__system__" || !r.engineRunning) continue;
      // Best-effort per account; errors are captured inside tickAccount
      await tickAccount(r.fxAccountId);
    }
  } finally {
    globalTickInFlight = false;
  }
}

export function startBackgroundLoop() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  if (process.env.DISABLE_WEB_SCHEDULER === "1") return;
  writeSystemHeartbeat().catch(() => undefined);
  const t = setInterval(() => { globalTick().catch(() => undefined); }, TICK_INTERVAL_MS);
  t.unref?.();
}

export function getLoopInfo() {
  return { running: systemLoopState.running || schedulerStarted, lastTickAt: systemLoopState.lastTickAt, tickIntervalMs: TICK_INTERVAL_MS };
}

export async function runStandaloneLoop() {
  console.log(`[BZCOYN worker] starting standalone engine loop every ${TICK_INTERVAL_MS}ms`);
  startBackgroundLoop();
  await writeSystemHeartbeat();
  setInterval(() => { globalTick().catch((e) => console.error("[BZCOYN worker] tick error", e?.message)); }, TICK_INTERVAL_MS);
}

export function suggestedStopsFor(quotes: QuoteDTO[], atrBySymbol: Record<string, number | null>, settings: SettingsDTO): LiveStateDTO["suggestedStops"] {
  const out: LiveStateDTO["suggestedStops"] = {};
  for (const q of quotes) {
    const digits = q.digits ?? 5;
    const ps = pointSizeFromDigits(digits);
    const a = atrBySymbol[q.symbol];
    if (q.bid == null || q.ask == null || !a) { out[q.symbol] = null; continue; }
    const slD = Math.max(Number(settings.slAtrMult) * a, ps * 10);
    const tpD = slD * Number(settings.tpStopMult);
    out[q.symbol] = {
      buy: { sl: (Number(q.ask) - slD).toFixed(digits), tp: (Number(q.ask) + tpD).toFixed(digits) },
      sell: { sl: (Number(q.bid) + slD).toFixed(digits), tp: (Number(q.bid) - tpD).toFixed(digits) },
    };
  }
  return out;
}

export async function buildLiveState(opts: {
  sessionId: string; accountId: string | null; accountRows: { fxAccountId: string; login: string; server: string; environment: string | null }[];
  isDemoView?: boolean; settings: SettingsDTO; models: LiveStateDTO["models"];
}): Promise<LiveStateDTO> {
  const { sessionId: _sid, settings, models } = opts;
  void _sid;
  if (!opts.accountId) {
    return {
      status: "Disconnected", statusDetail: null, isDemoView: Boolean(opts.isDemoView), account: null,
      accounts: opts.accountRows.map((r) => ({ id: r.fxAccountId, login: r.login, server: r.server, environment: r.environment })),
      checklist: freshChecklist(),
      engine: { running: false, lastTickAt: null, lastError: null, pauseReason: null, dayStartEquity: null, dailyLossLimitPct: settings.dailyLossPct, dailyNewTrades: null, dailyHalted: false },
      summary: null, positions: [], quotes: [], suggestedStops: {}, models, settings, checkedAt: new Date().toISOString(),
    };
  }
  const id = opts.accountId;
  const m = memFor(id);
  const [stR, figR, posR, acctR] = await Promise.allSettled([
    fx.status(id), fx.figures(id), fx.positions(id), fx.getAccount(id),
  ]);
  const st = stR.status === "fulfilled" ? stR.value.data : null;
  const fig: FxFigures | null = figR.status === "fulfilled" ? figR.value.data : null;
  const fxAcct = acctR.status === "fulfilled" ? acctR.value.data : null;
  const rawPos: FxPosition[] = posR.status === "fulfilled" ? posR.value.data || [] : [];
  const positions = rawPos.map(mapPosition);
  const rt = await ensureRuntime(id);
  const baseline = await getDayBaseline(id, fig?.equity ?? null);
  if (baseline.dailyHalted && !rt.dailyHalted) await setRuntime(id, { dailyHalted: true });

  const status = deriveConnectionStatus(st?.state || null, Boolean(fig && fig.balance != null && fig.equity != null), stR.status === "rejected");
  let statusDetail: string | null = null;
  if (stR.status === "rejected") statusDetail = stR.reason instanceof Error ? stR.reason.message : "Broker status unavailable";
  else if (st && LIFECYCLE_LABELS[st.state]) statusDetail = LIFECYCLE_LABELS[st.state];
  else if (st && st.detail && !["ready", "executing"].includes(st.state)) statusDetail = st.detail;
  else if (st && (st.state === "ready" || st.state === "executing") && status === "Connecting") statusDetail = "Waiting for account balance figures from broker…";

  // Live quotes for settings symbols
  const syms = [...new Set([...settings.symbols, ...positions.map((p) => p.symbol)])].slice(0, 8);
  let quotes: QuoteDTO[] = [];
  const atrBySymbol: Record<string, number | null> = {};
  try {
    const qr = await fx.quotes(id, syms);
    quotes = (qr.data || []).map(mapQuote);
  } catch { /* quotes remain [] — never fake prices */ }
  for (const s of syms.slice(0, 3)) {
    atrBySymbol[s] = null;
    try {
      const c = await getCachedCandles(id, s, "M1", 30, 20_000);
      if (c.candles.length >= 15) {
        // simple last-14 true range average for SL/TP suggestion
        let sum = 0;
        for (let i = c.candles.length - 14; i < c.candles.length; i++) {
          const cur = c.candles[i], prev = c.candles[i - 1];
          sum += Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
        }
        atrBySymbol[s] = sum / 14;
      }
    } catch { /* no suggestion when candles unavailable */ }
  }

  const dailyNew = await getTodayNewTrades(id);
  if (fxAcct && (fxAcct.environment || fxAcct.brokerName)) {
    // keep session link cache fresh without touching password (password never received here)
    await linkSessionAccount(opts.sessionId, fxAcct).catch(() => undefined);
  }

  return {
    status,
    statusDetail,
    isDemoView: Boolean(opts.isDemoView),
    account: st || fxAcct ? {
      id, login: fxAcct?.login || "", server: fxAcct?.server || "", brokerName: fxAcct?.brokerName ?? null,
      environment: fxAcct?.environment ?? null, lifecycleState: st?.state || fxAcct?.state || "unknown",
      mode: st?.mode || fxAcct?.mode || "warm_on_demand",
      tradeAllowed: fxAcct?.tradeAllowed ?? null,
    } : null,
    accounts: opts.accountRows.map((r) => ({ id: r.fxAccountId, login: r.login, server: r.server, environment: r.environment })),
    checklist: m.checklist,
    engine: {
      running: rt.engineRunning, lastTickAt: rt.lastTickAt ? rt.lastTickAt.toISOString() : null,
      lastError: rt.lastError, pauseReason: rt.pauseReason || null, dayStartEquity: baseline.startEquity != null ? String(baseline.startEquity) : null,
      dailyLossLimitPct: settings.dailyLossPct, dailyNewTrades: dailyNew, dailyHalted: baseline.dailyHalted,
    },
    summary: fig ? {
      currency: fig.currency, balance: fig.balance, equity: fig.equity, margin: fig.margin, freeMargin: fig.freeMargin,
      marginLevel: fig.marginLevel, floatingProfit: fig.profit, figuresSource: fig.source, figuresObservedAt: fig.observedAt,
      openCount: positions.length,
    } : null,
    positions, quotes, suggestedStops: suggestedStopsFor(quotes, atrBySymbol, settings), models, settings,
    checkedAt: new Date().toISOString(),
  };
}

export async function buildHistory(accountId: string, currency: string | null): Promise<{ todayNet: string | null; currency: string | null; results: ClosedResultDTO[]; note: string | null }> {
  try {
    const r = await fx.deals(accountId, todayUtcStart().toISOString(), 500);
    const deals = r.data || [];
    const sumField = (k: "commission" | "swap" | "profit" | "fee") => deals.reduce((a, d) => a + (numOrNull(d[k]) ?? 0), 0);
    const todayNet = deals.length ? sumField("profit") + sumField("commission") + sumField("swap") + sumField("fee") : null;

    // Group closing deals (and their position deals) for per-trade net results after costs.
    const byPos = new Map<string, typeof deals>();
    for (const d of deals) {
      const key = d.brokerPositionId || d.id;
      const arr = byPos.get(key) || [];
      arr.push(d);
      byPos.set(key, arr);
    }
    const results: ClosedResultDTO[] = [];
    for (const [key, arr] of byPos) {
      const hasClose = arr.some((d) => d.entry === "out" || d.entry === "out_by" || d.entry === "inout" || (numOrNull(d.profit) || 0) !== 0);
      if (!hasClose) continue;
      const last = [...arr].sort((a, b) => new Date(b.dealtAt).getTime() - new Date(a.dealtAt).getTime())[0];
      const gross = arr.reduce((a, d) => a + (numOrNull(d.profit) ?? 0), 0);
      const comm = arr.reduce((a, d) => a + (numOrNull(d.commission) ?? 0), 0);
      const swap = arr.reduce((a, d) => a + (numOrNull(d.swap) ?? 0), 0);
      const fee = arr.reduce((a, d) => a + (numOrNull(d.fee) ?? 0), 0);
      const net = gross + comm + swap + fee;
      const volDeal = arr.find((d) => d.entry === "in" || d.entry === "out");
      results.push({
        id: key, symbol: last.symbol, volume: volDeal?.volume || null, closedAt: last.dealtAt,
        grossProfit: gross.toFixed(2), commission: comm.toFixed(2), swap: swap.toFixed(2), fee: fee.toFixed(2),
        net: net.toFixed(2), currency,
      });
    }
    results.sort((a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime());
    return {
      todayNet: todayNet != null ? todayNet.toFixed(2) : null, currency, results: results.slice(0, 50),
      note: "Net figures use broker deal profit plus reported commission, fee and swap. Spread is already embedded in execution prices.",
    };
  } catch (err) {
    return { todayNet: null, currency, results: [], note: err instanceof Error ? err.message : "Deal history unavailable." };
  }
}

export async function runBacktestForAccount(accountId: string, params: { symbol: string; count: number; commissionPerLot: string; lotSize: string }): Promise<BacktestResult> {
  const [r, r5] = await Promise.all([
    fx.candles(accountId, params.symbol, "M1", Math.min(1000, Math.max(200, params.count))),
    fx.candles(accountId, params.symbol, "M5", 300),
  ]);
  const raw = r.data.candles || [];
  const digitsM5 = r5.data.digits ?? r.data.digits ?? 5;
  const m5Candles = (r5.data.candles || []).map((c) => toCandle(c, pointSizeFromDigits(digitsM5))).sort((a, b) => a.timeMs - b.timeMs);
  const digits = r.data.digits ?? 5;
  const pointSize = pointSizeFromDigits(digits);
  const candles: Candle[] = raw.map((c) => toCandle(c, pointSize)).sort((a, b) => a.timeMs - b.timeMs);
  const qr = await fx.quotes(accountId, [params.symbol]).catch(() => ({ data: [] as FxQuote[] }));
  const q = (qr.data || [])[0];
  const spreadPts = q?.spread || (candles.length ? candles[candles.length - 1].spread / pointSize : 10);
  const settings = await getSettings();
  let specs: FxSymbolSpec[] = [];
  try { specs = await getSymbolSpecs(accountId); } catch { /* default */ }
  const spec = findSpec(specs, params.symbol);
  const contractSize = spec?.contractSize ?? 100;
  const comm = Math.max(0, Number(params.commissionPerLot) || 0);
  const sim = runStrategyBacktest(candles, pointSize, digits, {
    lotSize: Number(params.lotSize) || Number(settings.lotSize),
    contractSize,
    slAtrMult: Number(settings.slAtrMult),
    tpStopMult: Number(settings.tpStopMult),
    timeExitMinutes: settings.timeExitMinutes,
    commissionPerLot: comm,
    defaultSpreadPoints: spreadPts,
  }, null, spec?.currencyProfit || null, m5Candles); // conversion rate omitted -> report exact net points

  const wins = sim.trades.filter((t) => t.netPoints > 0).length;
  const netPoints = sim.trades.reduce((a, t) => a + t.netPoints, 0);
  return {
    symbol: r.data.symbol || params.symbol, timeframe: "M1", candleCount: candles.length,
    from: candles.length ? new Date(candles[0].timeMs).toISOString() : new Date().toISOString(),
    to: candles.length ? new Date(candles[candles.length - 1].timeMs).toISOString() : new Date().toISOString(),
    pointSize, spreadPointsUsed: spreadPts, tradesCount: sim.trades.length, wins, losses: sim.trades.length - wins,
    winRatePct: sim.trades.length ? Number(((wins / sim.trades.length) * 100).toFixed(1)) : null,
    netPoints: Number(netPoints.toFixed(1)), estimatedNetCurrency: null, currency: null,
    commissionPerLot: params.commissionPerLot,
    trades: sim.trades.slice(-40).reverse().map((t) => ({
      side: t.side, entryTime: new Date(t.entryTimeMs).toISOString(), exitTime: new Date(t.exitTimeMs).toISOString(),
      entryPrice: t.entryPrice, exitPrice: t.exitPrice, stopLoss: t.stopLoss, takeProfit: t.takeProfit,
      exitReason: t.exitReason, netPoints: Number(t.netPoints.toFixed(1)),
    })),
    disclaimer: "Historical simulation on real broker M1 candles using the placeholder EMA/ATR rules. Spread is deducted from entry/exit; commission per lot is subtracted per trade in price-equivalent points (point value = 1 point × contract size × lot). Stop-first is assumed if SL and TP occur in the same candle. Not live results and not a profit guarantee.",
  };
}
