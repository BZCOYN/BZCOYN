/**
 * Background AI / Grok advisor for the stop-flip strategy.
 * - Runs on its own slow timer (90s per symbol), NEVER awaited in the tick/order path.
 * - Receives pre-built candle/price context (zero extra broker calls).
 * - Can only set a cached `blockArming` flag for new stop pairs when confidently
 *   reporting chop / news spike / exhaustion. It NEVER touches open trades, SL,
 *   trailing, pending flip levels or lot size, and never blocks flips.
 * - Offline, slow, 429, budget cap or bad JSON -> cached flag simply expires or is ignored.
 */
import { z } from "zod";
import type { Candle } from "./indicators";
import { callModel, getOpenRouterKey, parseJsonFromText, providerKeyConfigured } from "./ai";
import { getAiCostMonth, getModelRolesSafe } from "./store";
import { aiKeyAvailable } from "./tickwireTrading";
import type { Provider } from "../../contracts/bzcoyn";

export const FlipAiVerdictSchema = z.object({
  regime: z.enum(["strong_up", "strong_down", "choppy", "news_spike", "exhausted", "uncertain"]),
  allow_arming: z.boolean(),
  preferred_side: z.enum(["buy", "sell", "none"]),
  confidence: z.number().min(0).max(1),
  note: z.string().max(180).default(""),
});
export type FlipAiVerdict = z.infer<typeof FlipAiVerdictSchema>;

export function buildFlipAiPrompt(base: string, ctx: {
  nowIso: string; bid: number; ask: number; spreadPrice: number; atr: number;
  forming: { open: number; high: number; low: number; close: number } | null;
  closedM1: { o: number; h: number; l: number; c: number }[];
  positionState: string; momentumReason: string;
}): string {
  return [
    `You are the background market-regime advisor for BZCOYN's XAUUSD/BTCUSD stop-flip robot (${base}).`,
    "STRATEGY YOU ARE ADVISING:",
    "- When flat and momentum allows, the robot places a BUY STOP above price and a SELL STOP below price (same level for all legs of a side).",
    "- When one side triggers, the position's stop loss and an opposite pending stop trail behind price together and never move back. The flip level starts about 0.3 gold from entry and trails behind favourable movement, able to cross entry and lock profit.",
    "- When price reverses through that flip level, the open trade closes and the opposite pending stop opens the reverse trade. The robot only holds ONE direction at a time and never uses grid or martingale.",
    "- Therefore this strategy WINS on clean directional runs and LOSES in choppy back-and-forth markets where repeated flips pay spread + commission plus small stop losses.",
    "WHAT TO JUDGE:",
    "- Strong momentum: long impulse M1 candles with bodies >= 0.5 ATR closing near their high/low, consecutive same-direction bars, breaks of recent highs/lows, narrow spread relative to candle range.",
    "- Choppy: overlapping candles with long opposite wicks, bodies alternating up/down around EMA21, low net progress over 8+ minutes.",
    "- Stay out (allow_arming=false) when: choppy range whipsaw is likely, a high-impact news spike is underway, spread is abnormally wide, or price has already stretched so far (>1.5 ATR from mean) that a pullback/flip whipsaw is likely. Otherwise allow_arming=true.",
    "Return JSON ONLY with this exact shape: {\"regime\":\"strong_up|strong_down|choppy|news_spike|exhausted|uncertain\",\"allow_arming\":true|false,\"preferred_side\":\"buy|sell|none\",\"confidence\":0..1,\"note\":\"<=120 chars\"}",
    `CONTEXT (no live action needed from you; advisory only): ${JSON.stringify(ctx).slice(0, 3200)}`,
  ].join("\n");
}

interface AdvisorSlot {
  verdict: FlipAiVerdict | null;
  at: number;
  model: string;
  inFlight: boolean;
  nextAllowedAt: number;
  lastNote: string;
}

const slots = new Map<string, AdvisorSlot>();
const DAILY_AI_CALL_CAP = 120;
let callDay = "", dayCalls = 0;
let budgetCache: { at: number; ok: boolean } | null = null;

function slotFor(base: string): AdvisorSlot {
  let s = slots.get(base);
  if (!s) { s = { verdict: null, at: 0, model: "", inFlight: false, nextAllowedAt: 0, lastNote: "rules only" }; slots.set(base, s); }
  return s;
}

