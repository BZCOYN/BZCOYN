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
  try {
    const key = `admin-login:${clientIp(c)}`, now = Date.now(), rec = failCounts.get(key), active = rec && now - rec.first < 900_000 ? rec : null;
    if (active && active.n >= 5) { const retryAfterSec = Math.max(1, Math.ceil((900_000 - (now - active.first)) / 1000)); return c.json({ error: `Too many wrong attempts. Retry in ${retryAfterSec}s.`, retryAfterSec, locked: true }, 429); }
    const b = await c.req.json().catch(() => ({})) as { code?: string };
    if (!process.env.ADMIN_ACCESS_CODE) return c.json({ error: "ADMIN_ACCESS_CODE is not configured.", code: "ADMIN_CODE_UNSET" }, 503);
    if (!b.code || !verifyAccessCode(b.code)) { const r = failCounts.get(key); if (r && now - r.first < 900_000) r.n += 1; else failCounts.set(key, { n: 1, first: now }); return c.json({ error: "Incorrect access code.", locked: false }, 401); }
    failCounts.delete(key);
    issueAdminSession(c);
    try { await logAudit("admin", "unlock", "Admin session opened"); } catch { /* audit is optional */ }
    return c.json({ authenticated: true });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Admin unlock failed." }, 500);
  }
});
const guard: MiddlewareHandler = async (c, next) => !isAdmin(c) ? c.json({ error: "Owner authentication required.", code: "UNAUTHORIZED" }, 401) : next();
route.post("/logout", (c) => { clearAdminSession(c); return c.json({ authenticated: false }); }); route.use("/*", guard);
route.get("/overview", async (c) => {
  await getOpenRouterKey(); const settings = await getSettings(), all = await listModels(), avail = new Map<Provider, Set<string> | null>();
  for (const p of ["openai", "gemini", "openrouter"] as Provider[]) { try { avail.set(p, new Set(await listLiveModels(p))); } catch { avail.set(p, null); } }
  const catList = await listOpenRouterCatalog().catch(() => []), cmap = new Map(catList.map((x) => [x.id, x])), added = new Set(all.filter((m) => m.provider === "openrouter").map((m) => m.modelId));
  const ids = ["x-ai/grok-4.7", "x-ai/grok-4.3", "deepseek/deepseek-v4-pro", "deepseek/deepseek-r1-0528", "nvidia/nemotron-3-ultra-550b-a55b:free", "nvidia/nemotron-3.5-super-vl:free", "nvidia/nemotron-3.5-lightning:free", "z-ai/glm-5.3:free", "qwen/qwen3.8-27b", "google/gemini-3.8-flash", "openrouter/free"];
  const openRouterCandidates = ids.map((id) => cmap.get(id)).filter(Boolean).map((x) => ({ id: x!.id, name: x!.name, priceIn: x!.priceIn, priceOut: x!.priceOut, contextLength: x!.contextLength, isFree: x!.isFree, added: added.has(x!.id) }));
  const models: ModelAdminDTO[] = [], unavailableConfigured: AdminOverviewDTO["unavailableConfigured"] = [];
  for (const m of all) { const set = avail.get(m.provider as Provider), provider: Provider = m.provider === "gemini" ? "gemini" : m.provider === "openrouter" ? "openrouter" : "openai", cat = cmap.get(m.modelId), dto: ModelAdminDTO = { id: m.id, provider, modelId: m.modelId, label: m.label, enabled: m.enabled, isPrimary: m.isPrimary, isReviewer: m.isReviewer, priceIn: cat?.priceIn || m.priceIn, priceOut: cat?.priceOut || m.priceOut, available: set ? set.has(m.modelId) : null, ...(cat ? { contextLength: cat.contextLength, isFree: cat.isFree } : {}) }; if (set && set.has(m.modelId)) models.push(dto); else unavailableConfigured.push({ modelId: m.modelId, provider, reason: !providerKeyConfigured(provider) ? `API key for ${provider} not configured.` : "Not in live model list." }); }
  const links = await listAllAccountLinks(), counts = new Map<string, number>(), members: MemberDTO[] = []; for (const l of links) if (!l.disconnectedAt) counts.set(l.fxAccountId, (counts.get(l.fxAccountId) || 0) + 1);
  if (fxapisConfigured()) { try { for (const a of (await fx.listAccounts()).data || []) members.push({ fxAccountId: a.id, login: a.login, server: a.server, brokerName: a.brokerName, environment: a.environment, state: a.state, mode: a.mode, currency: a.currency, balance: a.balance, equity: a.equity, profit: a.profit, sessionCount: counts.get(a.id) || 0, createdAt: new Date().toISOString() }); } catch { /* fallback */ } }
  if (!members.length) for (const l of links) members.push({ fxAccountId: l.fxAccountId, login: l.login, server: l.server, brokerName: l.brokerName, environment: l.environment, state: l.disconnectedAt ? "disconnected" : "unknown", mode: l.mode, currency: null, balance: null, equity: null, profit: null, sessionCount: counts.get(l.fxAccountId) || 0, createdAt: l.createdAt.toISOString() });
  const mo = await getAiCostMonth(), ov: AdminOverviewDTO = { settings, models, unavailableConfigured, liveTradingMasterEnv: process.env.LIVE_TRADING_ENABLED === "true", aiCostTodayUsd: await getAiCostToday(), aiMonthlyCostUsd: mo.costUsd, aiMonthlyRequests: mo.requests, openRouterKeyConfigured: Boolean(await getOpenRouterKey()), openRouterKeySource: await getOpenRouterKeySource(), benchmark: await getKv<BenchmarkSummary>("last_benchmark").catch(() => null), openRouterCandidates, engineHeartbeat: getLoopInfo(), members: members.slice(0, 50), audit: await listAudit(25) }; return c.json(ov);
});
route.get("/live-models", async (c) => { const q = c.req.query("provider"), p: Provider = q === "gemini" ? "gemini" : q === "openrouter" ? "openrouter" : "openai"; try { return c.json({ ok: true, provider: p, models: await listLiveModels(p, c.req.query("refresh") === "1") }); } catch (e) { return c.json({ ok: false, provider: p, models: [], error: e instanceof Error ? e.message : "Failed" }); } });
route.post("/models", async (c) => { const b = await c.req.json().catch(() => ({})) as { provider?: string; modelId?: string; label?: string; priceIn?: string; priceOut?: string }, p: Provider = b.provider === "gemini" ? "gemini" : b.provider === "openrouter" ? "openrouter" : "openai", id = (b.modelId || "").trim(); if (!id || id.length > 128) return c.json({ error: "Model ID required." }, 400); try { if (!(await listLiveModels(p, true)).includes(id)) return c.json({ error: `${id} not in live model list.` }, 400); const cat = p === "openrouter" ? (await listOpenRouterCatalog()).find((x) => x.id === id) : null; await createModel({ provider: p, modelId: id, label: b.label || cat?.name || id, priceIn: cat?.priceIn || b.priceIn || "0", priceOut: cat?.priceOut || b.priceOut || "0" }); invalidateLiveModelCache(); return c.json({ ok: true }); } catch (e) { return c.json({ error: e instanceof Error ? e.message : "Add failed" }, 502); } });
route.patch("/models/:id", async (c) => { const cur = (await listModels()).find((m) => m.id === c.req.param("id")); if (!cur) return c.json({ error: "Not found" }, 404); const b = await c.req.json().catch(() => ({})) as Record<string, unknown>, p: Provider = cur.provider === "gemini" ? "gemini" : cur.provider === "openrouter" ? "openrouter" : "openai"; if (b.isPrimary || b.isReviewer || (b.enabled === true && !cur.enabled)) { try { if (!(await listLiveModels(p, true)).includes(cur.modelId)) return c.json({ error: "Model unavailable" }, 400); } catch (e) { return c.json({ error: e instanceof Error ? e.message : "Verify failed" }, 400); } } const patch: Parameters<typeof updateModel>[1] = {}; for (const k of ["enabled", "isPrimary", "isReviewer"] as const) if (typeof b[k] === "boolean") patch[k] = b[k] as boolean; for (const k of ["label", "priceIn", "priceOut"] as const) if (typeof b[k] === "string") patch[k] = b[k] as string; if ((await getSettings()).strongModelsOnly && patch.isPrimary && /(nano|mini|lite|:8b|-8b)/.test(cur.modelId.toLowerCase())) return c.json({ error: "Strong-models-only blocks lightweight model." }, 400); return c.json({ ok: true, model: await updateModel(cur.id, patch) }); });
route.delete("/models/:id", async (c) => { await deleteModel(c.req.param("id")); return c.json({ ok: true }); });
route.post("/models/test", async (c) => { const b = await c.req.json().catch(() => ({})) as { id?: string }, m = (await listModels()).find((x) => x.id === b.id); if (!m) return c.json({ error: "Model not found" }, 404); try { const r = await callModel({ provider: m.provider as Provider, modelId: m.modelId, role: "test", prompt: 'Reply JSON only {"status":"ok"}', priceIn: m.priceIn, priceOut: m.priceOut, maxOutputTokens: 350, timeoutMs: 40_000 }); return c.json({ ok: true, latencyMs: r.latencyMs, costUsd: r.costUsd.toFixed(5), message: `${m.modelId} responded in ${r.latencyMs}ms` }); } catch (e) { return c.json({ ok: false, message: e instanceof Error ? e.message : "Test failed" }); } });
const dec = (n = 30) => z.string().regex(/^\d+(\.\d{1,2})?$/).max(n);
const schema = z.object({ lotSize: z.string().optional(), maxLotSize: z.string().optional(), maxPositions: z.number().int().min(1).max(50).optional(), maxPerSymbol: z.number().int().min(1).max(10).optional(), maxDailyTrades: z.number().int().min(1).max(500).optional(), dailyLossPct: dec(10).optional(), maxSpreadPoints: z.number().int().min(1).optional(), slAtrMult: dec(8).optional(), tpStopMult: dec(8).optional(), timeExitMinutes: z.number().int().min(1).max(1440).optional(), skipWideSpread: z.boolean().optional(), skipNews: z.boolean().optional(), symbols: z.array(z.string().min(1).max(32)).min(1).optional(), liveTradingEnabled: z.boolean().optional(), dailyAiCapUsd: dec(10).optional(), commissionPerLot: dec(10).optional(), dailyTarget: dec().refine((v) => Number(v) > 0).optional(), targetCurrency: z.string().regex(/^[A-Za-z]{0,3}$/).optional(), dailyMaxLossAmount: z.string().max(30).optional(), lockClosePositions: z.boolean().optional(), pyramidEnabled: z.boolean().optional(), pyramidMinProfitBuffer: dec(20).optional(), maxMarginUsagePct: dec(10).refine((v) => Number(v) > 0 && Number(v) < 95).optional(), minFreeMarginPct: dec(10).refine((v) => Number(v) >= 5 && Number(v) < 95).optional(), maxBasketRiskPct: dec(10).refine((v) => Number(v) > 0 && Number(v) <= 20).optional(), aiEnabled: z.boolean().optional(), aiIntervalHours: z.number().min(0.5).max(24).optional(), monthlyAiBudgetUsd: dec(10).refine((v) => Number(v) > 0 && Number(v) <= 10).optional(), aiDailyRequestCap: z.number().int().min(1).max(500).optional(), aiMaxOutputTokens: z.number().int().min(64).max(400).optional(), strongModelsOnly: z.boolean().optional(), confirmText: z.string().optional() });
route.post("/settings", async (c) => { const r = schema.safeParse(await c.req.json().catch(() => null)); if (!r.success) return c.json({ error: r.error.issues[0]?.message || "Invalid settings" }, 400); const cur = await getSettings(true), patch: Record<string, unknown> = { ...r.data }; if (patch.liveTradingEnabled === true && !cur.liveTradingEnabled && r.data.confirmText !== "ENABLE LIVE TRADING") return c.json({ error: "Type ENABLE LIVE TRADING to confirm." }, 400); delete patch.confirmText; const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)); if (clean.symbols) clean.symbols = (clean.symbols as string[]).map((s) => s.toUpperCase()); const next = await updateSettings(clean); await logAudit("admin", "settings_updated", JSON.stringify(clean)); return c.json({ settings: next }); });
route.post("/connections/test", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { target?: ConnectionTestResult["target"] }, target = (b.target || "unknown") as ConnectionTestResult["target"], t = Date.now();
  try {
    if (target === "fxapis") { if (!fxapisConfigured()) throw new Error("FXAPIS_API_KEY missing."); const r = await fx.listAccounts(); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: `fxapis OK — ${(r.data || []).length} accounts` } satisfies ConnectionTestResult); }
    if (target === "database") { await testDbConnection(); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: "Database reachable" } satisfies ConnectionTestResult); }
    if (target === "openrouter") { const cat = await listOpenRouterCatalog(true), key = await getOpenRouterKey(); if (!key) throw new Error("OpenRouter key missing."); const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` } }); if (!r.ok) throw new Error(`Key check HTTP ${r.status}`); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: `OpenRouter OK — ${cat.length} models` } satisfies ConnectionTestResult); }
    if (target === "openai" || target === "gemini") { const ids = await listLiveModels(target, true); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: `${target} OK — ${ids.length} models` } satisfies ConnectionTestResult); }
    if (target === "supabase") { const u = process.env.SUPABASE_URL, k = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY; if (!u || !k) throw new Error("Supabase keys unset"); const r = await fetch(`${u.replace(/\/$/, "")}/rest/v1/`, { headers: { apikey: k, Authorization: `Bearer ${k}` } }); if (!r.ok) throw new Error(`Supabase HTTP ${r.status}`); return c.json({ target, ok: true, latencyMs: Date.now() - t, message: "Supabase reachable (read-only)" } satisfies ConnectionTestResult); }
    return c.json({ error: "Unknown target" }, 400);
  } catch (e) { return c.json({ target, ok: false, latencyMs: Date.now() - t, message: e instanceof Error ? e.message : "Failed" } satisfies ConnectionTestResult); }
});
route.post("/emergency-stop", async (c) => { const b = await c.req.json().catch(() => ({})) as { action?: string; closePositions?: boolean }; if (b.action === "engage") { const outcomes = await engageEmergencyStop(b.closePositions !== false); return c.json({ ok: true, emergencyStop: true, message: "Emergency stop ON.", outcomes }); } if (b.action === "release") { await releaseEmergencyStop(); return c.json({ ok: true, emergencyStop: false, message: "Emergency stop released." }); } return c.json({ error: "Invalid action" }, 400); });
route.post("/openrouter/key", async (c) => { const { apiKey } = await c.req.json().catch(() => ({})) as { apiKey?: string }, key = (apiKey || "").trim(); if (!key.startsWith("sk-or-") || key.length < 20) return c.json({ error: "Invalid OpenRouter key format." }, 400); if (process.env.OPENROUTER_API_KEY) return c.json({ error: "Key managed by environment." }, 409); const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` } }).catch(() => null); if (!r?.ok) return c.json({ error: "OpenRouter rejected key." }, 401); await saveServerSecret("OPENROUTER_API_KEY", key); setRuntimeOpenRouterKey(key); invalidateOpenRouterCatalog(); return c.json({ ok: true }); });
route.delete("/openrouter/key", async (c) => { if (process.env.OPENROUTER_API_KEY) return c.json({ error: "Environment key." }, 409); await deleteServerSecret("OPENROUTER_API_KEY"); setRuntimeOpenRouterKey(null); return c.json({ ok: true }); });
route.post("/models/benchmark", async (c) => {
  const s = await getSettings(), b = await c.req.json().catch(() => ({})) as { modelIds?: string[]; runs?: number }, runs = Math.min(3, Math.max(1, b.runs || 2)), cat = new Map((await listOpenRouterCatalog(true)).map((x) => [x.id, x])), ids = (b.modelIds?.length ? b.modelIds : ["x-ai/grok-4.7", "deepseek/deepseek-v4-pro", "nvidia/nemotron-3-ultra-550b-a55b:free", "z-ai/glm-5.3:free"]).slice(0, 4), prompt = `Return JSON only: {"market_regime":"trend|range|high_volatility|uncertain","bias":"bullish|bearish|neutral","confidence":0.7,"reasons":["short"],"risks":["short"],"valid_until":"ISO timestamp 20 minutes from now"}. Time ${new Date().toISOString()}`, results: BenchmarkSummary["results"] = [];
  for (const id of ids) { const m = cat.get(id); if (!m) continue; const lat: number[] = [], under = new Set<string>(); let ok = 0, valid = 0, r429 = 0, cost = 0; for (let i = 0; i < runs; i++) { try { await ensureAiBudget(s); const r = await callModel({ provider: "openrouter", modelId: id, role: "benchmark", prompt, priceIn: m.priceIn, priceOut: m.priceOut, maxOutputTokens: s.aiMaxOutputTokens, timeoutMs: 45_000 }); ok++; lat.push(r.latencyMs); cost += r.costUsd; if (r.underlyingModel) under.add(r.underlyingModel); try { parseJsonFromText(r.text, RegimeSchema); valid++; } catch { /* invalid */ } } catch (e) { if ((e as { status?: number })?.status === 429) r429++; } } results.push({ modelId: id, label: m.name, isFree: m.isFree, priceIn: m.priceIn, priceOut: m.priceOut, runs, successes: ok, schemaValid: valid, rate429: r429, p50Ms: percentile(lat, 50), p95Ms: percentile(lat, 95), avgCostUsd: (cost / Math.max(1, ok)).toFixed(5), underlyingModels: [...under] }); }
  const benchmark: BenchmarkSummary = { measuredAt: new Date().toISOString(), promptVersion: "regime-v1", runsPerModel: runs, results }; await setKv("last_benchmark", benchmark); return c.json({ ok: true, benchmark });
});
route.post("/daily-lock/unlock", async (c) => { const b = await c.req.json().catch(() => ({})) as { accountId?: string; currency?: string; confirmText?: string }; if (!b.accountId || b.confirmText !== "UNLOCK TODAY") return c.json({ error: 'Requires confirmText "UNLOCK TODAY"' }, 400); return c.json({ ok: true, record: await manualUnlockDailyLock(b.accountId, b.currency) }); });
route.get("/session-report", async (c) => {
  try {
    const { buildSessionReport } = await import("../bzcoyn/sessionReport");
    return c.json(await buildSessionReport());
  } catch {
    return c.json({ timezone: "Africa/Johannesburg (UTC+2)", sessionsNote: "", bestPair: null, bestSession: null, pairs: [], sessions: [] });
  }
});
route.get("/gold-stop", async (c) => {
  const v = await getKv<{ min: number; max: number }>("gold_sl_points").catch(() => null);
  return c.json({ min: v?.min ?? 25, max: v?.max ?? 70 });
});
route.post("/gold-stop", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { min?: number; max?: number };
  const min = Math.max(5, Math.min(200, Number(b.min) || 25));
  const max = Math.max(min, Math.min(300, Number(b.max) || 70));
  await setKv("gold_sl_points", { min, max });
  return c.json({ ok: true, min, max });
});
route.get("/coyn-strategy", async (c) => {
  const { coynStrategyMode, loadStrategyMode } = await import("../bzcoyn/strategyMode");
  await loadStrategyMode().catch(() => undefined);
  return c.json({ mode: coynStrategyMode() });
});
route.post("/coyn-strategy", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { mode?: string };
  if (b.mode !== "structure" && b.mode !== "five-tool") return c.json({ error: "Mode must be structure or five-tool." }, 400);
  const { setStrategyMode } = await import("../bzcoyn/strategyMode");
  await setStrategyMode(b.mode);
  return c.json({ ok: true, mode: b.mode });
});
export const adminRoutes = route;
