import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { clientIp, verifyAccessCode, issueAdminSession, clearAdminSession, isAdmin } from "../bzcoyn/auth";
import { fx, fxapisConfigured } from "../bzcoyn/fxapis";
import { listModels, createModel, updateModel, deleteModel, getSettings, updateSettings, getAiCostToday, getAiCostMonth, testDbConnection, logAudit, listAudit, listAllAccountLinks, saveServerSecret, deleteServerSecret, getKv, setKv } from "../bzcoyn/store";
import { listLiveModels, listOpenRouterCatalog, callModel, invalidateLiveModelCache, invalidateOpenRouterCatalog, providerKeyConfigured, getOpenRouterKey, getOpenRouterKeySource, setRuntimeOpenRouterKey, ensureAiBudget, parseJsonFromText } from "../bzcoyn/ai";
import { RegimeSchema, percentile } from "../bzcoyn/policy";
import { getLoopInfo, engageEmergencyStop, releaseEmergencyStop, manualUnlockDailyLock } from "../bzcoyn/engine";
import type { BenchmarkSummary, AdminOverviewDTO, ConnectionTestResult, MemberDTO, ModelAdminDTO, Provider } from "../../contracts/bzcoyn";

const route = new Hono(), failCounts = new Map<string, { n: number; first: number }>();
route.get("/session", (c) => c.json({ authenticated: isAdmin(c), accessCodeConfigured: Boolean(process.env.ADMIN_ACCESS_CODE) }));
route.post("/unlock", async (c) => {
  const key = `admin-login:${clientIp(c)}`, nowMs = Date.now(), rec = failCounts.get(key);
  const active = rec && nowMs - rec.first < 15 * 60_000 ? rec : null;
  if (active && active.n >= 5) { const retryAfterSec = Math.max(1, Math.ceil((15 * 60_000 - (nowMs - active.first)) / 1000)); return c.json({ error: `Too many wrong attempts. Try again in ${retryAfterSec}s.`, retryAfterSec, locked: true }, 429); }
  const b = await c.req.json().catch(() => ({})) as { code?: string };
  if (!process.env.ADMIN_ACCESS_CODE) return c.json({ error: "ADMIN_ACCESS_CODE is not configured in server secrets yet.", code: "ADMIN_CODE_UNSET" }, 503);
  if (!b.code || !verifyAccessCode(b.code)) { const r = failCounts.get(key); if (r && nowMs - r.first < 15 * 60_000) r.n += 1; else failCounts.set(key, { n: 1, first: nowMs }); return c.json({ error: "Incorrect access code. Attempts are limited to protect the account.", locked: false }, 401); }
  failCounts.delete(key); issueAdminSession(c); await logAudit("admin", "unlock", "Owner admin session opened"); return c.json({ authenticated: true });
});
const guard: MiddlewareHandler = async (c, next) => !isAdmin(c) ? c.json({ error: "Owner authentication required.", code: "UNAUTHORIZED" }, 401) : next();
route.post("/logout", (c) => { clearAdminSession(c); return c.json({ authenticated: false }); });
route.use("/*", guard);

