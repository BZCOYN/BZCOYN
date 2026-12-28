import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  clientIp, verifyAccessCode, issueAdminSession, clearAdminSession, isAdmin,
} from "../bzcoyn/auth";
import { fx, FxApiError, fxapisConfigured } from "../bzcoyn/fxapis";
import {
  listModels, createModel, updateModel, deleteModel, getSettings, updateSettings,
  getAiCostToday, testDbConnection, logAudit, listAudit, listAllAccountLinks,
} from "../bzcoyn/store";
import { listLiveModels, callModel, invalidateLiveModelCache, providerKeyConfigured } from "../bzcoyn/ai";
import { getLoopInfo, engageEmergencyStop, releaseEmergencyStop } from "../bzcoyn/engine";
import type { AdminOverviewDTO, ConnectionTestResult, MemberDTO, ModelAdminDTO, Provider } from "../../contracts/bzcoyn";

const route = new Hono();
const failCounts = new Map<string, { n: number; first: number }>();

route.get("/session", (c) => c.json({ authenticated: isAdmin(c), accessCodeConfigured: Boolean(process.env.ADMIN_ACCESS_CODE) }));

route.post("/unlock", async (c) => {
  const ip = clientIp(c);
  const key = `admin-login:${ip}`;
  // Fixed-window limiter below
  // Fixed-window counter (5 wrong attempts per 15 minutes per IP)
  const nowMs = Date.now();
  const rec = failCounts.get(key);
  const active = rec && nowMs - rec.first < 15 * 60_000 ? rec : null;
  if (active && active.n >= 5) {
    const retryAfterSec = Math.max(1, Math.ceil((15 * 60_000 - (nowMs - active.first)) / 1000));
    return c.json({ error: `Too many wrong attempts. Try again in ${retryAfterSec}s.`, retryAfterSec, locked: true }, 429);
  }

  const b = await c.req.json().catch(() => ({})) as { code?: string };
  if (!process.env.ADMIN_ACCESS_CODE) {
    return c.json({ error: "ADMIN_ACCESS_CODE is not configured in server secrets yet. Owner login cannot run until it is set.", code: "ADMIN_CODE_UNSET" }, 503);
  }
  if (!b.code || !verifyAccessCode(b.code)) {
    const r2 = failCounts.get(key);
    if (r2 && nowMs - r2.first < 15 * 60_000) r2.n += 1; else failCounts.set(key, { n: 1, first: nowMs });
    return c.json({ error: "Incorrect access code. Attempts are limited to protect the account.", locked: false }, 401);
  }
  failCounts.delete(key);
  issueAdminSession(c);
  await logAudit("admin", "unlock", "Owner admin session opened");
  return c.json({ authenticated: true });
});



const guard: MiddlewareHandler = async (c, next) => {
  if (!isAdmin(c)) return c.json({ error: "Owner authentication required.", code: "UNAUTHORIZED" }, 401);
  return next();
};

route.post("/logout", async (c) => {
  clearAdminSession(c);
  return c.json({ authenticated: false });
});

route.use("/*", guard);


route.get("/overview", async (c) => {
  const settings = await getSettings();
  const all = await listModels();
  const availMap = new Map<Provider, Set<string> | null>();
  for (const p of ["openai", "gemini"] as Provider[]) {
    try { availMap.set(p, new Set(await listLiveModels(p))); }
    catch { availMap.set(p, null); }
  }
  const models: ModelAdminDTO[] = [];
  const unavailableConfigured: AdminOverviewDTO["unavailableConfigured"] = [];
  for (const m of all) {
    const set = availMap.get(m.provider as Provider);
    const provider: Provider = m.provider === "gemini" ? "gemini" : "openai";
    const dto: ModelAdminDTO = {
      id: m.id, provider, modelId: m.modelId, label: m.label || m.modelId, enabled: m.enabled,
      isPrimary: m.isPrimary, isReviewer: m.isReviewer, priceIn: m.priceIn, priceOut: m.priceOut,
      available: set ? set.has(m.modelId) : null,
    };
    // Strict rule: list only models the API key can really use. Anything else is reported as hidden.
    if (set && set.has(m.modelId)) models.push(dto);
    else unavailableConfigured.push({
      modelId: m.modelId, provider,
      reason: !providerKeyConfigured(provider)
        ? `API key for ${provider} is not set on the server.`
        : set
          ? `Not in the ${provider} API key's live model list.`
          : `Could not verify against ${provider} right now (check API key).`,
    });
  }

  const links = await listAllAccountLinks();
  const sessionCounts = new Map<string, number>();
  for (const l of links) {
    if (l.disconnectedAt) continue;
    sessionCounts.set(l.fxAccountId, (sessionCounts.get(l.fxAccountId) || 0) + 1);
  }
  const members: MemberDTO[] = [];
  if (fxapisConfigured()) {
    try {
      const r = await fx.listAccounts();
      for (const a of r.data || []) {
        members.push({
          fxAccountId: a.id, login: a.login, server: a.server, brokerName: a.brokerName, environment: a.environment,
          state: a.state, mode: a.mode, currency: a.currency, balance: a.balance, equity: a.equity, profit: a.profit,
          sessionCount: sessionCounts.get(a.id) || 0, createdAt: (a as unknown as { createdAt?: string }).createdAt || new Date().toISOString(),
        });
      }
    } catch { /* fallback below */ }
  }
  if (!members.length) {
    const seen = new Set<string>();
    for (const l of links) {
      if (seen.has(l.fxAccountId)) continue;
      seen.add(l.fxAccountId);
      members.push({
        fxAccountId: l.fxAccountId, login: l.login, server: l.server, brokerName: l.brokerName, environment: l.environment,
        state: l.disconnectedAt ? "offline (disconnected)" : "unknown", mode: l.mode, currency: null, balance: null, equity: null,
        profit: null, sessionCount: sessionCounts.get(l.fxAccountId) || 0, createdAt: l.createdAt.toISOString(),
      });
    }
  }

  const overview: AdminOverviewDTO = {
    settings, models, unavailableConfigured,
    liveTradingMasterEnv: process.env.LIVE_TRADING_ENABLED === "true",
    aiCostTodayUsd: await getAiCostToday(),
    engineHeartbeat: getLoopInfo(), members, audit: await listAudit(25),
  };
  return c.json(overview);
});

