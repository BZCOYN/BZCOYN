import type { ChecklistStep, ConnectionStatus, LiveStateDTO, PositionDTO, QuoteDTO, ClosedResultDTO, SettingsDTO, BacktestResult, Provider } from "../../contracts/bzcoyn";
import { fx, FxApiError, fxapisConfigured, type FxAccount, type FxFigures, type FxNewsEvent, type FxPosition, type FxQuote, type FxStatus, type FxSymbolSpec } from "./fxapis";
import { TICK_INTERVAL_MS, LIFECYCLE_LABELS, NEEDS_ATTENTION } from "./config";
import { detectSetup, pointSizeFromDigits, runStrategyBacktest, toCandle, type Candle } from "./indicators";
import { ensureAiBudget, getOpenRouterKey, callModel, listLiveModels, parseJsonFromText, providerKeyConfigured } from "./ai";
import { evaluateDailyLock, evaluatePyramid, johannesburgDate, johannesburgDayStartIso, RegimeSchema, DAILY_LOCK_TZ, type DailyLockRecord } from "./policy";
import { evaluateRiskGate } from "./risk";
import { getSettings, getModelRoles, ensureRuntime, setRuntime, listAllRuntimes, recordOrder, getOrderByKey, logAudit, linkSessionAccount, listActiveLinkedAccounts, type ModelRow, getKv, setKv } from "./store";
import { getDb } from "../queries/connection";
import { bzcoynRuntime } from "@db/schema";
import { eq } from "drizzle-orm";

const STEP_LABELS: ChecklistStep["label"][] = ["Server connection", "Account & balance", "Market data", "AI ready", "Engine online"];
const STEP_KEYS: ChecklistStep["key"][] = ["server", "account", "market", "ai", "engine"];
function freshChecklist(): ChecklistStep[] { return STEP_KEYS.map((key, i) => ({ key, label: STEP_LABELS[i], state: "pending", detail: null, checkedAt: null })); }