route.get("/overview", async (c) => {
  await getOpenRouterKey(); const settings = await getSettings(), all = await listModels();
  const availMap = new Map<Provider, Set<string> | null>();
  for (const p of ["openai", "gemini", "openrouter"] as Provider[]) { try { availMap.set(p, new Set(await listLiveModels(p))); } catch { availMap.set(p, null); } }
  const orCatalog = await listOpenRouterCatalog().catch(() => []), orAdded = new Set(all.filter((m) => m.provider === "openrouter").map((m) => m.modelId));
  const candidateIds = ["x-ai/grok-4.7", "x-ai/grok-4.3", "deepseek/deepseek-v4-pro", "deepseek/deepseek-r1-0528", "nvidia/nemotron-3-ultra-550b-a55b:free", "nvidia/nemotron-3.5-super-vl:free", "nvidia/nemotron-3.5-lightning:free", "z-ai/glm-5.3:free", "qwen/qwen3.8-27b", "google/gemini-3.8-flash", "openrouter/free"];
  const openRouterCandidates = candidateIds.map((id) => orCatalog.find((x) => x.id === id)).filter(Boolean).map((x) => ({ id: x!.id, name: x!.name, priceIn: x!.priceIn, priceOut: x!.priceOut, contextLength: x!.contextLength, isFree: x!.isFree, added: orAdded.has(x!.id) }));
  const orMap = new Map(orCatalog.map((x) => [x.id, x])), models: ModelAdminDTO[] = [], unavailableConfigured: AdminOverviewDTO["unavailableConfigured"] = [];
  for (const m of all) {
    const set = availMap.get(m.provider as Provider), provider: Provider = m.provider === "gemini" ? "gemini" : m.provider === "openrouter" ? "openrouter" : "openai", cat = provider === "openrouter" ? orMap.get(m.modelId) : undefined;
    const dto: ModelAdminDTO = { id: m.id, provider, modelId: m.modelId, label: m.label || m.modelId, enabled: m.enabled, isPrimary: m.isPrimary, isReviewer: m.isReviewer, priceIn: cat?.priceIn || m.priceIn, priceOut: cat?.priceOut || m.priceOut, available: set ? set.has(m.modelId) : null, ...(cat ? { contextLength: cat.contextLength, isFree: cat.isFree } : {}) };
    if (set && set.has(m.modelId)) models.push(dto);
    else unavailableConfigured.push({ modelId: m.modelId, provider, reason: !providerKeyConfigured(provider) ? `API key for ${provider} is not set on the server.` : set ? `Not in the ${provider} live model list.` : `Could not verify against ${provider} right now.` });
  }
  const links = await listAllAccountLinks(), sessionCounts = new Map<string, number>();
  for (const l of links) if (!l.disconnectedAt) sessionCounts.set(l.fxAccountId, (sessionCounts.get(l.fxAccountId) || 0) + 1);
  const members: MemberDTO[] = [];
  if (fxapisConfigured()) { try { for (const a of (await fx.listAccounts()).data || []) members.push({ fxAccountId: a.id, login: a.login, server: a.server, brokerName: a.brokerName, environment: a.environment, state: a.state, mode: a.mode, currency: a.currency, balance: a.balance, equity: a.equity, profit: a.profit, sessionCount: sessionCounts.get(a.id) || 0, createdAt: new Date().toISOString() }); } catch { /* fallback */ } }
  if (!members.length) { const seen = new Set<string>(); for (const l of links) { if (seen.has(l.fxAccountId)) continue; seen.add(l.fxAccountId); members.push({ fxAccountId: l.fxAccountId, login: l.login, server: l.server, brokerName: l.brokerName, environment: l.environment, state: l.disconnectedAt ? "offline (disconnected)" : "unknown", mode: l.mode, currency: null, balance: null, equity: null, profit: null, sessionCount: sessionCounts.get(l.fxAccountId) || 0, createdAt: l.createdAt.toISOString() }); } }
  const month = await getAiCostMonth();
  const overview: AdminOverviewDTO = { settings, models, unavailableConfigured, liveTradingMasterEnv: process.env.LIVE_TRADING_ENABLED === "true", aiCostTodayUsd: await getAiCostToday(), aiMonthlyCostUsd: month.costUsd, aiMonthlyRequests: month.requests, openRouterKeyConfigured: Boolean(await getOpenRouterKey()), openRouterKeySource: await getOpenRouterKeySource(), benchmark: await getKv<BenchmarkSummary>("last_benchmark").catch(() => null), openRouterCandidates, engineHeartbeat: getLoopInfo(), members, audit: await listAudit(25) };
  return c.json(overview);
});

