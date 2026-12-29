import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getDb } from "../queries/connection";
import { bzcoynAccounts, bzcoynAiCalls, bzcoynAudit, bzcoynModels, bzcoynOrders, bzcoynRuntime, bzcoynSettings, bzcoynKv } from "@db/schema";
import type { SettingsDTO } from "../../contracts/bzcoyn";
import { DEFAULT_SETTINGS, SEED_MODELS } from "./config";

let initPromise: Promise<void> | null = null;
let dbDownUntil = 0;
let dbDownLoggedAt = 0;
const DB_RETRY_COOLDOWN_MS = 60_000;
const DB_OP_TIMEOUT_MS = 3_500;
const kvMemory = new Map<string, { value: unknown; at: number }>();
const kvWritesInFlight = new Map<string, Promise<void>>();
const auditMemory: { id: string; action: string; detail: string; createdAt: string }[] = [];

function withTimeout<T>(work: Promise<T>, ms = DB_OP_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("Database operation timed out")), ms)),
  ]);
}
function noteDbFailure(e: unknown) {
  dbDownUntil = Date.now() + DB_RETRY_COOLDOWN_MS;
  const now = Date.now();
  if (now - dbDownLoggedAt > 60_000) {
    dbDownLoggedAt = now;
    console.warn("[db] Temporarily using in-memory fallback:", e instanceof Error ? e.message.slice(0, 160) : "unavailable");
  }
}
export function isDbCircuitOpen(): boolean { return dbDownUntil > Date.now(); }
let settingsCache: { value: SettingsDTO; at: number } | null = null;
export let emergencyMemoryOverride = false;
export function setEmergencyMemoryOverride(on: boolean) { emergencyMemoryOverride = on; }

