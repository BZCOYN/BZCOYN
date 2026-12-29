import { z } from "zod";
import type { Provider } from "../../contracts/bzcoyn";
import { getAiCostToday, getAiCostMonth, getAiRequestsToday, getServerSecret, recordAiCall } from "./store";

export class AiProviderError extends Error {
  code: string; status: number;
  constructor(code: string, message: string, status = 502) { super(message); this.code = code; this.status = status; }
}
function openRouterBase() { return (process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, ""); }
function openAiBase() { return (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""); }
function geminiBase() { return (process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, ""); }

export interface OpenRouterCatalogItem { id: string; name: string; contextLength: number | null; priceIn: string; priceOut: string; isFree: boolean }
const CACHE_TTL = 5 * 60_000;
let catalogCache: { items: OpenRouterCatalogItem[]; at: number } | null = null;
let cachedOrKey: string | null = null, orKeyLoaded = false;
export function setRuntimeOpenRouterKey(key: string | null) { cachedOrKey = key; orKeyLoaded = true; }
export async function getOpenRouterKey(): Promise<string | null> {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  if (!orKeyLoaded) { cachedOrKey = await getServerSecret("OPENROUTER_API_KEY").catch(() => null); orKeyLoaded = true; }
  return cachedOrKey;
}
export async function getOpenRouterKeySource(): Promise<"env" | "server_db" | null> {
  if (process.env.OPENROUTER_API_KEY) return "env";
  return (await getOpenRouterKey()) ? "server_db" : null;
}
export function providerKeyConfigured(provider: Provider): boolean {
  if (provider === "openai") return Boolean(process.env.OPENAI_API_KEY);
  if (provider === "gemini") return Boolean(process.env.GEMINI_API_KEY);
  if (provider === "xai") return Boolean(process.env.XAI_API_KEY);
  return Boolean(process.env.OPENROUTER_API_KEY || cachedOrKey);
}
export async function listOpenRouterCatalog(force = false): Promise<OpenRouterCatalogItem[]> {
  if (!force && catalogCache && Date.now() - catalogCache.at < CACHE_TTL) return catalogCache.items;
  const key = await getOpenRouterKey();
  const res = await fetch(`${openRouterBase()}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new AiProviderError("OPENROUTER_CATALOG", `OpenRouter live model catalogue failed (HTTP ${res.status}).`, 502);
  const j = await res.json() as { data?: { id: string; name?: string; context_length?: number; pricing?: { prompt?: string; completion?: string } }[] };
  const items = (j.data || []).map((m) => {
    const pin = Number(m.pricing?.prompt || 0) * 1e6, pout = Number(m.pricing?.completion || 0) * 1e6;
    const priceIn = pin.toFixed(6).replace(/0+$/, "").replace(/\.$/, "") || "0";
    const priceOut = pout.toFixed(6).replace(/0+$/, "").replace(/\.$/, "") || "0";
    return { id: m.id, name: m.name || m.id, contextLength: m.context_length || null, priceIn, priceOut, isFree: Number(priceIn) === 0 && Number(priceOut) === 0 };
  });
  catalogCache = { items, at: Date.now() }; return items;
}
export function invalidateOpenRouterCatalog() { catalogCache = null; }

const liveCache = new Map<Provider, { ids: string[]; at: number }>();
export async function listLiveModels(provider: Provider, force = false): Promise<string[]> {
  if (!force && liveCache.get(provider) && Date.now() - liveCache.get(provider)!.at < CACHE_TTL) return liveCache.get(provider)!.ids;
  if (provider === "openrouter") return listOpenRouterCatalog(force).then((c) => c.map((m) => m.id));
  if (!providerKeyConfigured(provider)) throw new AiProviderError("KEY_MISSING", `${provider === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY"} is not set on the server.`, 503);
  let res: Response;
  try {
    res = provider === "openai"
      ? await fetch(`${openAiBase()}/models`, { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, signal: AbortSignal.timeout(20_000) })
      : await fetch(`${geminiBase()}/models?pageSize=1000`, { headers: { "x-goog-api-key": process.env.GEMINI_API_KEY || "" }, signal: AbortSignal.timeout(20_000) });
  } catch { throw new AiProviderError("NETWORK", `Could not reach ${provider} model list API.`, 504); }
  if (!res.ok) throw new AiProviderError("MODEL_LIST_FAILED", `${provider} model list request failed with HTTP ${res.status}.`, res.status === 401 || res.status === 403 ? 401 : 502);
  const json = await res.json() as { data?: { id: string }[]; models?: { name: string; supportedGenerationMethods?: string[] }[] };
  const ids = provider === "openai"
    ? (json.data || []).map((m) => m.id).filter(Boolean).sort()
    : (json.models || []).filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes("generateContent")).map((m) => m.name.replace(/^models\//, "")).filter(Boolean).sort();
  liveCache.set(provider, { ids, at: Date.now() }); return ids;
}
export function invalidateLiveModelCache() { liveCache.clear(); }

export interface AiCallResult { text: string; inputTokens: number; outputTokens: number; latencyMs: number; costUsd: number; underlyingModel?: string }
async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number) {
  let res: Response;
  try { res = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) }); }
  catch { throw new AiProviderError("AI_TIMEOUT", "AI provider did not respond in time.", 504); }
  const text = await res.text(); let json: Record<string, unknown> = {};
  try { json = JSON.parse(text); } catch { /* handled */ }
  return { ok: res.ok, status: res.status, json };
}
function extractOpenAiText(json: Record<string, unknown>): string {
  if (typeof json.output_text === "string") return json.output_text;
  const out: string[] = [];
  for (const item of (Array.isArray(json.output) ? json.output : []) as Record<string, unknown>[])
    for (const part of (Array.isArray(item.content) ? item.content : []) as Record<string, unknown>[])
      if (typeof part.text === "string") out.push(part.text);
  if (out.length) return out.join("\n");
  const first = (Array.isArray(json.choices) ? json.choices : [])[0] as { message?: { content?: string } } | undefined;
  return first?.message?.content || "";
}