/** Synchronous cache read — never calls a model or broker and never blocks the tick loop. */
export function getFlipAiGate(base: string): { blockArming: boolean; label: string; fresh: boolean } {
  const s = slotFor(base);
  const fresh = s.verdict != null && Date.now() - s.at < 3 * 60_000;
  const modelShort = s.model ? s.model.split("/").pop()!.slice(0, 18) : "AI";
  if (!fresh || !s.verdict) return { blockArming: false, label: s.inFlight ? `AI reading (${s.lastNote})` : s.lastNote, fresh: false };
  const v = s.verdict;
  const block = !v.allow_arming && v.confidence >= 0.65 && (v.regime === "choppy" || v.regime === "news_spike" || v.regime === "exhausted");
  return { blockArming: block, label: `${modelShort}: ${v.regime} ${(v.confidence * 100).toFixed(0)}%${block ? " (pauses arming)" : ""}`, fresh: true };
}

/** Kick a background analysis without awaiting it. Hot path cost is a map lookup. */
export function kickFlipAiBackground(base: string, buildCtx: () => Promise<Parameters<typeof buildFlipAiPrompt>[1] | null>, monthlyBudgetUsd: string): void {
  const s = slotFor(base);
  const now = Date.now();
  if (s.inFlight || now < s.nextAllowedAt) return;
  const today = new Date(now).toISOString().slice(0, 10);
  if (callDay !== today) { callDay = today; dayCalls = 0; }
  if (dayCalls >= DAILY_AI_CALL_CAP) { s.nextAllowedAt = now + 15 * 60_000; s.lastNote = "AI daily cap reached — rules only"; return; }
  s.inFlight = true;
  s.nextAllowedAt = now + 90_000;

  void (async () => {
    try {
      if (!(await aiKeyAvailable())) { s.lastNote = "No AI key — rules only"; s.nextAllowedAt = now + 5 * 60_000; return; }
      if (!budgetCache || Date.now() - budgetCache.at > 3600_000) {
        const cap = Number(monthlyBudgetUsd || 5);
        let ok = true;
        try { ok = !(cap > 0 && Number((await getAiCostMonth()).costUsd || 0) >= cap); } catch { ok = true; }
        budgetCache = { at: Date.now(), ok };
      }
      if (!budgetCache.ok) { s.lastNote = "AI monthly budget reached — rules only"; s.nextAllowedAt = now + 30 * 60_000; return; }

      const ctx = await buildCtx();
      if (!ctx) { s.nextAllowedAt = now + 60_000; return; }

      type Cand = { provider: Provider; modelId: string; priceIn: string; priceOut: string };
      const cands: Cand[] = [];
      if (process.env.XAI_API_KEY) {
        cands.push({ provider: "xai", modelId: (process.env.XAI_MODEL || "grok-4").trim(), priceIn: "0", priceOut: "0" });
      }
      if (process.env.GROK_OPENROUTER_MODEL && (await getOpenRouterKey())) {
        cands.push({ provider: "openrouter", modelId: process.env.GROK_OPENROUTER_MODEL.trim(), priceIn: "2", priceOut: "6" });
      }
      const roles = await getModelRolesSafe();
      for (const r of [roles.primary, roles.reviewer]) {
        if (!r) continue;
        const prov = r.provider as Provider;
        if (prov === "openrouter" || providerKeyConfigured(prov)) cands.push({ provider: prov, modelId: r.modelId, priceIn: r.priceIn, priceOut: r.priceOut });
      }

      const prompt = buildFlipAiPrompt(base, ctx);
      const errs: string[] = [];
      for (const c of cands) {
        try {
          const r = await callModel({ provider: c.provider, modelId: c.modelId, role: "flip-advisor", prompt, priceIn: c.priceIn, priceOut: c.priceOut, maxOutputTokens: 260, timeoutMs: 9_000 });
          const verdict = parseJsonFromText(r.text, FlipAiVerdictSchema);
          s.verdict = verdict; s.at = Date.now(); s.model = r.underlyingModel || c.modelId;
          s.lastNote = `${s.model.split("/").pop()}: ${verdict.regime}`;
          return;
        } catch (e) {
          errs.push(e instanceof Error ? e.message : "error");
        }
      }
      // Failure never stops trading: pause background AI briefly and keep rules running.
      s.lastNote = "AI offline/slow — rules only";
      s.nextAllowedAt = Date.now() + (errs.some((x) => x.includes("429")) ? 10 * 60_000 : 2 * 60_000);
    } catch {
      s.lastNote = "AI error — rules only";
      s.nextAllowedAt = Date.now() + 2 * 60_000;
    } finally {
      s.inFlight = false;
    }
  })().catch(() => { s.inFlight = false; });
}