const DDL = [
  `CREATE TABLE IF NOT EXISTS bzcoyn_settings (
    id VARCHAR(16) PRIMARY KEY, lot_size VARCHAR(16) NOT NULL DEFAULT '0.01', max_lot_size VARCHAR(16) NOT NULL DEFAULT '0.01',
    max_positions INT NOT NULL DEFAULT 3, max_per_symbol INT NOT NULL DEFAULT 1, max_daily_trades INT NOT NULL DEFAULT 40,
    daily_loss_pct VARCHAR(16) NOT NULL DEFAULT '3', max_spread_points INT NOT NULL DEFAULT 35,
    sl_atr_mult VARCHAR(8) NOT NULL DEFAULT '1.5', tp_stop_mult VARCHAR(8) NOT NULL DEFAULT '1.5',
    time_exit_minutes INT NOT NULL DEFAULT 15, skip_wide_spread BOOLEAN NOT NULL DEFAULT TRUE,
    skip_news BOOLEAN NOT NULL DEFAULT TRUE, symbols TEXT NOT NULL, live_trading_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    emergency_stop BOOLEAN NOT NULL DEFAULT FALSE, daily_ai_cap_usd VARCHAR(16) NOT NULL DEFAULT '5',
    commission_per_lot VARCHAR(16) NOT NULL DEFAULT '0', updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE IF NOT EXISTS bzcoyn_models (
    id VARCHAR(36) PRIMARY KEY, provider VARCHAR(16) NOT NULL, model_id VARCHAR(128) NOT NULL,
    label VARCHAR(128) NOT NULL DEFAULT '', enabled BOOLEAN NOT NULL DEFAULT TRUE, is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    is_reviewer BOOLEAN NOT NULL DEFAULT FALSE, price_in VARCHAR(16) NOT NULL DEFAULT '0', price_out VARCHAR(16) NOT NULL DEFAULT '0',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE IF NOT EXISTS bzcoyn_accounts (
    id VARCHAR(36) PRIMARY KEY, session_id VARCHAR(80) NOT NULL, fx_account_id VARCHAR(64) NOT NULL,
    login VARCHAR(64) NOT NULL, server VARCHAR(128) NOT NULL, label VARCHAR(128) NOT NULL DEFAULT '', environment VARCHAR(16),
    broker_name VARCHAR(128), mode VARCHAR(32) NOT NULL DEFAULT 'warm_on_demand', disconnected_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE IF NOT EXISTS bzcoyn_runtime (
    fx_account_id VARCHAR(64) PRIMARY KEY, engine_running BOOLEAN NOT NULL DEFAULT FALSE, last_tick_at TIMESTAMP NULL,
    last_ai_at TIMESTAMP NULL, last_error TEXT, day_start_date VARCHAR(10), day_start_equity VARCHAR(32),
    daily_halted BOOLEAN NOT NULL DEFAULT FALSE, managed_position_ids TEXT NOT NULL, pause_reason TEXT,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE IF NOT EXISTS bzcoyn_orders (
    id VARCHAR(36) PRIMARY KEY, idempotency_key VARCHAR(80) NOT NULL, fx_account_id VARCHAR(64) NOT NULL,
    fx_order_id VARCHAR(64), symbol VARCHAR(32) NOT NULL, side VARCHAR(8) NOT NULL, volume VARCHAR(16) NOT NULL,
    stop_loss VARCHAR(32), take_profit VARCHAR(32), source VARCHAR(16) NOT NULL DEFAULT 'manual',
    state VARCHAR(32) NOT NULL DEFAULT 'accepted', error TEXT, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE IF NOT EXISTS bzcoyn_ai_calls (
    id VARCHAR(36) PRIMARY KEY, provider VARCHAR(16) NOT NULL, model_id VARCHAR(128) NOT NULL, role VARCHAR(16) NOT NULL,
    input_tokens INT NOT NULL DEFAULT 0, output_tokens INT NOT NULL DEFAULT 0, cost_usd VARCHAR(24) NOT NULL DEFAULT '0',
    ok BOOLEAN NOT NULL DEFAULT TRUE, latency_ms INT NOT NULL DEFAULT 0, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE IF NOT EXISTS bzcoyn_kv (k VARCHAR(140) PRIMARY KEY, v TEXT NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE IF NOT EXISTS bzcoyn_audit (
    id VARCHAR(36) PRIMARY KEY, actor VARCHAR(32) NOT NULL, action VARCHAR(64) NOT NULL, detail TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
];

export async function ensureDb(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    dbDownUntil = Date.now() + 60_000;
    throw new Error("DATABASE_URL not configured — using in-memory KV/settings.");
  }
  if (dbDownUntil > Date.now()) throw new Error("Database temporarily unavailable (circuit breaker open).");
  if (!initPromise) initPromise = withTimeout((async () => {
    const db = getDb(); for (const ddl of DDL) await db.execute(sql.raw(ddl));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS bzcoyn_accounts_session_idx ON bzcoyn_accounts (session_id)`)).catch(() => undefined);
    await seedDefaults();
  })(), 8_000).then(() => { dbDownUntil = 0; }).catch((e) => {
    initPromise = null;
    noteDbFailure(e);
    throw e;
  });
  return withTimeout(initPromise, 8_500);
}

async function seedDefaults() {
  const db = getDb();
  const rows = await db.select({ id: bzcoynSettings.id }).from(bzcoynSettings).where(eq(bzcoynSettings.id, "main")).limit(1);
  if (!rows.length) {
    const d = DEFAULT_SETTINGS;
    await db.insert(bzcoynSettings).values({
      id: "main", lotSize: d.lotSize, maxLotSize: d.maxLotSize, maxPositions: d.maxPositions, maxPerSymbol: d.maxPerSymbol,
      maxDailyTrades: d.maxDailyTrades, dailyLossPct: d.dailyLossPct, maxSpreadPoints: d.maxSpreadPoints,
      slAtrMult: d.slAtrMult, tpStopMult: d.tpStopMult, timeExitMinutes: d.timeExitMinutes,
      skipWideSpread: d.skipWideSpread, skipNews: d.skipNews, symbols: JSON.stringify(d.symbols),
      liveTradingEnabled: process.env.LIVE_TRADING_ENABLED === "true", emergencyStop: false,
      dailyAiCapUsd: d.dailyAiCapUsd, commissionPerLot: d.commissionPerLot,
    }).onDuplicateKeyUpdate({ set: { id: "main" } });
  }
  for (const m of SEED_MODELS) {
    const found = await db.select().from(bzcoynModels).where(and(eq(bzcoynModels.provider, m.provider), eq(bzcoynModels.modelId, m.modelId))).limit(1);
    if (!found.length) await db.insert(bzcoynModels).values({ id: crypto.randomUUID(), ...m }).onDuplicateKeyUpdate({ set: { modelId: m.modelId } });
  }
}