route.get("/live-models", async (c) => {
  const provider = c.req.query("provider") === "gemini" ? "gemini" : "openai";
  const refresh = c.req.query("refresh") === "1";
  try {
    const ids = await listLiveModels(provider, refresh);
    return c.json({ ok: true, provider, models: ids });
  } catch (e) {
    return c.json({ ok: false, provider, models: [], error: e instanceof Error ? e.message : "Could not list live models" });
  }
});

route.post("/models", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { provider?: string; modelId?: string; label?: string; priceIn?: string; priceOut?: string };
  const provider: Provider = b.provider === "gemini" ? "gemini" : b.provider === "openai" ? "openai" : "openai";
  const modelId = (b.modelId || "").trim();
  if (!modelId || modelId.length > 128) return c.json({ error: "Model ID is required." }, 400);
  try {
    const live = await listLiveModels(provider, true);
    if (!live.includes(modelId)) {
      return c.json({ error: `Model "${modelId}" is not in the live model list for this ${provider} API key. Choose a model the key can actually use.` }, 400);
    }
    await createModel({
      provider, modelId, label: (b.label || modelId).slice(0, 120),
      priceIn: b.priceIn || "0", priceOut: b.priceOut || "0",
    });
    invalidateLiveModelCache();
    await logAudit("admin", "model_added", `${provider}:${modelId} added and enabled`);
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Could not add model." }, 502);
  }
});

route.patch("/models/:id", async (c) => {
  const id = c.req.param("id");
  const rows = await listModels();
  const cur = rows.find((m) => m.id === id);
  if (!cur) return c.json({ error: "Model not found." }, 404);
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const provider: Provider = cur.provider === "gemini" ? "gemini" : "openai";
  if (b.isPrimary === true || b.isReviewer === true || (b.enabled === true && !cur.enabled)) {
    try {
      const live = await listLiveModels(provider, true);
      if (!live.includes(cur.modelId)) return c.json({ error: `${cur.modelId} is not currently available to the ${provider} API key.` }, 400);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Could not verify model availability." }, 400);
    }
  }
  const patch: Parameters<typeof updateModel>[1] = {};
  for (const k of ["enabled", "isPrimary", "isReviewer"] as const) if (typeof b[k] === "boolean") patch[k] = b[k] as boolean;
  for (const k of ["label", "priceIn", "priceOut"] as const) if (typeof b[k] === "string") patch[k] = b[k] as string;
  const next = await updateModel(id, patch);
  await logAudit("admin", "model_updated", `${cur.modelId} updated: ${JSON.stringify(patch)}`);
  return c.json({ ok: true, model: next });
});

route.delete("/models/:id", async (c) => {
  const id = c.req.param("id");
  const cur = (await listModels()).find((m) => m.id === id);
  if (cur) {
    await deleteModel(id);
    await logAudit("admin", "model_deleted", `${cur.modelId} removed from registry`);
  }
  return c.json({ ok: true });
});

route.post("/models/test", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { id?: string };
  const cur = (await listModels()).find((m) => m.id === b.id);
  if (!cur) return c.json({ error: "Model not found." }, 404);
  try {
    const r = await callModel({
      provider: cur.provider as Provider, modelId: cur.modelId, role: "test",
      prompt: 'Test connection. Reply with JSON only: {"status":"ok","message":"ready"}',
      priceIn: cur.priceIn, priceOut: cur.priceOut, jsonMode: true, maxOutputTokens: 600, timeoutMs: 40_000,
    });
    return c.json({ ok: true, latencyMs: r.latencyMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd.toFixed(5), message: `${cur.modelId} responded in ${r.latencyMs}ms` });
  } catch (e) {
    return c.json({ ok: false, message: e instanceof Error ? e.message : "Model test failed" });
  }
});

