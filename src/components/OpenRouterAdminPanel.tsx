import { useState } from "react";
import { Cpu, KeyRound, Play, ShieldCheck, Zap } from "lucide-react";
import type { AdminOverviewDTO, BenchmarkSummary } from "@contracts/bzcoyn";
import { apiFetch } from "@/lib/api";

type Props = { overview: AdminOverviewDTO; reload: () => Promise<unknown>; setMsg: (m: { kind: "ok" | "err"; text: string }) => void };

export default function OpenRouterAdminPanel({ overview, reload, setMsg }: Props) {
  const [key, setKey] = useState(""), [busy, setBusy] = useState<string | null>(null), [benchBusy, setBenchBusy] = useState(false);
  const [budget, setBudget] = useState(overview.settings.monthlyAiBudgetUsd);
  const [selected, setSelected] = useState<string[]>(["x-ai/grok-4.7", "deepseek/deepseek-v4-pro", "nvidia/nemotron-3-ultra-550b-a55b:free", "z-ai/glm-5.3:free"]);
  const s = overview.settings, cands = overview.openRouterCandidates || [], bench = overview.benchmark as BenchmarkSummary | null | undefined;
  async function saveKey(e: React.FormEvent) {
    e.preventDefault(); setBusy("key");
    try { await apiFetch("/api/admin/openrouter/key", { method: "POST", body: JSON.stringify({ apiKey: key }) }); setKey(""); setMsg({ kind: "ok", text: "OpenRouter key verified and stored encrypted on the server." }); await reload(); }
    catch (err) { setMsg({ kind: "err", text: err instanceof Error ? err.message : "Key save failed" }); } finally { setBusy(null); }
  }
  async function addCandidate(id: string) {
    setBusy(id); try { await apiFetch("/api/admin/models", { method: "POST", body: JSON.stringify({ provider: "openrouter", modelId: id }) }); setMsg({ kind: "ok", text: `${id} added from live OpenRouter catalogue.` }); await reload(); }
    catch (err) { setMsg({ kind: "err", text: err instanceof Error ? err.message : "Add failed" }); } finally { setBusy(null); }
  }
  async function runBenchmark() {
    setBenchBusy(true); try { await apiFetch("/api/admin/models/benchmark", { method: "POST", body: JSON.stringify({ modelIds: selected, runs: 2 }) }); setMsg({ kind: "ok", text: "Benchmark finished using identical prompts and live token usage." }); await reload(); }
    catch (err) { setMsg({ kind: "err", text: err instanceof Error ? err.message : "Benchmark failed" }); } finally { setBenchBusy(false); }
  }
  return (
    <div className="space-y-5">
      <div className="panel panel-blue rounded-3xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><p className="label-tech flex items-center gap-2 text-[#6fb1ff]"><Cpu className="h-3.5 w-3.5" /> OpenRouter · background analyst only</p><h3 className="font-display mt-1 text-lg font-semibold">Strong models, used sparingly.</h3><p className="mt-1 max-w-2xl text-xs text-[#9aa4b2]">AI writes optional market-regime commentary. It never places orders, sizes positions, changes stops, or blocks deterministic risk controls.</p></div>
          <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${overview.openRouterKeyConfigured ? "border-[#1E7BFF]/50 bg-[#1E7BFF]/15 text-[#9ec8ff]" : "border-white/15 text-white/65"}`}>{overview.openRouterKeyConfigured ? `Key connected (${overview.openRouterKeySource === "env" ? "env secret" : "encrypted server store"})` : "OpenRouter key not set"}</span>
        </div>
        <form onSubmit={saveKey} className="mt-4 flex flex-wrap items-end gap-3">
          <div className="min-w-[240px] flex-1"><label className="label-tech mb-1.5 flex items-center gap-1.5"><KeyRound className="h-3 w-3" /> OpenRouter API key (server-only)</label><input type="password" autoComplete="off" className="input-dark font-mono-num" placeholder="sk-or-…" value={key} onChange={(e) => setKey(e.target.value)} /></div>
          <button disabled={busy === "key" || !key} className="btn-primary min-h-12 rounded-xl px-5 text-xs font-bold disabled:opacity-40">{busy === "key" ? "Verifying…" : "Verify & save"}</button>
          {overview.openRouterKeyConfigured && overview.openRouterKeySource === "server_db" && <button type="button" className="btn-ghost min-h-12 rounded-xl px-4 text-xs" onClick={async () => { await apiFetch("/api/admin/openrouter/key", { method: "DELETE" }); await reload(); }}>Remove key</button>}
        </form>
      </div>
      <div className="panel rounded-3xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-display font-semibold">Hard AI budget &amp; schedule</h3><p className="text-xs text-[#8c96a5]">Month spend ${overview.aiMonthlyCostUsd || "0"} · {overview.aiMonthlyRequests || 0} requests · Today ${overview.aiCostTodayUsd}</p></div><label className="flex items-center gap-2 text-xs font-medium"><input type="checkbox" checked={s.aiEnabled} onChange={async (e) => { await apiFetch("/api/admin/settings", { method: "POST", body: JSON.stringify({ aiEnabled: e.target.checked }) }); await reload(); }} /> Enable optional regime analyst</label></div>
        <form onSubmit={async (e) => { e.preventDefault(); try { await apiFetch("/api/admin/settings", { method: "POST", body: JSON.stringify({ monthlyAiBudgetUsd: budget }) }); setMsg({ kind: "ok", text: "Monthly hard AI cap saved." }); await reload(); } catch (err) { setMsg({ kind: "err", text: err instanceof Error ? err.message : "Invalid budget (max $10)" }); } }} className="mt-3 flex flex-wrap items-end gap-3"><div><label className="label-tech mb-1 block">Monthly hard cap (USD $0.01–$10)</label><input className="input-dark w-36 font-mono-num" value={budget} onChange={(e) => setBudget(e.target.value)} /></div><button className="btn-ghost min-h-12 rounded-xl px-4 text-xs">Save cap</button><span className="pb-2 text-xs text-[#8c96a5]">Every {s.aiIntervalHours}h · max {s.aiMaxOutputTokens} output tokens · {s.aiDailyRequestCap}/day</span></form>
      </div>
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-display text-lg font-semibold">Verified OpenRouter shortlist</h3><p className="text-xs text-[#8c96a5]">Live catalogue prices per 1M tokens. Free routes carry rate limits.</p></div><button disabled={benchBusy || !overview.openRouterKeyConfigured} onClick={runBenchmark} className="btn-primary flex min-h-11 items-center gap-2 rounded-xl px-4 text-xs font-bold disabled:opacity-40"><Play className="h-3.5 w-3.5" /> {benchBusy ? "Benchmarking…" : `Benchmark selected (${selected.length})`}</button></div>
        <div className="grid gap-3 md:grid-cols-2">{cands.map((c) => <div key={c.id} className="panel flex flex-col justify-between rounded-2xl p-4"><div><div className="flex items-start justify-between gap-2"><p className="font-mono-num break-all text-xs font-semibold text-white">{c.id}</p><span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${c.isFree ? "bg-emerald-500/15 text-emerald-300" : "bg-[#1E7BFF]/15 text-[#8dc2ff]"}`}>{c.isFree ? "FREE $0" : "PAID"}</span></div><p className="mt-1 text-xs text-[#9aa4b2]">{c.name} · context {c.contextLength ? `${Math.round(c.contextLength / 1000)}K` : "—"}</p><p className="font-mono-num mt-2 text-[11px] text-[#c8d2de]">${c.priceIn} in / ${c.priceOut} out per 1M</p></div><div className="mt-3 flex items-center justify-between gap-2"><label className="flex items-center gap-1.5 text-[11px] text-[#aeb8c6]"><input type="checkbox" checked={selected.includes(c.id)} onChange={(e) => setSelected((v) => e.target.checked ? [...v, c.id] : v.filter((x) => x !== c.id))} /> Benchmark</label>{c.added ? <span className="flex items-center gap-1 text-xs text-[#6fb1ff]"><ShieldCheck className="h-3.5 w-3.5" /> Added</span> : <button disabled={busy === c.id} onClick={() => addCandidate(c.id)} className="btn-ghost rounded-lg px-3 py-2 text-xs">Add model</button>}</div></div>)}</div>
      </div>
      {bench && <div className="panel overflow-x-auto rounded-3xl p-5"><p className="label-tech flex items-center gap-1.5"><Zap className="h-3.5 w-3.5 text-[#6fb1ff]" /> Last benchmark · {new Date(bench.measuredAt).toLocaleString()}</p><table className="mt-3 w-full min-w-[620px] text-left text-xs"><thead className="text-[#8c96a5]"><tr><th className="py-2">Model</th><th>Route</th><th>p50 / p95</th><th>Schema</th><th>429</th><th>Cost</th></tr></thead><tbody>{bench.results.map((r) => <tr key={r.modelId} className="border-t border-white/10"><td className="py-2.5 font-mono-num">{r.modelId}{r.underlyingModels.length ? <div className="text-[10px] text-[#6fb1ff]">→ {r.underlyingModels.join(", ")}</div> : null}</td><td>{r.isFree ? "FREE" : "Paid"}</td><td>{r.p50Ms}/{r.p95Ms} ms</td><td>{r.schemaValid}/{r.runs}</td><td>{r.rate429}</td><td>${r.avgCostUsd}</td></tr>)}</tbody></table></div>}
    </div>
  );
}