const EXTRA_SETTING_KEYS = ["dailyTarget", "targetCurrency", "dailyMaxLossAmount", "lockClosePositions", "pyramidEnabled", "pyramidMinProfitBuffer", "maxMarginUsagePct", "minFreeMarginPct", "maxBasketRiskPct", "aiEnabled", "aiIntervalHours", "monthlyAiBudgetUsd", "aiDailyRequestCap", "aiMaxOutputTokens", "strongModelsOnly"] as const;
function extraDefaults() {
  return {
    dailyTarget: DEFAULT_SETTINGS.dailyTarget, targetCurrency: DEFAULT_SETTINGS.targetCurrency, dailyMaxLossAmount: "", lockClosePositions: false,
    pyramidEnabled: false, pyramidMinProfitBuffer: DEFAULT_SETTINGS.pyramidMinProfitBuffer, maxMarginUsagePct: DEFAULT_SETTINGS.maxMarginUsagePct,
    minFreeMarginPct: DEFAULT_SETTINGS.minFreeMarginPct, maxBasketRiskPct: DEFAULT_SETTINGS.maxBasketRiskPct, aiEnabled: DEFAULT_SETTINGS.aiEnabled,
    aiIntervalHours: DEFAULT_SETTINGS.aiIntervalHours, monthlyAiBudgetUsd: DEFAULT_SETTINGS.monthlyAiBudgetUsd,
    aiDailyRequestCap: DEFAULT_SETTINGS.aiDailyRequestCap, aiMaxOutputTokens: DEFAULT_SETTINGS.aiMaxOutputTokens, strongModelsOnly: true,
  };
}
function rowToSettings(r: typeof bzcoynSettings.$inferSelect): SettingsDTO {
  let symbols = DEFAULT_SETTINGS.symbols;
  try { const p = JSON.parse(r.symbols); if (Array.isArray(p) && p.length) symbols = p.map(String); } catch { /* default */ }
  return { lotSize: r.lotSize, maxLotSize: r.maxLotSize, maxPositions: r.maxPositions, maxPerSymbol: r.maxPerSymbol, maxDailyTrades: r.maxDailyTrades, dailyLossPct: r.dailyLossPct, maxSpreadPoints: r.maxSpreadPoints, slAtrMult: r.slAtrMult, tpStopMult: r.tpStopMult, timeExitMinutes: r.timeExitMinutes, skipWideSpread: r.skipWideSpread, skipNews: r.skipNews, symbols, liveTradingEnabled: r.liveTradingEnabled, emergencyStop: r.emergencyStop || emergencyMemoryOverride, dailyAiCapUsd: r.dailyAiCapUsd, commissionPerLot: r.commissionPerLot, ...extraDefaults(), updatedAt: r.updatedAt.toISOString() };
}