const settingsSchema = z.object({
  lotSize: z.string().regex(/^\d+(\.\d{1,4})?$/).optional(),
  maxLotSize: z.string().regex(/^\d+(\.\d{1,4})?$/).optional(),
  maxPositions: z.number().int().min(1).max(50).optional(),
  maxPerSymbol: z.number().int().min(1).max(10).optional(),
  maxDailyTrades: z.number().int().min(1).max(500).optional(),
  dailyLossPct: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  maxSpreadPoints: z.number().int().min(1).max(100000).optional(),
  slAtrMult: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  tpStopMult: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  timeExitMinutes: z.number().int().min(1).max(1440).optional(),
  skipWideSpread: z.boolean().optional(),
  skipNews: z.boolean().optional(),
  symbols: z.array(z.string().trim().regex(/^[A-Za-z0-9._-]{1,32}$/)).min(1).max(12).optional(),
  liveTradingEnabled: z.boolean().optional(),
  dailyAiCapUsd: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  commissionPerLot: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  confirmText: z.string().optional(),
}).refine((d) => {
  if (d.lotSize && d.maxLotSize && Number(d.lotSize) > Number(d.maxLotSize)) return false;
  return true;
}, "Default lot size cannot exceed max lot size.");

route.post("/settings", async (c) => {
  const parsed = settingsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || "Invalid trading settings." }, 400);
  const cur = await getSettings(true);
  const patch = { ...parsed.data } as Record<string, unknown>;
  if (patch.liveTradingEnabled === true && !cur.liveTradingEnabled && parsed.data.confirmText !== "ENABLE LIVE TRADING") {
    return c.json({ error: "Turning on live trading requires typing ENABLE LIVE TRADING in the confirmation box." }, 400);
  }
  delete patch.confirmText;
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  if (clean.symbols) clean.symbols = (clean.symbols as string[]).map((s) => s.toUpperCase());
  const next = await updateSettings(clean);
  await logAudit("admin", "settings_updated", JSON.stringify(clean));
  return c.json({ settings: next });
});

route.post("/connections/test", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { target?: string };
  const target = b.target as ConnectionTestResult["target"];
  const t = Date.now();
  try {
    if (target === "fxapis") {
      if (!fxapisConfigured()) throw new Error("FXAPIS_API_KEY is not set on the server.");
      const r = await fx.listAccounts();
      return c.json({ target, ok: true, latencyMs: Date.now() - t, message: `fxapis reachable — ${(r.data || []).length} account(s) in this workspace.` } satisfies ConnectionTestResult);
    }
    if (target === "database") {
      await testDbConnection();
      return c.json({ target, ok: true, latencyMs: Date.now() - t, message: `Primary database (MySQL) reachable and schema initialized.` } satisfies ConnectionTestResult);
    }
    if (target === "openai" || target === "gemini") {
      const ids = await listLiveModels(target, true);
      return c.json({ target, ok: true, latencyMs: Date.now() - t, message: `${target === "openai" ? "OpenAI" : "Gemini"} API key works — ${ids.length} live models returned.` } satisfies ConnectionTestResult);
    }
    if (target === "supabase") {
      const url = process.env.SUPABASE_URL;
      const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!url || !key) throw new Error("SUPABASE_URL and a Supabase API key are not set on the server. Supabase is not being modified.");
      const res = await fetch(`${url.replace(/\/$/, "")}/rest/v1/`, { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`Supabase REST endpoint answered HTTP ${res.status}.`);
      return c.json({ target, ok: true, latencyMs: Date.now() - t, message: "Supabase project reachable. Existing tables were not changed." } satisfies ConnectionTestResult);
    }
    return c.json({ error: "Unknown connection target." }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Connection test failed";
    return c.json({ target, ok: false, latencyMs: Date.now() - t, message: msg } satisfies ConnectionTestResult);
  }
});

route.post("/emergency-stop", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { action?: string; closePositions?: boolean };
  if (b.action === "engage") {
    const outcomes = await engageEmergencyStop(b.closePositions !== false);
    return c.json({ ok: true, emergencyStop: true, message: "Emergency stop is ON. All robot engines are halted and new trades are blocked.", outcomes });
  }
  if (b.action === "release") {
    await releaseEmergencyStop();
    return c.json({ ok: true, emergencyStop: false, message: "Emergency stop released. Robot engines remain stopped until Start is pressed." });
  }
  return c.json({ error: "Action must be engage or release." }, 400);
});

export const adminRoutes = route;