route.get("/live-models", async (c) => {
  const q = c.req.query("provider"), provider: Provider = q === "gemini" ? "gemini" : q === "openrouter" ? "openrouter" : "openai";
  try { return c.json({ ok: true, provider, models: await listLiveModels(provider, c.req.query("refresh") === "1") }); }
  catch (e) { return c.json({ ok: false, provider, models: [], error: e instanceof Error ? e.message : "Could not list live models" }); }
});
route.post("/models", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { provider?: string; modelId?: string; label?: string; priceIn?: string; priceOut?: string };
  const provider: Provider = b.provider === "gemini" ? "gemini" : b.provider === "openrouter" ? "openrouter" : "openai", modelId = (b.modelId || "").trim();
  if (!modelId || modelId.length > 128) return c.json({ error: "Model ID is required." }, 400);
  try {
    if (!(await listLiveModels(provider, true)).includes(modelId)) return c.json({ error: `Model "${modelId}" is not in the live model list.` }, 400);
    const cat = provider === "openrouter" ? (await listOpenRouterCatalog()).find((x) => x.id === modelId) : null;
    await createModel({ provider, modelId, label: (b.label || cat?.name || modelId).slice(0, 120), priceIn: cat?.priceIn || b.priceIn || "0", priceOut: cat?.priceOut || b.priceOut || "0" });
    invalidateLiveModelCache(); await logAudit("admin", "model_added", `${provider}:${modelId} added`); return c.json({ ok: true });
  } catch (e) { return c.json({ error: e instanceof Error ? e.message : "Could not add model." }, 502); }
});
route.patch("/models/:id", async (c) => {
  const id = c.req.param("id"), cur = (await listModels()).find((m) => m.id === id);
  if (!cur) return c.json({ error: "Model not found." }, 404);
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>, provider: Provider = cur.provider === "gemini" ? "gemini" : cur.provider === "openrouter" ? "openrouter" : "openai";
  if (b.isPrimary === true || b.isReviewer === true || (b.enabled === true && !cur.enabled)) {
    try { if (!(await listLiveModels(provider, true)).includes(cur.modelId)) return c.json({ error: `${cur.modelId} is not currently available.` }, 400); }
    catch (e) { return c.json({ error: e instanceof Error ? e.message : "Could not verify model." }, 400); }
  }
  const patch: Parameters<typeof updateModel>[1] = {};
  for (const k of ["enabled", "isPrimary", "isReviewer"] as const) if (typeof b[k] === "boolean") patch[k] = b[k] as boolean;
  for (const k of ["label", "priceIn", "priceOut"] as const) if (typeof b[k] === "string") patch[k] = b[k] as string;
  if ((await getSettings()).strongModelsOnly && patch.isPrimary) { const low = cur.modelId.toLowerCase(); if (/(nano|mini|lite|:8b|-8b|:9b|-9b)/.test(low) || cur.modelId === "openrouter/free") return c.json({ error: "Strong-models-only preference blocks a lightweight/router model as Primary." }, 400); }
  const next = await updateModel(id, patch); await logAudit("admin", "model_updated", `${cur.modelId} updated`); return c.json({ ok: true, model: next });
});
route.delete("/models/:id", async (c) => { const cur = (await listModels()).find((m) => m.id === c.req.param("id")); if (cur) { await deleteModel(cur.id); await logAudit("admin", "model_deleted", cur.modelId); } return c.json({ ok: true }); });
route.post("/models/test", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { id?: string }, cur = (await listModels()).find((m) => m.id === b.id);
  if (!cur) return c.json({ error: "Model not found." }, 404);
  try { const r = await callModel({ provider: cur.provider as Provider, modelId: cur.modelId, role: "test", prompt: 'Reply with JSON only: {"status":"ok","message":"ready"}', priceIn: cur.priceIn, priceOut: cur.priceOut, jsonMode: true, maxOutputTokens: 350, timeoutMs: 40_000 }); return c.json({ ok: true, latencyMs: r.latencyMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd.toFixed(5), message: `${cur.modelId} responded in ${r.latencyMs}ms` }); }
  catch (e) { return c.json({ ok: false, message: e instanceof Error ? e.message : "Model test failed" }); }
});

const dec = (max = 30) => z.string().regex(/^\d+(\.\d{1,2})?$/).max(max);
const settingsSchema = z.object({
  lotSize: z.string().regex(/^\d+(\.\d{1,4})?$/).optional(), maxLotSize: z.string().regex(/^\d+(\.\d{1,4})?$/).optional(),
  maxPositions: z.number().int().min(1).max(50).optional(), maxPerSymbol: z.number().int().min(1).max(10).optional(), maxDailyTrades: z.number().int().min(1).max(500).optional(),
  dailyLossPct: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(), maxSpreadPoints: z.number().int().min(1).max(100000).optional(),
  slAtrMult: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(), tpStopMult: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(), timeExitMinutes: z.number().int().min(1).max(1440).optional(),
  skipWideSpread: z.boolean().optional(), skipNews: z.boolean().optional(), symbols: z.array(z.string().trim().regex(/^[A-Za-z0-9._-]{1,32}$/)).min(1).max(12).optional(),
  liveTradingEnabled: z.boolean().optional(), dailyAiCapUsd: dec(16).optional(), commissionPerLot: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  dailyTarget: dec().refine((v) => Number(v) > 0).optional(), targetCurrency: z.string().regex(/^[A-Za-z]{0,3}$/).optional(), dailyMaxLossAmount: z.string().regex(/^\d*(\.\d{1,2})?$/).max(30).optional(),
  lockClosePositions: z.boolean().optional(), pyramidEnabled: z.boolean().optional(), pyramidMinProfitBuffer: dec(20).optional(),
  maxMarginUsagePct: dec(10).refine((v) => Number(v) > 0 && Number(v) < 95).optional(), minFreeMarginPct: dec(10).refine((v) => Number(v) >= 5 && Number(v) < 95).optional(), maxBasketRiskPct: dec(10).refine((v) => Number(v) > 0 && Number(v) <= 20).optional(),
  aiEnabled: z.boolean().optional(), aiIntervalHours: z.number().min(0.5).max(24).optional(), monthlyAiBudgetUsd: dec(10).refine((v) => Number(v) > 0 && Number(v) <= 10).optional(),
  aiDailyRequestCap: z.number().int().min(1).max(500).optional(), aiMaxOutputTokens: z.number().int().min(64).max(400).optional(), strongModelsOnly: z.boolean().optional(), confirmText: z.string().optional(),
});
route.post("/settings", async (c) => {
  const parsed = settingsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || "Invalid trading settings." }, 400);
  const cur = await getSettings(true), patch = { ...parsed.data } as Record<string, unknown>;
  if (patch.liveTradingEnabled === true && !cur.liveTradingEnabled && parsed.data.confirmText !== "ENABLE LIVE TRADING") return c.json({ error: "Turning on live trading requires typing ENABLE LIVE TRADING." }, 400);
  if (patch.lotSize && patch.maxLotSize && Number(patch.lotSize) > Number(patch.maxLotSize)) return c.json({ error: "Default lot cannot exceed max lot." }, 400);
  delete patch.confirmText; const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  if (clean.symbols) clean.symbols = (clean.symbols as string[]).map((s) => s.toUpperCase());
  const next = await updateSettings(clean); await logAudit("admin", "settings_updated", JSON.stringify(clean)); return c.json({ settings: next });
});

