/**
 * Optional AI reader. Off unless an API key is present.
 * Runs only when CP Structure finds a live opportunity, then stops.
 * Never places orders, changes lots, or moves stops.
 */
import { callModel, getOpenRouterKey, parseJsonFromText } from "./ai";
import { getModelRolesSafe } from "./store";
import type { Provider } from "../../contracts/bzcoyn";
import { z } from "zod";

const NoteSchema = z.object({
  stance: z.enum(["agree", "caution", "skip"]),
  note: z.string().max(180),
});

export interface AiAdvisorState {
  available: boolean;
  busy: boolean;
  lastAt: string | null;
  text: string | null;
  model: string | null;
}

const state: AiAdvisorState = { available: false, busy: false, lastAt: null, text: null, model: null };
const seen = new Set<string>();

export async function aiKeysAvailable(): Promise<boolean> {
  if (process.env.XAI_API_KEY || process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY || process.env.OPENROUTER_API_KEY) return true;
  return Boolean(await getOpenRouterKey().catch(() => null));
}

export function publicAiAdvisor(): AiAdvisorState {
  return { ...state };
}

export async function refreshAiAvailability(): Promise<boolean> {
  state.available = await aiKeysAvailable();
  if (!state.available) {
    state.text = null;
    state.model = null;
  }
  return state.available;
}

export function maybeAnalyzeOpportunity(opts: {
  key: string;
  pair: string;
  side: string;
  grade: string;
  reason: string;
}): void {
  if (seen.has(opts.key) || state.busy) return;
  seen.add(opts.key);
  if (seen.size > 80) seen.clear();
  void (async () => {
    if (!(await refreshAiAvailability())) return;
    state.busy = true;
    try {
      const roles = await getModelRolesSafe();
      const candidates: Array<{ provider: Provider; modelId: string; priceIn: string; priceOut: string }> = [];
      if (process.env.XAI_API_KEY) candidates.push({ provider: "xai", modelId: process.env.XAI_MODEL || "grok-4", priceIn: "0", priceOut: "0" });
      if (roles.primary) candidates.push({ provider: roles.primary.provider as Provider, modelId: roles.primary.modelId, priceIn: roles.primary.priceIn, priceOut: roles.primary.priceOut });
      if (roles.reviewer) candidates.push({ provider: roles.reviewer.provider as Provider, modelId: roles.reviewer.modelId, priceIn: roles.reviewer.priceIn, priceOut: roles.reviewer.priceOut });
      const prompt = [
        "You are an optional COYN market reader. You never place trades.",
        "Read this programmed CP Structure setup and reply JSON only:",
        '{"stance":"agree|caution|skip","note":"one short sentence"}',
        `Pair ${opts.pair}. Side ${opts.side}. Grade ${opts.grade}.`,
        opts.reason.slice(0, 500),
      ].join("\n");
      for (const c of candidates) {
        try {
          const r = await callModel({ ...c, role: "coyn-advisor", prompt, maxOutputTokens: 120, timeoutMs: 12_000 });
          const parsed = parseJsonFromText(r.text, NoteSchema);
          state.text = `${parsed.stance}: ${parsed.note}`;
          state.model = r.underlyingModel || c.modelId;
          state.lastAt = new Date().toISOString();
          return;
        } catch { /* try next model, never block trading */ }
      }
      state.text = "AI key is present, but the model did not answer. Rules continue.";
      state.lastAt = new Date().toISOString();
    } finally {
      state.busy = false;
    }
  })().catch(() => { state.busy = false; });
}