export async function getKv<T>(key: string): Promise<T | null> {
  const mem = kvMemory.get(key);
  if (isDbCircuitOpen()) return mem ? (mem.value as T) : null;
  try {
    await ensureDb();
    const rows = await withTimeout(getDb().select().from(bzcoynKv).where(eq(bzcoynKv.k, key)).limit(1), 2_500);
    if (!rows.length) return mem ? (mem.value as T) : null;
    const parsed = JSON.parse(rows[0].v) as T;
    // Never overwrite a newer in-memory write with an older DB read.
    if (!mem || Date.parse(rows[0].updatedAt?.toISOString?.() || "") >= mem.at - 1000) {
      kvMemory.set(key, { value: parsed, at: Date.now() });
      return parsed;
    }
    return mem.value as T;
  } catch (e) {
    noteDbFailure(e);
    return mem ? (mem.value as T) : null;
  }
}
/** Memory-first KV: resolves immediately from memory, mirrors to MySQL in background when reachable. */
export async function setKv(key: string, value: unknown): Promise<void> {
  const now = Date.now();
  kvMemory.set(key, { value, at: now });
  if (isDbCircuitOpen()) return;
  if (!kvWritesInFlight.has(key)) {
    const job = (async () => {
      try {
        await ensureDb();
        const v = JSON.stringify(value);
        await withTimeout(getDb().insert(bzcoynKv).values({ k: key, v, updatedAt: new Date() }).onDuplicateKeyUpdate({ set: { v, updatedAt: new Date() } }), 3_500);
      } catch (e) {
        noteDbFailure(e);
      } finally {
        kvWritesInFlight.delete(key);
      }
    })();
    kvWritesInFlight.set(key, job);
  }
}
function secretCipher() {
  if (!process.env.SESSION_SECRET) throw new Error("SESSION_SECRET must be set in server secrets before saving an API key in the database.");
  return createHash("sha256").update(process.env.SESSION_SECRET).digest();
}
export async function saveServerSecret(name: string, plain: string): Promise<void> {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", secretCipher(), iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  await setKv(`secret:${name}`, { iv: iv.toString("hex"), tag: c.getAuthTag().toString("hex"), data: data.toString("hex") });
}
export async function getServerSecret(name: string): Promise<string | null> {
  const raw = await getKv<{ iv: string; tag: string; data: string }>(`secret:${name}`).catch(() => null); if (!raw) return null;
  try { const d = createDecipheriv("aes-256-gcm", secretCipher(), Buffer.from(raw.iv, "hex")); d.setAuthTag(Buffer.from(raw.tag, "hex")); return Buffer.concat([d.update(Buffer.from(raw.data, "hex")), d.final()]).toString("utf8"); } catch { return null; }
}
export async function deleteServerSecret(name: string): Promise<void> {
  await ensureDb(); await getDb().delete(bzcoynKv).where(eq(bzcoynKv.k, `secret:${name}`));
}

export async function getSettings(force = false): Promise<SettingsDTO> {
  if (!force && settingsCache && Date.now() - settingsCache.at < 10_000) return settingsCache.value;
  if (isDbCircuitOpen()) {
    if (settingsCache) return settingsCache.value;
    return { ...DEFAULT_SETTINGS, symbols: [...DEFAULT_SETTINGS.symbols], liveTradingEnabled: false, emergencyStop: emergencyMemoryOverride, updatedAt: new Date().toISOString() } as unknown as SettingsDTO;
  }
  await ensureDb();
  const rows = await getDb().select().from(bzcoynSettings).where(eq(bzcoynSettings.id, "main")).limit(1);
  const extra = await getKv<Record<string, unknown>>("settings_extra");
  const dto = { ...rowToSettings(rows[0]), ...(extra || {}) } as SettingsDTO;
  settingsCache = { value: dto, at: Date.now() }; return dto;
}
export type SettingsPatch = Partial<Omit<SettingsDTO, "updatedAt" | "symbols">> & { symbols?: string[] };
export async function updateSettings(patch: SettingsPatch): Promise<SettingsDTO> {
  await ensureDb(); const values: Record<string, unknown> = { updatedAt: new Date() }, extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if ((EXTRA_SETTING_KEYS as readonly string[]).includes(k)) extra[k] = v;
    else values[k] = k === "symbols" ? JSON.stringify(v) : v;
  }
  if (Object.keys(extra).length) await setKv("settings_extra", { ...((await getKv<Record<string, unknown>>("settings_extra")) || {}), ...extra });
  await getDb().update(bzcoynSettings).set(values).where(eq(bzcoynSettings.id, "main")); settingsCache = null; return getSettings(true);
}