export async function callModel(opts: {
  provider: Provider; modelId: string; role: string; prompt: string; priceIn: string; priceOut: string;
  jsonMode?: boolean; maxOutputTokens?: number; timeoutMs?: number;
}): Promise<AiCallResult> {
  const started = Date.now();
  if (opts.provider === "openrouter") { if (!(await getOpenRouterKey())) throw new AiProviderError("KEY_MISSING", "OPENROUTER_API_KEY is not configured.", 503); }
  else if (!providerKeyConfigured(opts.provider)) throw new AiProviderError("KEY_MISSING", `${opts.provider.toUpperCase()} API key is not set on the server.`, 503);
  let inputTokens = 0, outputTokens = 0, text = "", underlyingModel: string | undefined;
  try {
    if (opts.provider === "openrouter") {
      const key = (await getOpenRouterKey())!;
      const res = await postJson(`${openRouterBase()}/chat/completions`, { Authorization: `Bearer ${key}`, "HTTP-Referer": "https://bzcoyn.local", "X-Title": "BZCOYN Analyst" }, {
        model: opts.modelId, messages: [{ role: "user", content: opts.prompt }],
        max_tokens: Math.min(400, Math.max(64, opts.maxOutputTokens ?? 350)), temperature: 0.2,
      }, opts.timeoutMs ?? 35_000);
      if (!res.ok) { const e = (res.json.error || {}) as { message?: string; code?: string | number }; throw new AiProviderError(res.status === 429 ? "AI_429" : "OPENROUTER_ERROR", `OpenRouter request failed (${e.code || res.status}): ${(e.message || "model unavailable").slice(0, 200)}`, res.status === 429 ? 429 : res.status === 401 ? 401 : 502); }
      text = extractOpenAiText(res.json);
      const u = (res.json.usage || {}) as { prompt_tokens?: number; completion_tokens?: number };
      inputTokens = u.prompt_tokens || 0; outputTokens = u.completion_tokens || 0;
      if (typeof res.json.model === "string") underlyingModel = res.json.model;
    } else if (opts.provider === "openai") {
      const headers = { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` };
      const res = await postJson(`${openAiBase()}/responses`, headers, { model: opts.modelId, input: opts.prompt, max_output_tokens: opts.maxOutputTokens ?? 1500, ...(opts.jsonMode ? { text: { format: { type: "json_object" } } } : {}) }, opts.timeoutMs ?? 25_000);
      if (res.ok) { text = extractOpenAiText(res.json); const u = (res.json.usage || {}) as { input_tokens?: number; output_tokens?: number }; inputTokens = u.input_tokens || 0; outputTokens = u.output_tokens || 0; }
      else {
        const r2 = await postJson(`${openAiBase()}/chat/completions`, headers, { model: opts.modelId, messages: [{ role: "user", content: opts.prompt }], max_completion_tokens: opts.maxOutputTokens ?? 1500, ...(opts.jsonMode ? { response_format: { type: "json_object" } } : {}) }, opts.timeoutMs ?? 25_000);
        if (!r2.ok) { const e = (r2.json.error || {}) as { message?: string; code?: string }; throw new AiProviderError("OPENAI_ERROR", `OpenAI rejected request: ${(e.message || "model unavailable").slice(0, 200)}`, r2.status === 401 || r2.status === 403 ? 401 : 502); }
        text = extractOpenAiText(r2.json); const u = (r2.json.usage || {}) as { prompt_tokens?: number; completion_tokens?: number }; inputTokens = u.prompt_tokens || 0; outputTokens = u.completion_tokens || 0;
      }
    } else if (opts.provider === "xai") {
      const res = await postJson("https://api.x.ai/v1/chat/completions", { Authorization: `Bearer ${process.env.XAI_API_KEY}` }, {
        model: opts.modelId, messages: [{ role: "user", content: opts.prompt }],
        max_tokens: Math.min(400, Math.max(64, opts.maxOutputTokens ?? 350)), temperature: 0.2,
      }, opts.timeoutMs ?? 20_000);
      if (!res.ok) { const e = (res.json.error || {}) as { message?: string }; throw new AiProviderError(res.status === 429 ? "AI_429" : "XAI_ERROR", `Grok request failed (${res.status}): ${(e.message || "no credits or key rejected").slice(0, 200)}`, res.status === 401 || res.status === 402 || res.status === 429 ? res.status : 502); }
      text = extractOpenAiText(res.json);
      const u = (res.json.usage || {}) as { prompt_tokens?: number; completion_tokens?: number };
      inputTokens = u.prompt_tokens || 0; outputTokens = u.completion_tokens || 0;
      if (typeof res.json.model === "string") underlyingModel = res.json.model;
    } else {
      const res = await postJson(`${geminiBase()}/models/${encodeURIComponent(opts.modelId)}:generateContent`, { "x-goog-api-key": process.env.GEMINI_API_KEY || "" }, { contents: [{ role: "user", parts: [{ text: opts.prompt }] }], generationConfig: { maxOutputTokens: opts.maxOutputTokens ?? 2048, ...(opts.jsonMode ? { responseMimeType: "application/json" } : {}) } }, opts.timeoutMs ?? 25_000);
      if (!res.ok) throw new AiProviderError("GEMINI_ERROR", `Gemini request failed (HTTP ${res.status}).`, res.status === 401 ? 401 : 502);
      const c0 = (Array.isArray(res.json.candidates) ? res.json.candidates : [])[0] as { content?: { parts?: { text?: string }[] } } | undefined;
      text = (c0?.content?.parts || []).map((p) => p.text || "").join("\n");
      const u = (res.json.usageMetadata || {}) as { promptTokenCount?: number; candidatesTokenCount?: number }; inputTokens = u.promptTokenCount || 0; outputTokens = u.candidatesTokenCount || 0;
    }
  } catch (err) {
    await recordAiCall({ provider: opts.provider, modelId: opts.modelId, role: opts.role, inputTokens: 0, outputTokens: 0, costUsd: 0, ok: false, latencyMs: Date.now() - started }); throw err;
  }
  const latencyMs = Date.now() - started, costUsd = (inputTokens / 1e6) * Number(opts.priceIn || 0) + (outputTokens / 1e6) * Number(opts.priceOut || 0);
  await recordAiCall({ provider: opts.provider, modelId: opts.modelId, role: opts.role, inputTokens, outputTokens, costUsd, ok: true, latencyMs });
  return { text, inputTokens, outputTokens, latencyMs, costUsd, ...(underlyingModel ? { underlyingModel } : {}) };
}
export async function assertWithinDailyAiCap() { /* legacy no-op */ }
export async function ensureDailyAiBudget(capUsd: string) {
  const cap = Number(capUsd); if (!Number.isFinite(cap) || cap <= 0) throw new AiProviderError("AI_CAP_INVALID", "Daily AI cost cap must be greater than zero.", 400);
  const spent = Number(await getAiCostToday());
  if (spent >= cap) throw new AiProviderError("AI_DAILY_CAP", `Daily AI cost cap reached ($${spent.toFixed(3)}).`, 429);
}
export async function ensureAiBudget(settings: { monthlyAiBudgetUsd: string; aiDailyRequestCap: number; aiMaxOutputTokens: number }) {
  const cap = Number(settings.monthlyAiBudgetUsd);
  if (!Number.isFinite(cap) || cap <= 0 || cap > 10) throw new AiProviderError("AI_CAP_INVALID", "Monthly AI budget must be between $0.01 and $10.", 400);
  const [month, todayReq] = await Promise.all([getAiCostMonth(), getAiRequestsToday()]);
  if (Number(month.costUsd) >= cap) throw new AiProviderError("AI_MONTHLY_CAP", `Monthly AI budget reached ($${month.costUsd} of $${cap.toFixed(2)}). Trading continues; optional AI is paused.`, 429);
  if (todayReq >= settings.aiDailyRequestCap) throw new AiProviderError("AI_DAILY_REQUESTS", `Daily AI request cap reached (${todayReq}/${settings.aiDailyRequestCap}). Trading continues.`, 429);
}
export const DirectionSchema = z.object({ direction: z.enum(["buy", "sell", "none"]), confidence: z.number().min(0).max(1).optional().default(0.5), reason: z.string().max(300).default("") });
export const ReviewSchema = z.object({ decision: z.enum(["approve", "reject"]), reason: z.string().max(300).default("") });
export function parseJsonFromText<T>(text: string, schema: z.ZodType<T>): T {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new AiProviderError("AI_BAD_JSON", "AI model returned non-JSON output.");
  let raw: unknown; try { raw = JSON.parse(text.slice(start, end + 1)); } catch { throw new AiProviderError("AI_BAD_JSON", "AI model returned invalid JSON."); }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new AiProviderError("AI_BAD_SHAPE", "AI model JSON did not match required schema.");
  return parsed.data;
}
