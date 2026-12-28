import { z } from "zod";
import type { Provider } from "../../contracts/bzcoyn";
import { getAiCostToday, recordAiCall } from "./store";

export class AiProviderError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function openAiBase() { return (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""); }
function geminiBase() { return (process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, ""); }

export function providerKeyConfigured(provider: Provider): boolean {
  return provider === "openai" ? Boolean(process.env.OPENAI_API_KEY) : Boolean(process.env.GEMINI_API_KEY);
}

const liveCache = new Map<Provider, { ids: string[]; at: number }>();
const CACHE_TTL = 5 * 60_000;

export async function listLiveModels(provider: Provider, force = false): Promise<string[]> {
  if (!force && liveCache.get(provider) && Date.now() - liveCache.get(provider)!.at < CACHE_TTL) {
    return liveCache.get(provider)!.ids;
  }
  if (!providerKeyConfigured(provider)) {
    throw new AiProviderError("KEY_MISSING", `${provider === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY"} is not set on the server.`, 503);
  }
  let res: Response;
  try {
    if (provider === "openai") {
      res = await fetch(`${openAiBase()}/models`, {
        headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        signal: AbortSignal.timeout(20_000),
      });
    } else {
      res = await fetch(`${geminiBase()}/models?pageSize=1000`, {
        headers: { "x-goog-api-key": process.env.GEMINI_API_KEY || "" },
        signal: AbortSignal.timeout(20_000),
      });
    }
  } catch {
    throw new AiProviderError("NETWORK", `Could not reach ${provider} model list API.`, 504);
  }
  if (!res.ok) {
    throw new AiProviderError("MODEL_LIST_FAILED", `${provider} model list request failed with HTTP ${res.status}. Check the API key and project access.`, res.status === 401 || res.status === 403 ? 401 : 502);
  }
  const json = await res.json() as {
    data?: { id: string }[];
    models?: { name: string; supportedGenerationMethods?: string[] }[];
  };
  let ids: string[];
  if (provider === "openai") {
    ids = (json.data || []).map((m) => m.id).filter(Boolean).sort();
  } else {
    ids = (json.models || [])
      .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes("generateContent"))
      .map((m) => m.name.replace(/^models\//, "")).filter(Boolean).sort();
  }
  liveCache.set(provider, { ids, at: Date.now() });
  return ids;
}

export function invalidateLiveModelCache() { liveCache.clear(); }

export interface AiCallResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  costUsd: number;
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new AiProviderError("AI_TIMEOUT", "AI provider did not respond in time.", 504);
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text); } catch { /* handled below */ }
  return { ok: res.ok, status: res.status, json };
}

function extractOpenAiText(json: Record<string, unknown>): string {
  if (typeof json.output_text === "string") return json.output_text;
  const out: string[] = [];
  const output = Array.isArray(json.output) ? json.output : [];
  for (const item of output as Record<string, unknown>[]) {
    const content = Array.isArray(item.content) ? item.content : [];
    for (const part of content as Record<string, unknown>[]) {
      if (typeof part.text === "string") out.push(part.text);
    }
  }
  if (out.length) return out.join("\n");
  const choices = Array.isArray(json.choices) ? json.choices : [];
  const first = choices[0] as { message?: { content?: string } } | undefined;
  return first?.message?.content || "";
}