route.post("/connections/test", async (c) => {
  const { target } = await c.req.json().catch(() => ({})) as { target?: ConnectionTestResult["target"] }, t = Date.now();
  try {
    if (target === "fxapis") { if (!fxapisConfigured()) throw new Error("FXAPIS_API_KEY is not set on the server."); const r = await fx.listAccounts(); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: `fxapis reachable — ${(r.data || []).length} account(s).` } satisfies ConnectionTestResult); }
    if (target === "database") { await testDbConnection(); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: "Primary database (MySQL) reachable." } satisfies ConnectionTestResult); }
    if (target === "openrouter") { const catalog = await listOpenRouterCatalog(true), key = await getOpenRouterKey(); if (!key) throw new Error("OPENROUTER_API_KEY is not configured."); const kr = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) }); if (!kr.ok) throw new Error(`OpenRouter key check failed (HTTP ${kr.status}).`); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: `OpenRouter key verified — ${catalog.length} live models.` } satisfies ConnectionTestResult); }
    if (target === "openai" || target === "gemini") { const ids = await listLiveModels(target, true); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: `${target} API key works — ${ids.length} live models.` } satisfies ConnectionTestResult); }
    if (target === "supabase") { const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY; if (!url || !key) throw new Error("Supabase keys not set; Supabase not modified."); const r = await fetch(`${url.replace(/\/$/, "")}/rest/v1/`, { headers: { apikey: key, Authorization: `Bearer ${key}` } }); if (!r.ok) throw new Error(`Supabase HTTP ${r.status}`); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: "Supabase reachable; no tables changed." } satisfies ConnectionTestResult); }
    return c.json({ error: "Unknown connection target." }, 400);
  } catch (e) { return c.json({ target, ok: false, latencyMs: Date.now() - t, message: e instanceof Error ? e.message : "Connection test failed" } satisfies ConnectionTestResult); }
});
route.post("/emergency-stop", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { action?: string; closePositions?: boolean };
  if (b.action === "engage") { const outcomes = await engageEmergencyStop(b.closePositions !== false); return c.json({ ok: true, emergencyStop: true, message: "Emergency stop is ON. New trades are blocked.", outcomes }); }
  if (b.action === "release") { await releaseEmergencyStop(); return c.json({ ok: true, emergencyStop: false, message: "Emergency stop released. Robot engines remain stopped until Start is pressed." }); }
  return c.json({ error: "Action must be engage or release." }, 400);
});