interface AccountMem {
  checklist: ChecklistStep[]; checklistBusy?: Promise<ChecklistStep[]>; aiReadyAt: number | null; aiReadySignature: string | null;
  aiBusy?: Promise<{ ok: boolean; detail: string }>; symbols: { at: number; specs: FxSymbolSpec[] } | null;
  news: { at: number; events: FxNewsEvent[] | null } | null;
  candlesM1: Record<string, { at: number; candles: Candle[]; digits: number }>;
  candlesM5: Record<string, { at: number; candles: Candle[]; digits: number }>;
  lastCandleDone: Record<string, number>; lastAiErrorAt: Record<string, number>; closeKeys: Record<string, string>;
  dayCache: { at: number; count: number } | null; tickBusy: boolean;
  lockCache?: { at: number; value: DailyLockBundle }; analystBusy?: boolean; lastAnalystAttemptAt?: number;
}
const memMap = new Map<string, AccountMem>();
function memFor(id: string): AccountMem {
  let m = memMap.get(id);
  if (!m) { m = { checklist: freshChecklist(), aiReadyAt: null, aiReadySignature: null, symbols: null, news: null, candlesM1: {}, candlesM5: {}, lastCandleDone: {}, lastAiErrorAt: {}, closeKeys: {}, dayCache: null, tickBusy: false }; memMap.set(id, m); }
  return m;
}
export const systemLoopState = { lastTickAt: null as string | null, running: false };
let schedulerStarted = false, globalTickInFlight = false;
function stepUpdate(list: ChecklistStep[], key: ChecklistStep["key"], state: ChecklistStep["state"], detail: string | null): ChecklistStep[] { return list.map((s) => s.key === key ? { ...s, state, detail, checkedAt: new Date().toISOString() } : s); }
export function deriveConnectionStatus(lifecycle: string | null, hasFigures: boolean, hasStatusError: boolean): ConnectionStatus {
  if (hasStatusError || !lifecycle) return "Error";
  if (NEEDS_ATTENTION.includes(lifecycle) || ["error", "degraded"].includes(lifecycle)) return "Error";
  if (lifecycle === "ready" || lifecycle === "executing") return hasFigures ? "Connected" : "Connecting";
  if (["created", "standby", "cooling", "offline"].includes(lifecycle)) return "Disconnected";
  return "Connecting";
}
export function mapPosition(p: FxPosition): PositionDTO {
  const ageMinutes = p.openedAt ? Math.max(0, (Date.now() - new Date(p.openedAt).getTime()) / 60_000) : null;
  return { id: p.id, brokerPositionId: p.brokerPositionId, symbol: p.symbol, side: p.side, volume: p.volume, openPrice: p.openPrice, currentPrice: p.currentPrice, stopLoss: p.stopLoss, takeProfit: p.takeProfit, profit: p.profit, swap: p.swap, openedAt: p.openedAt, observedAt: p.observedAt, ageMinutes: ageMinutes == null ? null : Number(ageMinutes.toFixed(1)) };
}
function mapQuote(q: FxQuote): QuoteDTO { return { symbol: q.symbol, status: q.status, bid: q.bid, ask: q.ask, spread: q.spread, digits: q.digits, stale: q.stale, marketOpen: q.marketOpen, ageMs: q.ageMs }; }
function numOrNull(v: string | null | undefined): number | null { if (v == null || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
function todayUtcStart(): Date { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d; }
function todayStr(): string { return johannesburgDate(); }

async function getSymbolSpecs(accountId: string, force = false): Promise<FxSymbolSpec[]> {
  const m = memFor(accountId); if (!force && m.symbols && Date.now() - m.symbols.at < 5 * 60_000) return m.symbols.specs;
  const r = await fx.symbols(accountId, 1000); m.symbols = { at: Date.now(), specs: r.data || [] }; return m.symbols.specs;
}
function findSpec(specs: FxSymbolSpec[], symbol: string): FxSymbolSpec | undefined { return specs.find((s) => s.name === symbol) || specs.find((s) => s.name.toLowerCase() === symbol.toLowerCase()); }
async function getCachedCandles(accountId: string, symbol: string, tf: "M1" | "M5", count: number, maxAgeMs: number): Promise<{ candles: Candle[]; digits: number }> {
  const m = memFor(accountId), cache = tf === "M1" ? m.candlesM1[symbol] : m.candlesM5[symbol];
  if (cache && Date.now() - cache.at < maxAgeMs && cache.candles.length >= Math.min(count, 50)) return { candles: cache.candles, digits: cache.digits };
  const r = await fx.candles(accountId, symbol, tf, count), digits = r.data.digits ?? 5, ps = pointSizeFromDigits(digits);
  const candles = (r.data.candles || []).map((c) => toCandle(c, ps)).sort((a, b) => a.timeMs - b.timeMs);
  if (tf === "M1") m.candlesM1[symbol] = { at: Date.now(), candles, digits }; else m.candlesM5[symbol] = { at: Date.now(), candles, digits };
  return { candles, digits };
}
async function getNewsEvents(accountId: string, force = false): Promise<FxNewsEvent[] | null> {
  const m = memFor(accountId); if (!force && m.news && Date.now() - m.news.at < 5 * 60_000) return m.news.events;
  try { const today = todayStr(), tomorrow = new Date(todayUtcStart().getTime() + 86400_000).toISOString().slice(0, 10), r = await fx.marketEvents(today, tomorrow, "high"), events = r.data?.events || []; m.news = { at: Date.now(), events }; return events; }
  catch { m.news = { at: Date.now(), events: null }; return null; }
}
async function getTodayNewTrades(accountId: string): Promise<number | null> {
  const m = memFor(accountId); if (m.dayCache && Date.now() - m.dayCache.at < 15_000) return m.dayCache.count;
  try { const r = await fx.orders({ accountId, since: new Date(johannesburgDayStartIso()).toISOString(), limit: 200 }), count = (r.data || []).filter((o) => o.intent === "open" && !["rejected", "failed", "cancelled"].includes(o.state)).length; m.dayCache = { at: Date.now(), count }; return count; } catch { return null; }
}

interface DailyLockBundle { startEquity: number | null; dailyHalted: boolean; targetLocked: boolean; lockReason: string | null; lockMessage: string | null; record: DailyLockRecord; currency: string }
async function getDayBaseline(accountId: string, equity: string | null, currency = "ZAR", positions: FxPosition[] = []): Promise<DailyLockBundle> {
  const m = memFor(accountId); if (m.lockCache && Date.now() - m.lockCache.at < 8_000) return m.lockCache.value;
  const rt = await ensureRuntime(accountId), today = johannesburgDate(), eqNum = numOrNull(equity);
  let startEquity = numOrNull(rt.dayStartEquity) ?? eqNum;
  if (rt.dayStartDate !== today) { const reset = await setRuntime(accountId, { dayStartDate: today, dayStartEquity: equity, dailyHalted: false }); startEquity = numOrNull(reset.dayStartEquity) ?? eqNum; }
  const settings = await getSettings(), hist = await buildHistory(accountId, currency), realizedNet = numOrNull(hist.todayNet), prev = await getKv<DailyLockRecord>(`daily-lock:${accountId}`);
  const evaluated = evaluateDailyLock({ settings, currency, realizedNet, startEquity, currentEquity: eqNum, existing: prev, hasOpenPositions: positions.length > 0 });
  if (evaluated.changed) { await setKv(`daily-lock:${accountId}`, evaluated.record).catch(() => undefined); if ((!prev?.targetLocked && evaluated.record.targetLocked) || (!prev?.lossLocked && evaluated.record.lossLocked)) await logAudit("risk", "daily_lock", `${accountId} ${evaluated.record.reason || "lock"}`); }
  const halted = evaluated.record.targetLocked || evaluated.record.lossLocked;
  if (rt.dailyHalted !== halted) await setRuntime(accountId, { dailyHalted: halted });
  const value: DailyLockBundle = { startEquity, dailyHalted: halted, targetLocked: evaluated.record.targetLocked, lockReason: evaluated.lockMessage, lockMessage: evaluated.lockMessage, record: evaluated.record, currency };
  m.lockCache = { at: Date.now(), value }; return value;
}
export async function getDailyLockSnapshot(accountId: string, equity: string | null, currency: string, positions: FxPosition[]) {
  const b = await getDayBaseline(accountId, equity, currency, positions);
  return { date: b.record.date, currency: b.currency, targetAmount: b.record.targetAmount, realizedNet: b.record.realizedNet, targetLocked: b.record.targetLocked, lossLocked: b.record.lossLocked, reason: b.record.reason, lockMessage: b.lockMessage, timezone: DAILY_LOCK_TZ };
}
export async function manualUnlockDailyLock(accountId: string, currency = "ZAR") {
  const key = `daily-lock:${accountId}`, existing = await getKv<DailyLockRecord>(key), today = johannesburgDate();
  const rec: DailyLockRecord = existing && existing.date === today ? { ...existing, targetLocked: false, lossLocked: false, manualUnlock: true, reason: "Manual admin override until next Johannesburg day (audit logged)." } : { date: today, currency: currency || existing?.currency || "ZAR", targetAmount: "0", realizedNet: null, targetLocked: false, lossLocked: false, manualUnlock: true, lockedAt: null, reason: "Manual admin override until next Johannesburg day (audit logged).", deferredReset: false };
  await setKv(key, rec); memFor(accountId).lockCache = undefined; await setRuntime(accountId, { dailyHalted: false });
  await logAudit("admin", "daily_lock_manual_override", `Manual unlock for account ${accountId} on ${today}; expires at next Africa/Johannesburg day.`); return rec;
}

async function runAiReadiness(m: AccountMem, primary: ModelRow | null, reviewer: ModelRow | null): Promise<{ ok: boolean; detail: string }> {
  if (!primary || !primary.enabled) return { ok: false, detail: "No primary AI model is enabled in Admin." };
  if (primary.provider === "openrouter") await getOpenRouterKey();
  if (!providerKeyConfigured(primary.provider as Provider)) return { ok: false, detail: `${primary.provider} API key is not configured on the server.` };
  if (reviewer && reviewer.enabled && !providerKeyConfigured(reviewer.provider as Provider)) return { ok: false, detail: `Reviewer ${reviewer.provider} key is not configured.` };
  const signature = `${primary.provider}:${primary.modelId}|${reviewer ? `${reviewer.provider}:${reviewer.modelId}` : "none"}`;
  if (m.aiBusy) return m.aiBusy;
  m.aiBusy = (async () => {
    try {
      const [pIds, rIds] = await Promise.all([listLiveModels(primary.provider as Provider), reviewer ? listLiveModels(reviewer.provider as Provider) : Promise.resolve([])]);
      if (!pIds.includes(primary.modelId)) return { ok: false, detail: `Primary model ${primary.modelId} is not in the provider live model list.` };
      if (reviewer && !rIds.includes(reviewer.modelId)) return { ok: false, detail: `Reviewer model ${reviewer.modelId} is not in the provider live model list.` };
      if (m.aiReadyAt && Date.now() - m.aiReadyAt < 10 * 60_000 && m.aiReadySignature === signature) return { ok: true, detail: `${primary.modelId} verified recently` };
      const pRes = await callModel({ provider: primary.provider as Provider, modelId: primary.modelId, role: "test", prompt: 'Reply with JSON only: {"ok":true}', priceIn: primary.priceIn, priceOut: primary.priceOut, jsonMode: true, maxOutputTokens: 350, timeoutMs: 30_000 });
      let rNote = "";
      if (reviewer && reviewer.enabled) { const rRes = await callModel({ provider: reviewer.provider as Provider, modelId: reviewer.modelId, role: "test", prompt: 'Reply with JSON only: {"ok":true}', priceIn: reviewer.priceIn, priceOut: reviewer.priceOut, jsonMode: true, maxOutputTokens: 350, timeoutMs: 30_000 }); rNote = ` + reviewer ${reviewer.modelId} (${rRes.latencyMs}ms)`; }
      m.aiReadyAt = Date.now(); m.aiReadySignature = signature;
      return { ok: true, detail: `Primary ${primary.modelId} tested OK (${pRes.latencyMs}ms)${rNote}` };
    } catch (err) { m.aiReadyAt = null; return { ok: false, detail: err instanceof Error ? err.message : "AI model test failed." }; }
    finally { m.aiBusy = undefined; }
  })();
  return m.aiBusy;
}

export async function computeChecklist(accountId: string, forceAi = false): Promise<ChecklistStep[]> {
  const m = memFor(accountId); if (m.checklistBusy) return m.checklistBusy;
  m.checklistBusy = (async () => {
    let steps = freshChecklist(); const now = () => new Date().toISOString();
    if (!fxapisConfigured()) return stepUpdate(steps, "server", "error", "FXAPIS_API_KEY is not set on the server. Add it to server secrets.");
    let st: FxStatus | null = null;
    try { st = (await fx.status(accountId)).data; } catch (err) { return stepUpdate(steps, "server", "error", err instanceof FxApiError ? err.message : "Could not read broker server state."); }
    if (NEEDS_ATTENTION.includes(st.state) || ["error", "degraded"].includes(st.state) || st.tradingDisabled) return stepUpdate(steps, "server", "error", LIFECYCLE_LABELS[st.state] || st.detail || `Broker state: ${st.state}`);
    if (st.state !== "ready" && st.state !== "executing") return stepUpdate(steps, "server", "active", `Broker is ${st.state}…`);
    steps = stepUpdate(steps, "server", "done", `Broker session ${st.state}`);
    try { const fig = (await fx.figures(accountId, true)).data; if (fig.balance == null || fig.equity == null) return stepUpdate(steps, "account", "active", "Waiting for balance figures from broker…"); steps = stepUpdate(steps, "account", "done", `Balance ${fig.balance} ${fig.currency || ""}`.trim()); }
    catch (err) { return stepUpdate(steps, "account", "error", err instanceof Error ? err.message : "Balance read failed."); }
    const s = await getSettings();
    try { const symbols = s.symbols.slice(0, 4), qr = await fx.quotes(accountId, symbols), candles = await getCachedCandles(accountId, symbols[0], "M5", 10, 20_000), q0 = qr.data?.[0]; if (candles.candles.length === 0 || !q0 || q0.status !== "ok" || (q0.bid == null && q0.ask == null)) return stepUpdate(steps, "market", "error", "Broker returned no usable quotes or candles for the selected symbols."); steps = stepUpdate(steps, "market", "done", `${symbols.join(", ")} · ${q0.marketOpen === false ? "market closed (latest close)" : "live quotes"}`); }
    catch (err) { return stepUpdate(steps, "market", "error", err instanceof Error ? err.message : "Market data read failed."); }
    const roles = await getModelRoles();
    if (!s.aiEnabled) { m.aiReadyAt = null; steps = stepUpdate(steps, "ai", "done", "Optional AI analyst OFF — deterministic strategy & risk engine active."); }
    else { if (forceAi) m.aiReadyAt = null; const aiRes = await runAiReadiness(m, roles.primary, roles.reviewer); steps = stepUpdate(steps, "ai", "done", aiRes.ok ? `Optional analyst verified: ${aiRes.detail}` : `Optional AI analyst offline: ${aiRes.detail} — deterministic strategy still active.`); }
    const hb = await getSystemHeartbeat(), hbFresh = hb && Date.now() - new Date(hb).getTime() < Math.max(20_000, TICK_INTERVAL_MS * 3);
    steps = hbFresh ? stepUpdate(steps, "engine", "done", `Background engine loop active (heartbeat ${Math.round((Date.now() - new Date(hb!).getTime()) / 1000)}s ago)`) : stepUpdate(steps, "engine", "active", "Waiting for background engine heartbeat…");
    m.checklist = steps.map((x) => ({ ...x, checkedAt: now() })); return steps;
  })();
  try { return await m.checklistBusy; } finally { m.checklistBusy = undefined; }
}
async function getSystemHeartbeat(): Promise<string | null> { try { const rows = await getDb().select().from(bzcoynRuntime).where(eq(bzcoynRuntime.fxAccountId, "__system__")).limit(1); return rows[0]?.lastTickAt?.toISOString() || null; } catch { return systemLoopState.lastTickAt; } }
export async function writeSystemHeartbeat() { const now = new Date(); systemLoopState.lastTickAt = now.toISOString(); systemLoopState.running = true; try { await ensureRuntime("__system__"); await setRuntime("__system__", { lastTickAt: now }); } catch { /* non-fatal */ } }
async function getManagedIds(accountId: string): Promise<string[]> { const rt = await ensureRuntime(accountId); try { return JSON.parse(rt.managedPositionIds || "[]"); } catch { return []; } }
async function addManagedIds(accountId: string, ids: string[]) { if (!ids.length) return; const cur = await getManagedIds(accountId); await setRuntime(accountId, { managedPositionIds: JSON.stringify([...new Set([...cur, ...ids])].slice(-200)) }); }
async function closePositionsList(accountId: string, positions: FxPosition[], keysMap?: Record<string, string>) {
  const results: { positionId: string; symbol: string; ok: boolean; state: string; message: string }[] = [];
  for (const p of positions) {
    const key = keysMap?.[p.brokerPositionId] || `close-${crypto.randomUUID()}`; if (keysMap && !keysMap[p.brokerPositionId]) keysMap[p.brokerPositionId] = key;
    try { const r = await fx.closePosition(accountId, p.brokerPositionId, undefined, key), o = r.data; results.push({ positionId: p.brokerPositionId, symbol: p.symbol, ok: !["failed", "rejected"].includes(o.state), state: o.state, message: o.stateDetail || o.retcodeText || `Close order ${o.state}` }); }
    catch (err) { results.push({ positionId: p.brokerPositionId, symbol: p.symbol, ok: false, state: "error", message: err instanceof Error ? err.message : "Close failed" }); }
  }
  return results;
}
async function closeAllForAccount(accountId: string) { const open = (await fx.positions(accountId)).data || [], results = await closePositionsList(accountId, open); await fx.reconcile(accountId).catch(() => undefined); return { closedCount: results.filter((x) => x.ok).length, failedCount: results.filter((x) => !x.ok).length, results }; }

async function usdToAccountFactor(accountId: string, currency: string): Promise<{ factor: number | null; source: string | null }> {
  const cur = currency.toUpperCase(); if (cur === "USD") return { factor: 1, source: "identity (USD)" };
  try { const pair = `USD${cur}`, q = (await fx.quotes(accountId, [pair])).data?.[0]; if (q?.bid != null && q?.ask != null) return { factor: (Number(q.bid) + Number(q.ask)) / 2, source: `${pair} broker mid` }; const q2 = (await fx.quotes(accountId, [`${cur}USD`])).data?.[0]; if (q2?.bid != null && q2?.ask != null) return { factor: 1 / ((Number(q2.bid) + Number(q2.ask)) / 2), source: `1 / ${cur}USD broker mid` }; } catch { /* unavailable */ }
  return { factor: null, source: null };
}
interface ExposureEstimate { estimatedOrderMargin: number | null; worstCaseOrderLoss: number | null; basketWorstCaseLoss: number | null; estimatedCosts: number | null; note: string | null }
function computeExposure(opts: { accountId: string; currency: string; leverage: number | null; equity: number | null; symbol: string; side: "buy" | "sell"; volume: string; stopLoss: string; quote: FxQuote; positions: FxPosition[]; specs: FxSymbolSpec[]; fxFactor: number | null; fxSource: string | null; settings: SettingsDTO }): ExposureEstimate {
  const spec = findSpec(opts.specs, opts.symbol), cs = spec?.contractSize || null, lot = Number(opts.volume), entry = opts.side === "buy" ? Number(opts.quote.ask) : Number(opts.quote.bid);
  if (!cs || opts.fxFactor == null) return { estimatedOrderMargin: null, worstCaseOrderLoss: null, basketWorstCaseLoss: null, estimatedCosts: null, note: "Contract size or USD→account-currency conversion unavailable from broker." };
  const lev = opts.leverage && opts.leverage > 0 ? opts.leverage : 100, estimatedOrderMargin = (entry * cs * lot * opts.fxFactor) / lev, worstCaseOrderLoss = Math.abs(entry - Number(opts.stopLoss)) * cs * lot * opts.fxFactor;
  let basketWorstCaseLoss = 0;
  for (const p of opts.positions) {
    if (!p.stopLoss) return { estimatedOrderMargin, worstCaseOrderLoss, basketWorstCaseLoss: null, estimatedCosts: null, note: `Existing ${p.symbol} position has no visible broker stop loss.` };
    const pcs = (findSpec(opts.specs, p.symbol) || spec).contractSize || cs, ref = Number(p.currentPrice ?? p.openPrice ?? entry);
    basketWorstCaseLoss += Math.abs(ref - Number(p.stopLoss)) * pcs * Number(p.volume || 0) * opts.fxFactor;
  }
  const spreadCost = Number(opts.quote.spread || 0) * pointSizeFromDigits(opts.quote.digits ?? 5) * cs * lot * opts.fxFactor, commissionCost = Number(opts.settings.commissionPerLot || 0) * lot;
  return { estimatedOrderMargin, worstCaseOrderLoss, basketWorstCaseLoss, estimatedCosts: spreadCost + commissionCost, note: opts.fxSource ? `Conversion: ${opts.fxSource}` : null };
}
function backgroundAnalystMaybe(accountId: string, settings: SettingsDTO, compactContext: unknown) {
  if (!settings.aiEnabled) return; const m = memFor(accountId), intervalMs = Math.max(0.5, settings.aiIntervalHours || 2) * 3_600_000;
  if (m.analystBusy || (m.lastAnalystAttemptAt && Date.now() - m.lastAnalystAttemptAt < intervalMs)) return;
  m.analystBusy = true; m.lastAnalystAttemptAt = Date.now();
  void (async () => {
    try {
      await ensureAiBudget(settings); const roles = await getModelRoles(); if (!roles.primary) throw new Error("No background analyst model selected in Admin.");
      const r = await callModel({ provider: roles.primary.provider as Provider, modelId: roles.primary.modelId, role: "analyst", prompt: `Optional market-regime analyst for XAUUSD and BTCUSD. NEVER place trades or authorize orders. Return JSON only: market_regime (trend|range|high_volatility|uncertain), bias (bullish|bearish|neutral), confidence (0..1), reasons (max 3 strings), risks (max 3 strings), valid_until (ISO timestamp 20 minutes future). Time ${new Date().toISOString()}. Data: ${JSON.stringify(compactContext).slice(0, 3500)}`, priceIn: roles.primary.priceIn, priceOut: roles.primary.priceOut, jsonMode: true, maxOutputTokens: settings.aiMaxOutputTokens, timeoutMs: 35_000 });
      const parsed = parseJsonFromText(r.text, RegimeSchema);
      await setKv(`analyst:${accountId}`, { lastRunAt: new Date().toISOString(), status: `OK · ${r.underlyingModel || roles.primary.modelId}`, modelId: r.underlyingModel || roles.primary.modelId, summary: `${parsed.market_regime} · ${parsed.bias} · ${Math.round(parsed.confidence * 100)}% · ${parsed.reasons[0] || "No note"}`, validUntil: parsed.valid_until });
      await setRuntime(accountId, { lastAiAt: new Date() });
    } catch (err) { await setKv(`analyst:${accountId}`, { lastRunAt: new Date().toISOString(), status: `Offline: ${err instanceof Error ? err.message : "AI error"} (deterministic trading unaffected)`, summary: null }).catch(() => undefined); }
    finally { m.analystBusy = false; }
  })();
}

export async function tickAccount(accountId: string): Promise<void> {
  const m = memFor(accountId); if (m.tickBusy) return; m.tickBusy = true;
  try {
    await ensureRuntime(accountId); await setRuntime(accountId, { lastTickAt: new Date() }); const settings = await getSettings();
    if (settings.emergencyStop) { await setRuntime(accountId, { engineRunning: false, pauseReason: "Emergency stop active" }); return; }
    const [posR, figR] = await Promise.allSettled([fx.positions(accountId), fx.figures(accountId)]), positions: FxPosition[] = posR.status === "fulfilled" ? posR.value.data || [] : [], fig = figR.status === "fulfilled" ? figR.value.data : null, currency = fig?.currency || "ZAR";
    const baseline = await getDayBaseline(accountId, fig?.equity ?? null, currency, positions), managed = new Set(await getManagedIds(accountId));
    const toTimeClose = positions.filter((p) => managed.has(p.brokerPositionId) && p.openedAt && (Date.now() - new Date(p.openedAt).getTime()) / 60_000 >= settings.timeExitMinutes);
    if (toTimeClose.length) await closePositionsList(accountId, toTimeClose, m.closeKeys);
    if (baseline.dailyHalted) { if (settings.lockClosePositions) { const mine = positions.filter((p) => managed.has(p.brokerPositionId)); if (mine.length) await closePositionsList(accountId, mine, m.closeKeys); } await setRuntime(accountId, { engineRunning: false, dailyHalted: true, pauseReason: baseline.lockMessage || "Daily lock active" }); return; }
    const rt = await ensureRuntime(accountId); if (!rt.engineRunning) return;
    const st = (await fx.status(accountId)).data;
    if (!["ready", "executing"].includes(st.state) || st.tradingDisabled) { await setRuntime(accountId, { pauseReason: `Broker state: ${st.state}` }); return; }
    const acctForEnv = await safeGetAccount(accountId), acctEnv = acctForEnv?.environment ?? null;
    let specs: FxSymbolSpec[] = []; try { specs = await getSymbolSpecs(accountId); } catch { /* optional */ }
    const fxConv = await usdToAccountFactor(accountId, currency);
    for (const symbol of settings.symbols.slice(0, 4)) {
      const qr = await fx.quotes(accountId, [symbol]), quote = qr.data?.find((q) => q.symbol === symbol) || qr.data?.[0]; if (!quote) continue;
      const m1 = await getCachedCandles(accountId, symbol, "M1", 120, 15_000), m5 = await getCachedCandles(accountId, symbol, "M5", 320, 30_000), now = Date.now();
      const closed1 = m1.candles.filter((c) => c.timeMs + 60_000 <= now - 1000), closed5 = m5.candles.filter((c) => c.timeMs + 300_000 <= now - 1000);
      backgroundAnalystMaybe(accountId, settings, { symbol, m5: closed5.slice(-10), positions: positions.map((p) => ({ symbol: p.symbol, side: p.side, volume: p.volume, profit: p.profit })) });
      const candidate = detectSetup(closed1, closed5);
      if (!candidate) { await setRuntime(accountId, { pauseReason: `Watching ${symbol} — no deterministic 5m/1m EMA setup` }); continue; }
      if (m.lastCandleDone[symbol] === candidate.candleTimeMs) continue;
      const entryRef = candidate.direction === "buy" ? Number(quote.ask) : Number(quote.bid), digits = quote.digits ?? m1.digits;
      const slDist = Math.max(Number(settings.slAtrMult) * candidate.atr, pointSizeFromDigits(digits) * 10), tpDist = slDist * Number(settings.tpStopMult);
      const sl = candidate.direction === "buy" ? entryRef - slDist : entryRef + slDist, tp = candidate.direction === "buy" ? entryRef + tpDist : entryRef - tpDist;
      const slStr = sl.toFixed(digits), tpStr = tp.toFixed(digits);
      const pyramid = evaluatePyramid({ settings, positions, symbol, proposedVolume: settings.lotSize, estimatedCosts: 0 });
      if (pyramid.reasons.length) { await setRuntime(accountId, { pauseReason: pyramid.reasons[0] }); m.lastCandleDone[symbol] = candidate.candleTimeMs; continue; }
      const exp = computeExposure({ accountId, currency, leverage: acctForEnv?.leverage ?? null, equity: numOrNull(fig?.equity ?? null), symbol, side: candidate.direction, volume: settings.lotSize, stopLoss: slStr, quote, positions, specs, fxFactor: fxConv.factor, fxSource: fxConv.source, settings });
      if (pyramid.isAddOn && exp.estimatedCosts != null) { const p2 = evaluatePyramid({ settings, positions, symbol, proposedVolume: settings.lotSize, estimatedCosts: exp.estimatedCosts }); if (p2.reasons.length) { await setRuntime(accountId, { pauseReason: p2.reasons[0] }); m.lastCandleDone[symbol] = candidate.candleTimeMs; continue; } }
      const todayNew = (await getTodayNewTrades(accountId)) ?? 0, news = await getNewsEvents(accountId);
      const risk = evaluateRiskGate({ settings, environment: acctEnv, engineSource: "engine", engineRunning: true, aiReady: true, emergencyStop: settings.emergencyStop, dailyHalted: baseline.dailyHalted, dailyLockReason: baseline.lockReason, todayNewTrades: todayNew, startEquity: baseline.startEquity, currentEquity: numOrNull(fig?.equity ?? null), openPositions: positions, quote, symbolSpec: findSpec(specs, symbol), symbol, side: candidate.direction, volume: settings.lotSize, stopLoss: slStr, takeProfit: tpStr, newsEvents: news, margin: fig?.margin, freeMargin: fig?.freeMargin, estimatedOrderMargin: exp.estimatedOrderMargin, worstCaseOrderLoss: exp.worstCaseOrderLoss, basketWorstCaseLoss: exp.basketWorstCaseLoss });
      if (exp.estimatedOrderMargin == null || exp.worstCaseOrderLoss == null || exp.basketWorstCaseLoss == null) risk.reasons.push(exp.note || "Could not verify order margin and stop-loss risk in account currency.");
      if (risk.reasons.length) { await setRuntime(accountId, { pauseReason: risk.reasons[0] }); continue; }
      const freshQ = (await fx.quotes(accountId, [symbol])).data.find((q) => q.symbol === symbol) || quote, nowPrice = candidate.direction === "buy" ? Number(freshQ.ask) : Number(freshQ.bid);
      if (Math.abs(nowPrice - entryRef) > slDist * 0.25) { m.lastCandleDone[symbol] = candidate.candleTimeMs; await setRuntime(accountId, { pauseReason: `${symbol}: signal expired after fresh-quote check` }); continue; }
      const result = await placeMarketOrder({ accountId, environment: acctEnv, symbol, side: candidate.direction, volume: settings.lotSize, stopLoss: sl.toFixed(digits), takeProfit: tp.toFixed(digits), idempotencyKey: `eng-${crypto.randomUUID()}`, source: "engine" });
      m.lastCandleDone[symbol] = candidate.candleTimeMs;
      if (result.ok) { await logAudit("engine", "order_opened", `${symbol} ${candidate.direction} ${settings.lotSize} (${result.state}); deterministic signal, SL=${slStr}, TP=${tpStr}`); await setRuntime(accountId, { lastError: null, pauseReason: null }); }
      else await setRuntime(accountId, { lastError: result.message || "Order was not opened" });
    }
  } catch (err) { await setRuntime(accountId, { lastError: err instanceof Error ? err.message : "Engine tick failed" }).catch(() => undefined); }
  finally { m.tickBusy = false; }
}

async function safeGetAccount(id: string): Promise<FxAccount | null> { try { return (await fx.getAccount(id)).data; } catch { return null; } }
export interface OrderOutcome {
  ok: boolean; code?: string; state: string; message: string; reasons?: string[];
  order?: { id: string; state: string; symbol: string; side: string; volume: string | null; filledPrice: string | null; stopLoss: string | null; takeProfit: string | null; retcodeText: string | null; brokerPositionId: string | null; needsReconciliation: boolean };
}
export async function placeMarketOrder(params: { accountId: string; environment: string | null; symbol: string; side: "buy" | "sell"; volume: string; stopLoss: string; takeProfit?: string; idempotencyKey: string; source: "manual" | "engine"; confirmLive?: boolean }): Promise<OrderOutcome> {
  const existing = await getOrderByKey(params.idempotencyKey);
  if (existing) {
    if (existing.fxAccountId !== params.accountId) return { ok: false, state: "rejected", code: "KEY_REUSED", message: "Idempotency key was already used for a different account." };
    if (existing.fxOrderId) {
      try { const found = (await fx.orders({ accountId: params.accountId, limit: 20 })).data?.find((o) => o.id === existing.fxOrderId); if (found) return { ok: !["failed", "rejected"].includes(found.state), state: found.state, message: "Existing idempotent order (not re-sent)", order: { id: found.id, state: found.state, symbol: found.symbol, side: found.side, volume: found.volume, filledPrice: found.filledPrice, stopLoss: null, takeProfit: null, retcodeText: found.retcodeText, brokerPositionId: found.brokerPositionId, needsReconciliation: found.needsReconciliation } }; } catch { /* fallback */ }
    }
    return { ok: !["failed", "rejected"].includes(existing.state), state: existing.state, message: existing.error || "Existing order (not re-sent)" };
  }
  const settings = await getSettings(), m = memFor(params.accountId), [stR, figR, posR] = await Promise.allSettled([fx.status(params.accountId), fx.figures(params.accountId), fx.positions(params.accountId)]);
  if (stR.status !== "fulfilled" || !["ready", "executing"].includes(stR.value.data.state)) return { ok: false, state: "not_sent", code: "BROKER_OFFLINE", message: "Broker session is not online and ready. Bring it online before sending orders." };
  const positions = posR.status === "fulfilled" ? posR.value.data || [] : [], equity = figR.status === "fulfilled" ? figR.value.data.equity : null, currency = figR.status === "fulfilled" ? (figR.value.data.currency || "ZAR") : "ZAR";
  const baseline = await getDayBaseline(params.accountId, equity, currency, positions), qr = await fx.quotes(params.accountId, [params.symbol]), quote = qr.data?.find((q) => q.symbol === params.symbol) || qr.data?.[0];
  let specs: FxSymbolSpec[] = []; try { specs = await getSymbolSpecs(params.accountId); } catch { /* optional */ }
  const todayNew = (await getTodayNewTrades(params.accountId)) ?? 0, news = await getNewsEvents(params.accountId), acct = await safeGetAccount(params.accountId);
  const risk = evaluateRiskGate({ settings, environment: params.environment, engineSource: params.source, engineRunning: true, aiReady: m.aiReadyAt != null, emergencyStop: settings.emergencyStop, dailyHalted: baseline.dailyHalted, todayNewTrades: todayNew, startEquity: baseline.startEquity, currentEquity: numOrNull(equity), openPositions: positions, quote, symbolSpec: findSpec(specs, params.symbol), symbol: params.symbol, side: params.side, volume: params.volume, stopLoss: params.stopLoss, takeProfit: params.takeProfit, newsEvents: news, dailyLockReason: baseline.lockReason, margin: figR.status === "fulfilled" ? figR.value.data.margin : null, freeMargin: figR.status === "fulfilled" ? figR.value.data.freeMargin : null, confirmLive: params.confirmLive ?? params.source === "engine" });
  const conv = await usdToAccountFactor(params.accountId, currency), exp = computeExposure({ accountId: params.accountId, currency, leverage: acct?.leverage ?? null, equity: numOrNull(equity), symbol: params.symbol, side: params.side, volume: params.volume, stopLoss: params.stopLoss, quote: quote!, positions, specs, fxFactor: conv.factor, fxSource: conv.source, settings });
  const extraRisk = evaluateRiskGate({ settings, environment: params.environment, engineSource: params.source, engineRunning: true, aiReady: true, emergencyStop: settings.emergencyStop, dailyHalted: baseline.dailyHalted, todayNewTrades: 0, startEquity: baseline.startEquity, currentEquity: numOrNull(equity), openPositions: positions, quote, symbol: params.symbol, side: params.side, volume: params.volume, stopLoss: params.stopLoss, newsEvents: news, margin: figR.status === "fulfilled" ? figR.value.data.margin : null, freeMargin: figR.status === "fulfilled" ? figR.value.data.freeMargin : null, estimatedOrderMargin: exp.estimatedOrderMargin, worstCaseOrderLoss: exp.worstCaseOrderLoss, basketWorstCaseLoss: exp.basketWorstCaseLoss });
  risk.reasons.push(...extraRisk.reasons.filter((x) => /margin|risk/i.test(x)));
  if (positions.some((p) => p.symbol === params.symbol)) { const pyramid = evaluatePyramid({ settings, positions, symbol: params.symbol, proposedVolume: params.volume, estimatedCosts: exp.estimatedCosts || 0 }); risk.reasons.push(...pyramid.reasons); }
  if (exp.estimatedOrderMargin == null || exp.worstCaseOrderLoss == null || exp.basketWorstCaseLoss == null) risk.reasons.push(exp.note || "Could not verify order margin and stop-loss risk in account currency.");
  if (acct?.tradingDisabled || acct?.tradeAllowed === false) risk.reasons.push("The broker reports trading is disabled on this login.");
  const uniqueReasons = [...new Set(risk.reasons)];
  if (uniqueReasons.length) return { ok: false, code: "RISK_BLOCKED", state: "not_sent", reasons: uniqueReasons, message: uniqueReasons.join(" ") };
  const shortId = crypto.randomUUID().replace(/-/g, "").slice(0, 28);
  try {
    const o = (await fx.marketOrder(params.accountId, { symbol: params.symbol, side: params.side, volume: params.volume, stopLoss: Number(params.stopLoss).toFixed(quote?.digits ?? 5), ...(params.takeProfit ? { takeProfit: Number(params.takeProfit).toFixed(quote?.digits ?? 5) } : {}), comment: params.source === "engine" ? "bzcoyn-robot" : "bzcoyn-manual", clientOrderId: `bz-${shortId}` }, params.idempotencyKey)).data;
    await recordOrder({ idempotencyKey: params.idempotencyKey, fxAccountId: params.accountId, fxOrderId: o.id, symbol: params.symbol, side: params.side, volume: params.volume, stopLoss: params.stopLoss, takeProfit: params.takeProfit || null, source: params.source, state: o.state, error: o.stateDetail }); m.dayCache = null;
    if (o.brokerPositionId) await addManagedIds(params.accountId, [o.brokerPositionId]);
    const rejected = ["failed", "rejected"].includes(o.state);
    return { ok: !rejected, state: o.state, message: o.stateDetail || o.retcodeText || `Order ${o.state}`, order: { id: o.id, state: o.state, symbol: o.symbol, side: o.side, volume: o.volume, filledPrice: o.filledPrice, stopLoss: o.stopLoss, takeProfit: o.takeProfit, retcodeText: o.retcodeText, brokerPositionId: o.brokerPositionId, needsReconciliation: o.needsReconciliation } };
  } catch (err) {
    m.dayCache = null;
    if (err instanceof FxApiError) {
      const unresolved = err.code === "ORDER_UNRESOLVED" || err.code === "IDEMPOTENCY_IN_FLIGHT" || (err.status === 503 && err.code !== "SEND_FAILED"), state = unresolved ? "unknown" : (err.code === "ORDER_REJECTED" || err.code === "NO_PRICE" ? "rejected" : "failed");
      await recordOrder({ idempotencyKey: params.idempotencyKey, fxAccountId: params.accountId, symbol: params.symbol, side: params.side, volume: params.volume, stopLoss: params.stopLoss, takeProfit: params.takeProfit || null, source: params.source, state, error: err.message }).catch(() => undefined);
      if (unresolved) { fx.reconcile(params.accountId).catch(() => undefined); return { ok: false, code: err.code, state: "unknown", message: "Order outcome is unknown — do NOT resend with a new key. Reconcile is running." }; }
      return { ok: false, code: err.code, state, message: err.message };
    }
    return { ok: false, code: "ORDER_ERROR", state: "unknown", message: "Unexpected error placing order — check MT5 before retrying." };
  }
}

export async function startEngine(accountId: string): Promise<{ ok: boolean; message: string }> {
  const settings = await getSettings(); if (settings.emergencyStop) return { ok: false, message: "Emergency stop is active. Release it in Admin first." };
  const st = await fx.status(accountId); if (!["ready", "executing"].includes(st.data.state)) return { ok: false, message: `Broker is not connected (state: ${st.data.state}).` };
  const [fig, pos] = await Promise.all([fx.figures(accountId).catch(() => null), fx.positions(accountId).catch(() => null)]), lock = await getDayBaseline(accountId, fig?.data.equity ?? null, fig?.data.currency || "ZAR", pos?.data || []);
  if (lock.dailyHalted) return { ok: false, message: lock.lockMessage || "Daily lock is active." };
  await setRuntime(accountId, { engineRunning: true, pauseReason: null, lastError: null }); await logAudit("session", "engine_started", `Account ${accountId} robot engine started`);
  return { ok: true, message: "Robot engine started. Entries pass through the code risk gate." };
}
export async function stopEngine(accountId: string, reason = "Stopped by user"): Promise<void> { await setRuntime(accountId, { engineRunning: false, pauseReason: reason }); }
export async function closeAllForOwner(accountId: string) { return closeAllForAccount(accountId); }
export async function engageEmergencyStop(closeOpenPositions: boolean) {
  const { updateSettings, setEmergencyMemoryOverride } = await import("./store"); setEmergencyMemoryOverride(true); await updateSettings({ emergencyStop: true });
  const ids = [...new Set((await listActiveLinkedAccounts()).map((a) => a.fxAccountId))];
  for (const id of ids) await setRuntime(id, { engineRunning: false, pauseReason: "Emergency stop engaged" });
  const outcomes: { accountId: string; closedCount: number; failedCount: number }[] = [];
  if (closeOpenPositions && fxapisConfigured()) for (const id of ids) { try { const r = await closeAllForAccount(id); outcomes.push({ accountId: id, closedCount: r.closedCount, failedCount: r.failedCount }); } catch { outcomes.push({ accountId: id, closedCount: 0, failedCount: -1 }); } }
  await logAudit("admin", "emergency_stop", `Emergency stop engaged; closePositions=${closeOpenPositions}`); return outcomes;
}
export async function releaseEmergencyStop() { const { updateSettings, setEmergencyMemoryOverride } = await import("./store"); setEmergencyMemoryOverride(false); await updateSettings({ emergencyStop: false }); await logAudit("admin", "emergency_stop_release", "Emergency stop released. Engines remain stopped."); }
async function globalTick() {
  if (globalTickInFlight) return; globalTickInFlight = true;
  try { await writeSystemHeartbeat(); for (const r of await listAllRuntimes()) if (r.fxAccountId !== "__system__" && r.engineRunning) await tickAccount(r.fxAccountId); }
  finally { globalTickInFlight = false; }
}
export function startBackgroundLoop() { if (schedulerStarted) return; schedulerStarted = true; if (process.env.DISABLE_WEB_SCHEDULER === "1") return; writeSystemHeartbeat().catch(() => undefined); const t = setInterval(() => { globalTick().catch(() => undefined); }, TICK_INTERVAL_MS); t.unref?.(); }
export function getLoopInfo() { return { running: systemLoopState.running || schedulerStarted, lastTickAt: systemLoopState.lastTickAt, tickIntervalMs: TICK_INTERVAL_MS }; }
export async function runStandaloneLoop() { console.log(`[BZCOYN worker] starting standalone engine loop every ${TICK_INTERVAL_MS}ms`); startBackgroundLoop(); await writeSystemHeartbeat(); setInterval(() => { globalTick().catch((e) => console.error("[BZCOYN worker] tick error", e?.message)); }, TICK_INTERVAL_MS); }

export function suggestedStopsFor(quotes: QuoteDTO[], atrBySymbol: Record<string, number | null>, settings: SettingsDTO): LiveStateDTO["suggestedStops"] {
  const out: LiveStateDTO["suggestedStops"] = {};
  for (const q of quotes) { const digits = q.digits ?? 5, ps = pointSizeFromDigits(digits), a = atrBySymbol[q.symbol]; if (q.bid == null || q.ask == null || !a) { out[q.symbol] = null; continue; } const slD = Math.max(Number(settings.slAtrMult) * a, ps * 10), tpD = slD * Number(settings.tpStopMult); out[q.symbol] = { buy: { sl: (Number(q.ask) - slD).toFixed(digits), tp: (Number(q.ask) + tpD).toFixed(digits) }, sell: { sl: (Number(q.bid) + slD).toFixed(digits), tp: (Number(q.bid) - tpD).toFixed(digits) } }; }
  return out;
}
export async function buildLiveState(opts: { sessionId: string; accountId: string | null; accountRows: { fxAccountId: string; login: string; server: string; environment: string | null }[]; isDemoView?: boolean; settings: SettingsDTO; models: LiveStateDTO["models"] }): Promise<LiveStateDTO> {
  const { settings, models } = opts;
  if (!opts.accountId) return { status: "Disconnected", statusDetail: null, isDemoView: Boolean(opts.isDemoView), account: null, accounts: opts.accountRows.map((r) => ({ id: r.fxAccountId, login: r.login, server: r.server, environment: r.environment })), checklist: freshChecklist(), engine: { running: false, lastTickAt: null, lastError: null, pauseReason: null, dayStartEquity: null, dailyLossLimitPct: settings.dailyLossPct, dailyNewTrades: null, dailyHalted: false }, summary: null, positions: [], quotes: [], suggestedStops: {}, models, settings, checkedAt: new Date().toISOString() };
  const id = opts.accountId, m = memFor(id), [stR, figR, posR, acctR] = await Promise.allSettled([fx.status(id), fx.figures(id), fx.positions(id), fx.getAccount(id)]);
  const st = stR.status === "fulfilled" ? stR.value.data : null, fig: FxFigures | null = figR.status === "fulfilled" ? figR.value.data : null, fxAcct = acctR.status === "fulfilled" ? acctR.value.data : null, rawPos: FxPosition[] = posR.status === "fulfilled" ? posR.value.data || [] : [], positions = rawPos.map(mapPosition), rt = await ensureRuntime(id);
  const baseline = await getDayBaseline(id, fig?.equity ?? null, fig?.currency || "ZAR", rawPos);
  const status = deriveConnectionStatus(st?.state || null, Boolean(fig && fig.balance != null && fig.equity != null), stR.status === "rejected");
  let statusDetail: string | null = stR.status === "rejected" ? (stR.reason instanceof Error ? stR.reason.message : "Broker status unavailable") : st && LIFECYCLE_LABELS[st.state] ? LIFECYCLE_LABELS[st.state] : st?.detail || null;
  const syms = [...new Set([...settings.symbols, ...positions.map((p) => p.symbol)])].slice(0, 8);
  let quotes: QuoteDTO[] = []; const atrBySymbol: Record<string, number | null> = {};
  try { quotes = ((await fx.quotes(id, syms)).data || []).map(mapQuote); } catch { /* no fake prices */ }
  for (const s of syms.slice(0, 3)) { atrBySymbol[s] = null; try { const c = await getCachedCandles(id, s, "M1", 30, 20_000); if (c.candles.length >= 15) { let sum = 0; for (let i = c.candles.length - 14; i < c.candles.length; i++) { const cur = c.candles[i], prev = c.candles[i - 1]; sum += Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)); } atrBySymbol[s] = sum / 14; } } catch { /* none */ } }
  const dailyNew = await getTodayNewTrades(id); if (fxAcct && (fxAcct.environment || fxAcct.brokerName)) await linkSessionAccount(opts.sessionId, fxAcct).catch(() => undefined);
  const analystInfo = await getKv<LiveStateDTO["analyst"]>(`analyst:${id}`).catch(() => null);
  return {
    status, statusDetail, isDemoView: Boolean(opts.isDemoView),
    account: st || fxAcct ? { id, login: fxAcct?.login || "", server: fxAcct?.server || "", brokerName: fxAcct?.brokerName ?? null, environment: fxAcct?.environment ?? null, lifecycleState: st?.state || fxAcct?.state || "unknown", mode: st?.mode || fxAcct?.mode || "warm_on_demand", tradeAllowed: fxAcct?.tradeAllowed ?? null } : null,
    accounts: opts.accountRows.map((r) => ({ id: r.fxAccountId, login: r.login, server: r.server, environment: r.environment })), checklist: m.checklist,
    engine: { running: rt.engineRunning, lastTickAt: rt.lastTickAt ? rt.lastTickAt.toISOString() : null, lastError: rt.lastError, pauseReason: rt.pauseReason || null, dayStartEquity: baseline.startEquity != null ? String(baseline.startEquity) : null, dailyLossLimitPct: settings.dailyLossPct, dailyNewTrades: dailyNew, dailyHalted: baseline.dailyHalted },
    summary: fig ? { currency: fig.currency, balance: fig.balance, equity: fig.equity, margin: fig.margin, freeMargin: fig.freeMargin, marginLevel: fig.marginLevel, floatingProfit: fig.profit, figuresSource: fig.source, figuresObservedAt: fig.observedAt, openCount: positions.length } : null,
    positions, quotes, suggestedStops: suggestedStopsFor(quotes, atrBySymbol, settings), models, settings,
    dailyLock: { date: baseline.record.date, currency: baseline.currency, targetAmount: baseline.record.targetAmount, realizedNet: baseline.record.realizedNet, targetLocked: baseline.record.targetLocked, lossLocked: baseline.record.lossLocked, reason: baseline.record.reason, lockMessage: baseline.lockMessage, timezone: DAILY_LOCK_TZ },
    analyst: analystInfo ? { ...analystInfo, enabled: settings.aiEnabled } : { enabled: settings.aiEnabled, lastRunAt: null, status: settings.aiEnabled ? "Waiting for scheduled analysis" : "Optional analyst disabled", summary: null }, checkedAt: new Date().toISOString(),
  };
}

