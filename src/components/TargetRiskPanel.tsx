import { useEffect, useState } from "react";
import { LockKeyhole, Target, TrendingUp } from "lucide-react";
import type { AdminOverviewDTO, SettingsDTO } from "@contracts/bzcoyn";
import { apiFetch } from "@/lib/api";

export default function TargetRiskPanel({ overview, reload, setMsg }: { overview: AdminOverviewDTO; reload: () => Promise<unknown>; setMsg: (m: { kind: "ok" | "err"; text: string }) => void }) {
  const [f, setF] = useState<SettingsDTO>(overview.settings), [busy, setBusy] = useState(false), [memberId, setMemberId] = useState(""), [confirm, setConfirm] = useState("");
  useEffect(() => setF(overview.settings), [overview.settings]);
  const set = <K extends keyof SettingsDTO>(k: K, v: SettingsDTO[K]) => setF((p) => ({ ...p, [k]: v }));
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try { await apiFetch("/api/admin/settings", { method: "POST", body: JSON.stringify({ dailyTarget: f.dailyTarget, targetCurrency: f.targetCurrency, dailyMaxLossAmount: f.dailyMaxLossAmount, lockClosePositions: f.lockClosePositions, pyramidEnabled: f.pyramidEnabled, pyramidMinProfitBuffer: f.pyramidMinProfitBuffer, maxMarginUsagePct: f.maxMarginUsagePct, minFreeMarginPct: f.minFreeMarginPct, maxBasketRiskPct: f.maxBasketRiskPct, maxPositions: Number(f.maxPositions), maxPerSymbol: Number(f.maxPerSymbol), maxLotSize: f.maxLotSize, symbols: f.symbols }) }); setMsg({ kind: "ok", text: "Target, lock, pyramid and margin rules saved." }); await reload(); }
    catch (err) { setMsg({ kind: "err", text: err instanceof Error ? err.message : "Save failed" }); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-4">
      <form onSubmit={save} className="panel panel-blue space-y-5 rounded-3xl p-5">
        <div><p className="label-tech flex items-center gap-1.5 text-[#6fb1ff]"><Target className="h-3.5 w-3.5" /> Daily target · Africa/Johannesburg</p><h3 className="font-display mt-1 text-lg font-semibold">Custom target. Unbounded input.</h3><p className="mt-1 text-xs text-[#9aa4b2]">Any positive amount. ZAR 500–1,000 is an example only. Lot and leverage never auto-increase to chase it.</p></div>
        <div className="grid gap-4 sm:grid-cols-3"><div><label className="label-tech mb-1.5 block">Daily net profit target</label><input className="input-dark font-mono-num" inputMode="decimal" value={f.dailyTarget} onChange={(e) => set("dailyTarget", e.target.value)} /></div><div><label className="label-tech mb-1.5 block">Target currency (blank = detected)</label><input className="input-dark font-mono-num uppercase" maxLength={3} placeholder="Broker currency" value={f.targetCurrency} onChange={(e) => set("targetCurrency", e.target.value.toUpperCase())} /></div><div><label className="label-tech mb-1.5 block">Daily max loss amount (optional)</label><input className="input-dark font-mono-num" value={f.dailyMaxLossAmount} onChange={(e) => set("dailyMaxLossAmount", e.target.value)} /></div></div>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={f.lockClosePositions} onChange={(e) => set("lockClosePositions", e.target.checked)} /> On lock, also close robot-managed positions (OFF keeps SL/TP and exit rules)</label>
        <div className="border-t border-white/10 pt-4"><p className="label-tech flex items-center gap-1.5"><TrendingUp className="h-3.5 w-3.5 text-[#6fb1ff]" /> Profit-only pyramiding &amp; exposure</p><p className="mt-1 text-xs text-[#8c96a5]">Add only above cost-adjusted profit buffer with a fresh signal. Never full margin.</p></div>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={f.pyramidEnabled} onChange={(e) => set("pyramidEnabled", e.target.checked)} /> Enable profit-only add-ons</label>
          <div><label className="label-tech mb-1.5 block">Profit buffer</label><input className="input-dark font-mono-num" value={f.pyramidMinProfitBuffer} onChange={(e) => set("pyramidMinProfitBuffer", e.target.value)} /></div>
          <div><label className="label-tech mb-1.5 block">Max positions / per symbol</label><div className="flex gap-2"><input className="input-dark w-1/2 font-mono-num" type="number" min={1} max={50} value={f.maxPositions} onChange={(e) => set("maxPositions", Number(e.target.value))} /><input className="input-dark w-1/2 font-mono-num" type="number" min={1} max={10} value={f.maxPerSymbol} onChange={(e) => set("maxPerSymbol", Number(e.target.value))} /></div></div>
          <div><label className="label-tech mb-1.5 block">Hard max lot</label><input className="input-dark font-mono-num" value={f.maxLotSize} onChange={(e) => set("maxLotSize", e.target.value)} /></div>
          <div><label className="label-tech mb-1.5 block">Max margin (%)</label><input className="input-dark font-mono-num" value={f.maxMarginUsagePct} onChange={(e) => set("maxMarginUsagePct", e.target.value)} /></div>
          <div><label className="label-tech mb-1.5 block">Min free margin (%)</label><input className="input-dark font-mono-num" value={f.minFreeMarginPct} onChange={(e) => set("minFreeMarginPct", e.target.value)} /></div>
          <div><label className="label-tech mb-1.5 block">Max basket SL risk (%)</label><input className="input-dark font-mono-num" value={f.maxBasketRiskPct} onChange={(e) => set("maxBasketRiskPct", e.target.value)} /></div>
        </div>
        <button disabled={busy} className="btn-primary min-h-11 rounded-xl px-5 text-xs font-bold">{busy ? "Saving…" : "Save target & risk rules"}</button>
      </form>
      <div className="panel rounded-3xl p-5"><p className="label-tech flex items-center gap-1.5"><LockKeyhole className="h-3.5 w-3.5" /> Manual lock override (audit logged)</p><p className="mt-1 text-xs text-[#9aa4b2]">Expires at next Africa/Johannesburg day. AI cannot unlock.</p>
        <form onSubmit={async (e) => { e.preventDefault(); try { await apiFetch("/api/admin/daily-lock/unlock", { method: "POST", body: JSON.stringify({ accountId: memberId, currency: overview.members.find((m) => m.fxAccountId === memberId)?.currency || undefined, confirmText: confirm }) }); setMsg({ kind: "ok", text: "Manual override recorded." }); setConfirm(""); await reload(); } catch (err) { setMsg({ kind: "err", text: err instanceof Error ? err.message : "Unlock failed" }); } }} className="mt-3 flex flex-wrap items-end gap-3"><select className="input-dark min-w-56 font-mono-num" value={memberId} onChange={(e) => setMemberId(e.target.value)}><option value="">Select account…</option>{overview.members.map((m) => <option key={m.fxAccountId} value={m.fxAccountId}>{m.login} · {m.server}</option>)}</select><input className="input-dark font-mono-num" placeholder="Type UNLOCK TODAY" value={confirm} onChange={(e) => setConfirm(e.target.value)} /><button className="btn-ghost min-h-12 rounded-xl px-4 text-xs">Apply override</button></form>
      </div>
    </div>
  );
}