export type ModelRow = typeof bzcoynModels.$inferSelect;
export async function listModels(): Promise<ModelRow[]> { await ensureDb(); return getDb().select().from(bzcoynModels).orderBy(bzcoynModels.provider, bzcoynModels.modelId); }
export async function getModelRoles() { const all = await listModels(); return { primary: all.find((m) => m.isPrimary && m.enabled) || null, reviewer: all.find((m) => m.isReviewer && m.enabled) || null, all }; }
/**
 * Model roles that still work when the database is unreachable: DB choice first,
 * otherwise AI_PRIMARY_MODEL / AI_REVIEWER_MODEL (OpenRouter ids), otherwise the
 * free seed defaults (GLM 5.3 free primary, Nemotron 3 Ultra free reviewer).
 */
export async function getModelRolesSafe(): Promise<{ primary: ModelRow | null; reviewer: ModelRow | null; source: "database" | "env" | "defaults" }> {
  try { const r = await getModelRoles(); if (r.primary || r.reviewer) return { primary: r.primary, reviewer: r.reviewer, source: "database" }; } catch { /* DB down */ }
  const now = new Date();
  const mk = (modelId: string, role: "p" | "r"): ModelRow => { const seed = SEED_MODELS.find((m) => m.modelId === modelId); const free = modelId.endsWith(":free"); return { id: `fallback-${role}`, provider: (seed?.provider || "openrouter") as string, modelId, label: seed?.label || modelId, enabled: true, isPrimary: role === "p", isReviewer: role === "r", priceIn: seed?.priceIn || (free ? "0" : "0"), priceOut: seed?.priceOut || (free ? "0" : "0"), createdAt: now, updatedAt: now } as unknown as ModelRow; };
  const envP = (process.env.AI_PRIMARY_MODEL || "").trim(), envR = (process.env.AI_REVIEWER_MODEL || "").trim();
  const dP = SEED_MODELS.find((m) => m.isPrimary && m.enabled)?.modelId || null, dR = SEED_MODELS.find((m) => m.isReviewer && m.enabled)?.modelId || null;
  const p = envP || dP, r = envR || dR;
  return { primary: p ? mk(p, "p") : null, reviewer: r ? mk(r, "r") : null, source: envP || envR ? "env" : "defaults" };
}
export async function createModel(data: { provider: "openai" | "gemini" | "openrouter"; modelId: string; label?: string; enabled?: boolean; priceIn?: string; priceOut?: string }) {
  await ensureDb(); const id = crypto.randomUUID();
  await getDb().insert(bzcoynModels).values({ id, provider: data.provider, modelId: data.modelId, label: data.label || data.modelId, enabled: data.enabled ?? true, isPrimary: false, isReviewer: false, priceIn: data.priceIn || "0", priceOut: data.priceOut || "0" }).onDuplicateKeyUpdate({ set: { enabled: data.enabled ?? true, updatedAt: new Date() } });
  return (await getDb().select().from(bzcoynModels).where(eq(bzcoynModels.id, id)).limit(1))[0];
}
export async function updateModel(id: string, patch: Partial<{ enabled: boolean; isPrimary: boolean; isReviewer: boolean; label: string; priceIn: string; priceOut: string }>) {
  await ensureDb(); const db = getDb();
  if (patch.isPrimary) await db.update(bzcoynModels).set({ isPrimary: false, updatedAt: new Date() }).where(eq(bzcoynModels.isPrimary, true));
  if (patch.isReviewer) await db.update(bzcoynModels).set({ isReviewer: false, updatedAt: new Date() }).where(eq(bzcoynModels.isReviewer, true));
  if (patch.enabled === false) { const cur = (await db.select().from(bzcoynModels).where(eq(bzcoynModels.id, id)).limit(1))[0]; if (cur?.isPrimary) await db.update(bzcoynModels).set({ isPrimary: false }).where(eq(bzcoynModels.id, id)); if (cur?.isReviewer) await db.update(bzcoynModels).set({ isReviewer: false }).where(eq(bzcoynModels.id, id)); }
  const clean = Object.fromEntries(Object.entries({ ...patch, updatedAt: new Date() }).filter(([, v]) => v !== undefined));
  await db.update(bzcoynModels).set(clean).where(eq(bzcoynModels.id, id));
  return (await db.select().from(bzcoynModels).where(eq(bzcoynModels.id, id)).limit(1))[0];
}
export async function deleteModel(id: string) { await ensureDb(); await getDb().delete(bzcoynModels).where(eq(bzcoynModels.id, id)); }