route.post("/openrouter/key", async (c) => {
  const { apiKey } = await c.req.json().catch(() => ({})) as { apiKey?: string }, key = (apiKey || "").trim();
  if (!key || key.length < 20 || !key.startsWith("sk-or-")) return c.json({ error: "Enter a valid OpenRouter API key (sk-or-…)." }, 400);
  if (process.env.OPENROUTER_API_KEY) return c.json({ error: "OPENROUTER_API_KEY is managed by server environment secrets." }, 409);
  const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!res?.ok) return c.json({ error: "OpenRouter rejected this API key or could not be reached." }, 401);
  await saveServerSecret("OPENROUTER_API_KEY", key); setRuntimeOpenRouterKey(key); invalidateOpenRouterCatalog();
  await logAudit("admin", "openrouter_key_saved", "OpenRouter API key verified and stored encrypted."); return c.json({ ok: true, source: "server_db" });
});
route.delete("/openrouter/key", async (c) => { if (process.env.OPENROUTER_API_KEY) return c.json({ error: "Remove OPENROUTER_API_KEY from environment." }, 409); await deleteServerSecret("OPENROUTER_API_KEY"); setRuntimeOpenRouterKey(null); invalidateOpenRouterCatalog(); return c.json({ ok: true }); });

route.post("/models/benchmark", async (c) => {
  const settings = await getSettings(), b = await c.req.json().catch(() => ({})) as { modelIds?: string[]; runs?: number }, runs = Math.min(3, Math.max(1, Number(b.runs || 2)));
  const catalog = await listOpenRouterCatalog(true), catMap = new Map(catalog.map((x) => [x.id, x]));
  const ids = (b.modelIds?.length ? b.modelIds : ["x-ai/grok-4.7", "deepseek/deepseek-v4-pro", "nvidia/nemotron-3-ultra-550b-a55b:free", "z-ai/glm-5.3:free"]).slice(0, 4);
  const prompt = `Benchmark task. Return JSON only: {"market_regime":"trend|range|high_volatility|uncertain","bias":"bullish|bearish|neutral","confidence":0.0,"reasons":["short reason"],"risks":["short risk"],"valid_until":"ISO timestamp 20 minutes from now"}. Current time: ${new Date().toISOString()}. Context: Gold M5 trend up, ATR elevated; BTCUSD ranging.`;
  const results: BenchmarkSummary["results"] = [];
  for (const modelId of ids) {
    const cat = catMap.get(modelId);
    if (!cat) { results.push({ modelId, label: modelId, isFree: false, priceIn: "0", priceOut: "0", runs, successes: 0, schemaValid: 0, rate429: 0, p50Ms: 0, p95Ms: 0, avgCostUsd: "0", underlyingModels: [], error: "Not in live catalogue" }); continue; }
    const lat: number[] = [], underlying = new Set<string>(); let ok = 0, valid = 0, rate429 = 0, cost = 0, lastSample: unknown, errMsg: string | undefined;
    for (let i = 0; i < runs; i++) {
      try { await ensureAiBudget(settings); const r = await callModel({ provider: "openrouter", modelId, role: "benchmark", prompt, priceIn: cat.priceIn, priceOut: cat.priceOut, maxOutputTokens: settings.aiMaxOutputTokens, timeoutMs: 45_000 }); ok++; lat.push(r.latencyMs); cost += r.costUsd; if (r.underlyingModel) underlying.add(r.underlyingModel); try { lastSample = parseJsonFromText(r.text, RegimeSchema); valid++; } catch { lastSample = { invalidJson: true }; } }
      catch (e) { const msg = e instanceof Error ? e.message : "Error"; errMsg = msg.slice(0, 160); if ((e as { status?: number })?.status === 429 || msg.includes("429")) rate429++; }
    }
    results.push({ modelId, label: cat.name, isFree: cat.isFree, priceIn: cat.priceIn, priceOut: cat.priceOut, runs, successes: ok, schemaValid: valid, rate429, p50Ms: percentile(lat, 50), p95Ms: percentile(lat, 95), avgCostUsd: (cost / Math.max(1, ok)).toFixed(5), underlyingModels: [...underlying], ...(lastSample ? { sample: lastSample } : {}), ...(errMsg ? { error: errMsg } : {}) });
  }
  const benchmark: BenchmarkSummary = { measuredAt: new Date().toISOString(), promptVersion: "regime-v1", runsPerModel: runs, results };
  await setKv("last_benchmark", benchmark); await logAudit("admin", "model_benchmark", `Benchmarked ${results.length} model(s).`); return c.json({ ok: true, benchmark });
});
route.post("/daily-lock/unlock", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { accountId?: string; confirmText?: string; currency?: string };
  if (!b.accountId || b.confirmText !== "UNLOCK TODAY") return c.json({ error: 'Requires accountId and confirmText "UNLOCK TODAY".' }, 400);
  return c.json({ ok: true, record: await manualUnlockDailyLock(b.accountId, b.currency) });
});
export const adminRoutes = route;