export async function callModel(opts: {
  provider: Provider; modelId: string; role: string; prompt: string;
  priceIn: string; priceOut: string; jsonMode?: boolean; maxOutputTokens?: number; timeoutMs?: number;
}): Promise<AiCallResult> {
  const started = Date.now();
  if (!providerKeyConfigured(opts.provider)) {
    throw new AiProviderError("KEY_MISSING", `${opts.provider === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY"} is not set on the server.`, 503);
  }
  const settingsCost = Number(opts.priceIn || 0);
  const settingsOut = Number(opts.priceOut || 0);
  let inputTokens = 0;
  let outputTokens = 0;
  let text = "";

  try {
    if (opts.provider === "openai") {
      const headers = { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` };
      const res = await postJson(`${openAiBase()}/responses`, headers, {
        model: opts.modelId,
        input: opts.prompt,
        max_output_tokens: opts.maxOutputTokens ?? 1500,
        ...(opts.jsonMode ? { text: { format: { type: "json_object" } } } : {}),
      }, opts.timeoutMs ?? 25_000);
      if (res.ok) {
        text = extractOpenAiText(res.json);
        const usage = (res.json.usage || {}) as { input_tokens?: number; output_tokens?: number };
        inputTokens = usage.input_tokens || 0;
        outputTokens = usage.output_tokens || 0;
      } else {
        // Fallback for chat-completions-only models
        const r2 = await postJson(`${openAiBase()}/chat/completions`, headers, {
          model: opts.modelId,
          messages: [{ role: "user", content: opts.prompt }],
          max_completion_tokens: opts.maxOutputTokens ?? 1500,
          ...(opts.jsonMode ? { response_format: { type: "json_object" } } : {}),
        }, opts.timeoutMs ?? 25_000);
        if (!r2.ok) {
          const errObj = (r2.json.error || {}) as { message?: string; code?: string };
          throw new AiProviderError("OPENAI_ERROR", `OpenAI rejected the request (${errObj.code || r2.status}): ${(errObj.message || "model unavailable").slice(0, 200)}`, r2.status === 401 || r2.status === 403 ? 401 : 502);
        }
        text = extractOpenAiText(r2.json);
        const usage = (r2.json.usage || {}) as { prompt_tokens?: number; completion_tokens?: number };
        inputTokens = usage.prompt_tokens || 0;
        outputTokens = usage.completion_tokens || 0;
      }
    } else {
      const res = await postJson(
        `${geminiBase()}/models/${encodeURIComponent(opts.modelId)}:generateContent`,
        { "x-goog-api-key": process.env.GEMINI_API_KEY || "" },
        {
          contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
          generationConfig: {
            maxOutputTokens: opts.maxOutputTokens ?? 2048,
            ...(opts.jsonMode ? { responseMimeType: "application/json" } : {}),
          },
        },
        opts.timeoutMs ?? 25_000,
      );
      if (!res.ok) {
        const errObj = (res.json.error || {}) as { message?: string; status?: string };
        throw new AiProviderError("GEMINI_ERROR", `Gemini rejected the request (${errObj.status || res.status}): ${(errObj.message || "model unavailable").slice(0, 200)}`, res.status === 401 || res.status === 403 || res.status === 404 ? res.status : 502);
      }
      const candidates = Array.isArray(res.json.candidates) ? res.json.candidates : [];
      const c0 = candidates[0] as { content?: { parts?: { text?: string }[] } } | undefined;
      text = (c0?.content?.parts || []).map((p) => p.text || "").join("\n");
      const usage = (res.json.usageMetadata || {}) as { promptTokenCount?: number; candidatesTokenCount?: number };
      inputTokens = usage.promptTokenCount || 0;
      outputTokens = usage.candidatesTokenCount || 0;
    }
  } catch (err) {
    const latencyMs = Date.now() - started;
    await recordAiCall({ provider: opts.provider, modelId: opts.modelId, role: opts.role, inputTokens: 0, outputTokens: 0, costUsd: 0, ok: false, latencyMs });
    throw err;
  }

  const latencyMs = Date.now() - started;
  const costUsd = (inputTokens / 1e6) * settingsCost + (outputTokens / 1e6) * settingsOut;
  await recordAiCall({
    provider: opts.provider, modelId: opts.modelId, role: opts.role,
    inputTokens, outputTokens, costUsd, ok: true, latencyMs,
  });
  return { text, inputTokens, outputTokens, latencyMs, costUsd };
}

export async function assertWithinDailyAiCap() {
  // Called with cap from caller via ensureDailyAiBudget
}

export async function ensureDailyAiBudget(capUsd: string) {
  const cap = Number(capUsd);
  if (!Number.isFinite(cap) || cap <= 0) throw new AiProviderError("AI_CAP_INVALID", "Daily AI cost cap must be greater than zero.", 400);
  const spent = Number(await getAiCostToday());
  if (spent >= cap) {
    throw new AiProviderError("AI_DAILY_CAP", `Daily AI cost cap reached ($${spent.toFixed(3)} of $${cap.toFixed(2)}). Automatic new entries stay off.`, 429);
  }
}

export const DirectionSchema = z.object({
  direction: z.enum(["buy", "sell", "none"]),
  confidence: z.number().min(0).max(1).optional().default(0.5),
  reason: z.string().max(300).default(""),
});

export const ReviewSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().max(300).default(""),
});

export function parseJsonFromText<T>(text: string, schema: z.ZodType<T>): T {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new AiProviderError("AI_BAD_JSON", "AI model returned non-JSON output. No trade opened.");
  let raw: unknown;
  try { raw = JSON.parse(text.slice(start, end + 1)); } catch {
    throw new AiProviderError("AI_BAD_JSON", "AI model returned invalid JSON. No trade opened.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new AiProviderError("AI_BAD_SHAPE", "AI model JSON did not match the required decision schema. No trade opened.");
  return parsed.data;
}