export async function recordAiCall(row: { provider: string; modelId: string; role: string; inputTokens: number; outputTokens: number; costUsd: number; ok: boolean; latencyMs: number }) {
  try { await ensureDb(); await getDb().insert(bzcoynAiCalls).values({ id: crypto.randomUUID(), provider: row.provider, modelId: row.modelId, role: row.role, inputTokens: Math.round(row.inputTokens), outputTokens: Math.round(row.outputTokens), costUsd: row.costUsd.toFixed(6), ok: row.ok, latencyMs: Math.round(row.latencyMs) }); } catch { /* non-fatal */ }
}
export async function getAiCostToday(): Promise<string> {
  try { await ensureDb(); const start = new Date(); start.setUTCHours(0, 0, 0, 0); const rows = await getDb().select({ costUsd: bzcoynAiCalls.costUsd }).from(bzcoynAiCalls).where(gte(bzcoynAiCalls.createdAt, start)); return rows.reduce((a, r) => a + Number(r.costUsd || 0), 0).toFixed(4); } catch { return "0"; }
}
export async function getAiCostMonth(): Promise<{ costUsd: string; requests: number }> {
  try { await ensureDb(); const n = new Date(), start = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1)); const rows = await getDb().select({ costUsd: bzcoynAiCalls.costUsd }).from(bzcoynAiCalls).where(gte(bzcoynAiCalls.createdAt, start)); return { costUsd: rows.reduce((a, r) => a + Number(r.costUsd || 0), 0).toFixed(4), requests: rows.length }; } catch { return { costUsd: "0", requests: 0 }; }
}
export async function getAiRequestsToday(): Promise<number> {
  try { await ensureDb(); const start = new Date(); start.setUTCHours(0, 0, 0, 0); const rows = await getDb().select({ id: bzcoynAiCalls.id }).from(bzcoynAiCalls).where(gte(bzcoynAiCalls.createdAt, start)); return rows.length; } catch { return 0; }
}

