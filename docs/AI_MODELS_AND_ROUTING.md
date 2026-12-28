# AI Models and Routing

AI is optional market-regime commentary only. Schema: `market_regime` (`trend|range|high_volatility|uncertain`), `bias` (`bullish|bearish|neutral`), `confidence` (0..1), `reasons`, `risks`, future ISO `valid_until`. Malformed or expired output is discarded.

## Live OpenRouter verification snapshot (2026-12-28)
Fetched from `https://openrouter.ai/api/v1/models`; prices shown as USD per 1M input/output tokens. Re-verify at runtime — availability, routing and free limits change.

| Exact ID | $ in / out per 1M | Free verified | Note |
|---|---:|---|---|
| `x-ai/grok-4.7` | 2.00 / 6.00 | **No** (no Grok `:free` slug listed) | Mandatory Grok strong benchmark candidate (paid) |
| `x-ai/grok-4.3` | 1.25 / 2.50 | No | Lower-cost Grok candidate |
| `deepseek/deepseek-v4-pro` | 0.89 / 1.5069 | Not assumed | DeepSeek reasoning candidate |
| `deepseek/deepseek-r1-0528` | 0.50 / 2.15 | Not assumed | Reasoning comparison |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | 0 / 0 | **Yes** | User-requested Nemotron 3 Ultra free route |
| `nvidia/nemotron-3.5-super-vl:free` | 0 / 0 | Yes | Occasional multimodal context review |
| `nvidia/nemotron-3.5-lightning:free` | 0 / 0 | Yes | Speed candidate only after quality check |
| `z-ai/glm-5.3:free` | 0 / 0 | Yes | Strong free structured-summary candidate |
| `qwen/qwen3.8-27b` | 0.06 / 1.96 | No for exact ID | Exact Qwen 3.8 27B user requested |
| `google/gemini-3.8-flash` | 0.825 / 4.125 | No for exact OpenRouter ID | User-requested Gemini 3.8 Flash |
| `openrouter/free` | 0 / 0 | Yes | Free Models Router; underlying model varies |

OpenRouter free-tier guidance (20 RPM; 50/day or 1,000/day after qualifying $10 credit purchase per docs) must be verified in the user's dashboard. Free models can queue, rate-limit or disappear; failed attempts can count. Direct OpenAI and Gemini adapters also remain.

## Current defaults (2026-12-28)
Primary `z-ai/glm-5.3:free`, reviewer/fallback `nvidia/nemotron-3-ultra-550b-a55b:free`. Override with `AI_PRIMARY_MODEL` / `AI_REVIEWER_MODEL` or in Admin (Admin needs a working MySQL `DATABASE_URL`). Tickwire market read: `POST /api/tickwire/ai/analyze` (see `docs/TICKWIRE.md`).

## Selection and benchmarks
Strong-models-only defaults ON and blocks lightweight nano/mini/lite and `openrouter/free` from Primary. Candidate set prioritizes Grok, DeepSeek reasoning, Nemotron Ultra and GLM, and also includes user-requested Qwen3.8-27B and Gemini 3.8 Flash. There is **no silent weak fallback**.

Admin Test and Benchmark buttons run only in Admin. Benchmark uses identical prompts (2 runs default, max 3; max 4 models per click) and records p50/p95 latency, successes, schema-valid results, HTTP 429 count, cost, and actual underlying model(s) returned by `openrouter/free`.

## Budget
Monthly cap defaults $5, configurable $0.01–$10 (hard stop). Daily request cap defaults 12 and per-call output max 350 tokens (clamped ≤400). Calls are cached at the schedule level and run every 0.5–24h (default 2h). Budget exhaustion or provider failure pauses only optional AI — never trading or risk controls.