export async function buildHistory(accountId: string, currency: string | null): Promise<{ todayNet: string | null; currency: string | null; results: ClosedResultDTO[]; note: string | null }> {
  try {
    const deals = (await fx.deals(accountId, new Date(johannesburgDayStartIso()).toISOString(), 500)).data || [], sumField = (k: "commission" | "swap" | "profit" | "fee") => deals.reduce((a, d) => a + (numOrNull(d[k]) ?? 0), 0), todayNet = deals.length ? sumField("profit") + sumField("commission") + sumField("swap") + sumField("fee") : null;
    const byPos = new Map<string, typeof deals>();
    for (const d of deals) { const key = d.brokerPositionId || d.id, arr = byPos.get(key) || []; arr.push(d); byPos.set(key, arr); }
    const results: ClosedResultDTO[] = [];
    for (const [key, arr] of byPos) {
      if (!arr.some((d) => d.entry === "out" || d.entry === "out_by" || d.entry === "inout" || (numOrNull(d.profit) || 0) !== 0)) continue;
      const last = [...arr].sort((a, b) => new Date(b.dealtAt).getTime() - new Date(a.dealtAt).getTime())[0], gross = arr.reduce((a, d) => a + (numOrNull(d.profit) ?? 0), 0), comm = arr.reduce((a, d) => a + (numOrNull(d.commission) ?? 0), 0), swap = arr.reduce((a, d) => a + (numOrNull(d.swap) ?? 0), 0), fee = arr.reduce((a, d) => a + (numOrNull(d.fee) ?? 0), 0), volDeal = arr.find((d) => d.entry === "in" || d.entry === "out");
      results.push({ id: key, symbol: last.symbol, volume: volDeal?.volume || null, closedAt: last.dealtAt, grossProfit: gross.toFixed(2), commission: comm.toFixed(2), swap: swap.toFixed(2), fee: fee.toFixed(2), net: (gross + comm + swap + fee).toFixed(2), currency });
    }
    results.sort((a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime());
    return { todayNet: todayNet != null ? todayNet.toFixed(2) : null, currency, results: results.slice(0, 50), note: "Net figures use broker deal profit plus commission, fee and swap. Spread is embedded in execution prices." };
  } catch (err) { return { todayNet: null, currency, results: [], note: err instanceof Error ? err.message : "Deal history unavailable." }; }
}
export async function runBacktestForAccount(accountId: string, params: { symbol: string; count: number; commissionPerLot: string; lotSize: string }): Promise<BacktestResult> {
  const [r, r5] = await Promise.all([fx.candles(accountId, params.symbol, "M1", Math.min(1000, Math.max(200, params.count))), fx.candles(accountId, params.symbol, "M5", 300)]);
  const raw = r.data.candles || [], digitsM5 = r5.data.digits ?? r.data.digits ?? 5, m5Candles = (r5.data.candles || []).map((c) => toCandle(c, pointSizeFromDigits(digitsM5))).sort((a, b) => a.timeMs - b.timeMs), digits = r.data.digits ?? 5, pointSize = pointSizeFromDigits(digits), candles: Candle[] = raw.map((c) => toCandle(c, pointSize)).sort((a, b) => a.timeMs - b.timeMs);
  const q = (await fx.quotes(accountId, [params.symbol]).catch(() => ({ data: [] as FxQuote[] }))).data?.[0], spreadPts = q?.spread || (candles.length ? candles[candles.length - 1].spread / pointSize : 10), settings = await getSettings();
  let specs: FxSymbolSpec[] = []; try { specs = await getSymbolSpecs(accountId); } catch { /* default */ }
  const spec = findSpec(specs, params.symbol), contractSize = spec?.contractSize ?? 100, comm = Math.max(0, Number(params.commissionPerLot) || 0);
  const sim = runStrategyBacktest(candles, pointSize, digits, { lotSize: Number(params.lotSize) || Number(settings.lotSize), contractSize, slAtrMult: Number(settings.slAtrMult), tpStopMult: Number(settings.tpStopMult), timeExitMinutes: settings.timeExitMinutes, commissionPerLot: comm, defaultSpreadPoints: spreadPts }, null, spec?.currencyProfit || null, m5Candles);
  const wins = sim.trades.filter((t) => t.netPoints > 0).length, netPoints = sim.trades.reduce((a, t) => a + t.netPoints, 0);
  return {
    symbol: r.data.symbol || params.symbol, timeframe: "M1", candleCount: candles.length, from: candles.length ? new Date(candles[0].timeMs).toISOString() : new Date().toISOString(), to: candles.length ? new Date(candles[candles.length - 1].timeMs).toISOString() : new Date().toISOString(),
    pointSize, spreadPointsUsed: spreadPts, tradesCount: sim.trades.length, wins, losses: sim.trades.length - wins, winRatePct: sim.trades.length ? Number(((wins / sim.trades.length) * 100).toFixed(1)) : null, netPoints: Number(netPoints.toFixed(1)), estimatedNetCurrency: null, currency: null, commissionPerLot: params.commissionPerLot,
    trades: sim.trades.slice(-40).reverse().map((t) => ({ side: t.side, entryTime: new Date(t.entryTimeMs).toISOString(), exitTime: new Date(t.exitTimeMs).toISOString(), entryPrice: t.entryPrice, exitPrice: t.exitPrice, stopLoss: t.stopLoss, takeProfit: t.takeProfit, exitReason: t.exitReason, netPoints: Number(t.netPoints.toFixed(1)) })),
    disclaimer: "Historical simulation on broker M1 candles with placeholder EMA/ATR rules, spread and commission deductions. Not live results or a profit guarantee.",
  };
}