export async function linkSessionAccount(sessionId: string, fx: { id: string; login: string; server: string; label?: string | null; environment?: string | null; brokerName?: string | null; mode?: string }) {
  await ensureDb(); const db = getDb();
  const found = await db.select().from(bzcoynAccounts).where(and(eq(bzcoynAccounts.sessionId, sessionId), eq(bzcoynAccounts.fxAccountId, fx.id))).limit(1);
  if (found.length) await db.update(bzcoynAccounts).set({ environment: fx.environment ?? found[0].environment, brokerName: fx.brokerName ?? found[0].brokerName, disconnectedAt: null, updatedAt: new Date() }).where(eq(bzcoynAccounts.id, found[0].id));
  else await db.insert(bzcoynAccounts).values({ id: crypto.randomUUID(), sessionId, fxAccountId: fx.id, login: fx.login, server: fx.server, label: fx.label || "", environment: fx.environment ?? null, brokerName: fx.brokerName ?? null, mode: fx.mode || "warm_on_demand" });
  await ensureRuntime(fx.id);
}
export async function getSessionAccountRows(sessionId: string, includeDisconnected = false) {
  await ensureDb(); const base = eq(bzcoynAccounts.sessionId, sessionId);
  return getDb().select().from(bzcoynAccounts).where(includeDisconnected ? base : and(base, isNull(bzcoynAccounts.disconnectedAt))).orderBy(desc(bzcoynAccounts.createdAt));
}
export async function getAccountOwnership(fxAccountId: string) { await ensureDb(); return getDb().select().from(bzcoynAccounts).where(eq(bzcoynAccounts.fxAccountId, fxAccountId)); }
export async function assertOwnsAccount(sessionId: string, fxAccountId: string): Promise<boolean> { await ensureDb(); return (await getDb().select().from(bzcoynAccounts).where(and(eq(bzcoynAccounts.sessionId, sessionId), eq(bzcoynAccounts.fxAccountId, fxAccountId))).limit(1)).length > 0; }
export async function markAccountDisconnected(sessionId: string, fxAccountId: string) {
  await ensureDb(); await getDb().update(bzcoynAccounts).set({ disconnectedAt: new Date(), updatedAt: new Date() }).where(and(eq(bzcoynAccounts.sessionId, sessionId), eq(bzcoynAccounts.fxAccountId, fxAccountId))); await setRuntime(fxAccountId, { engineRunning: false });
}
export async function ensureRuntime(fxAccountId: string) {
  await ensureDb(); const db = getDb(), found = await db.select().from(bzcoynRuntime).where(eq(bzcoynRuntime.fxAccountId, fxAccountId)).limit(1);
  if (!found.length) { await db.insert(bzcoynRuntime).values({ fxAccountId, managedPositionIds: "[]" }).onDuplicateKeyUpdate({ set: { fxAccountId } }); return (await db.select().from(bzcoynRuntime).where(eq(bzcoynRuntime.fxAccountId, fxAccountId)).limit(1))[0]; }
  return found[0];
}
export async function setRuntime(fxAccountId: string, patch: Partial<typeof bzcoynRuntime.$inferInsert>) {
  await ensureRuntime(fxAccountId); const clean = Object.fromEntries(Object.entries({ ...patch, updatedAt: new Date() }).filter(([, v]) => v !== undefined));
  await getDb().update(bzcoynRuntime).set(clean).where(eq(bzcoynRuntime.fxAccountId, fxAccountId));
  return (await getDb().select().from(bzcoynRuntime).where(eq(bzcoynRuntime.fxAccountId, fxAccountId)).limit(1))[0];
}
export async function listAllRuntimes() { await ensureDb(); return getDb().select().from(bzcoynRuntime).where(eq(bzcoynRuntime.engineRunning, true)); }
export async function recordOrder(row: { idempotencyKey: string; fxAccountId: string; fxOrderId?: string | null; symbol: string; side: string; volume: string; stopLoss?: string | null; takeProfit?: string | null; source: string; state: string; error?: string | null }) {
  await ensureDb(); await getDb().insert(bzcoynOrders).values({ id: crypto.randomUUID(), ...row, stopLoss: row.stopLoss ?? null, takeProfit: row.takeProfit ?? null, error: row.error ?? null }).onDuplicateKeyUpdate({ set: { fxOrderId: row.fxOrderId ?? null, state: row.state, error: row.error ?? null, updatedAt: new Date() } });
}
export async function getOrderByKey(key: string) { await ensureDb(); return (await getDb().select().from(bzcoynOrders).where(eq(bzcoynOrders.idempotencyKey, key)).limit(1))[0] || null; }
export async function logAudit(actor: string, action: string, detail: string) {
  const row = { id: crypto.randomUUID(), action, detail: detail.slice(0, 1000), createdAt: new Date().toISOString() };
  auditMemory.unshift(row);
  if (auditMemory.length > 80) auditMemory.length = 80;
  if (isDbCircuitOpen()) return;
  try {
    await ensureDb();
    await withTimeout(getDb().insert(bzcoynAudit).values({ id: row.id, actor, action, detail: row.detail }), 3_000);
  } catch (e) { noteDbFailure(e); }
}
export async function listAudit(limit = 30) { await ensureDb(); return (await getDb().select().from(bzcoynAudit).orderBy(desc(bzcoynAudit.createdAt)).limit(limit)).map((r) => ({ id: r.id, action: r.action, detail: r.detail, createdAt: r.createdAt.toISOString() })); }
export async function testDbConnection(): Promise<number> { await ensureDb(); const t = Date.now(); await getDb().select().from(bzcoynSettings).where(eq(bzcoynSettings.id, "main")).limit(1); return Date.now() - t; }
export async function listActiveLinkedAccounts() { await ensureDb(); return getDb().select().from(bzcoynAccounts).where(isNull(bzcoynAccounts.disconnectedAt)); }
export async function listAllAccountLinks() { await ensureDb(); return getDb().select().from(bzcoynAccounts); }
