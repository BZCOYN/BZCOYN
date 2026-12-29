import { useCallback, useEffect, useState } from "react";
import { LogOut, OctagonX } from "lucide-react";
import type { AdminOverviewDTO } from "@contracts/bzcoyn";
import { apiFetch, ApiClientError } from "@/lib/api";
import { BrandLogo } from "@/components/BrandBits";
import OpenRouterAdminPanel from "@/components/OpenRouterAdminPanel";
import TargetRiskPanel from "@/components/TargetRiskPanel";

type Msg = { kind: "ok" | "err"; text: string };
const TV: Record<string, string> = { XAUUSD: "OANDA:XAUUSD", BTCUSD: "BINANCE:BTCUSDT" };
const TFS = [["D", "Daily"], ["240", "4H"], ["60", "1H"], ["15", "15m"], ["5", "5m"], ["1", "1m"]] as const;

function LivePane({ base, tf }: { base: "XAUUSD" | "BTCUSD"; tf: string }) {
  const symbol = TV[base];
  const src = `https://s.tradingview.com/widgetembed/?frameElementId=tv-${base}&symbol=${encodeURIComponent(symbol)}&interval=${tf}&hidesidetoolbar=1&symboledit=0&saveimage=0&toolbarbg=0b0f14&studies=[]&theme=dark&style=1&timezone=Africa%2FJohannesburg&withdateranges=0&hideideas=1&locale=en&utm_source=bzcoyn`;
  const label = TFS.find((x) => x[0] === tf)?.[1] ?? tf;
  return (
    <div className="overflow-hidden rounded-2xl border border-white/10 bg-black">
      <div className="flex items-center justify-between px-3 py-2 text-xs">
        <span className="font-semibold text-white">{base}</span>
        <span className="font-mono-num text-[#6fb1ff]">{label}</span>
      </div>
      <iframe key={`${symbol}-${tf}`} title={`${base} ${label}`} src={src} className="h-[42vh] w-full" allow="fullscreen" />
    </div>
  );
}

function AdminChart() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setStep((s) => (s + 1) % TFS.length), 20000);
    return () => window.clearInterval(id);
  }, []);
  const tf = TFS[step][0];
  return (
    <div className="panel mt-4 rounded-3xl p-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="font-display text-lg font-semibold">Live market</p>
          <p className="mt-1 text-xs text-[#9aa4b2]">Admin only. Gold and Bitcoin together. Timeframes move on their own, daily first, then down to 1m.</p>
        </div>
        <span className="font-mono-num text-xs text-[#6fb1ff]">{TFS[step][1]}</span>
      </div>
      <div className="mt-3 space-y-3">
        <LivePane base="XAUUSD" tf={tf} />
        <LivePane base="BTCUSD" tf={tf} />
      </div>
    </div>
  );
}


function Restrictions() {
  const [r, setR] = useState<{ dailyTradeLimit: boolean; dailyLossStop: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { apiFetch<{ dailyTradeLimit: boolean; dailyLossStop: boolean }>("/api/admin/restrictions").then(setR).catch((e) => setErr(e instanceof Error ? e.message : "Could not load")); }, []);
  async function toggle(key: "dailyTradeLimit" | "dailyLossStop") {
    if (!r) return;
    const next = { ...r, [key]: !r[key] };
    setR(next);
    try { setR(await apiFetch("/api/admin/restrictions", { method: "POST", body: JSON.stringify(next) })); setErr(null); }
    catch (e) { setErr(e instanceof Error ? e.message : "Save failed"); }
  }
  const row = (key: "dailyTradeLimit" | "dailyLossStop", label: string, detail: string) => (
    <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 px-4 py-3">
      <div><p className="text-sm font-semibold">{label}</p><p className="mt-0.5 text-xs text-[#9aa4b2]">{detail}</p></div>
      <button type="button" disabled={!r} onClick={() => void toggle(key)} className={`rounded-xl px-4 py-2 text-xs font-bold ${r?.[key] ? "btn-danger" : "btn-primary"}`}>{r ? (r[key] ? "ON" : "OFF") : "…"}</button>
    </div>
  );
  return (
    <div className="panel rounded-3xl p-5">
      <p className="font-semibold">Restrictions</p>
      <p className="mt-1 text-xs text-[#9aa4b2]">Off means the robot ignores that stop. Open orders stay capped at 5.</p>
      <div className="mt-3 space-y-2">
        {row("dailyTradeLimit", "Daily trade limit", "Stops new trades after the daily count. Off by default.")}
        {row("dailyLossStop", "Daily loss stop", "Stops the robot after a daily loss percent. Off by default.")}
      </div>
      {err && <p className="mt-2 text-xs text-red-200">{err}</p>}
    </div>
  );
}
export default function Admin() {
  const [auth, setAuth] = useState<"loading" | "gate" | "in">("loading"), [codeOk, setCodeOk] = useState(true), [code, setCode] = useState("");
  const [ov, setOv] = useState<AdminOverviewDTO | null>(null), [tab, setTab] = useState<"models" | "trading" | "chart" | "connections" | "members" | "audit">("models"), [msg, setMsg] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false), [liveConfirm, setLiveConfirm] = useState(""), [results, setResults] = useState<Record<string, string>>({});
  useEffect(() => { apiFetch<{ authenticated: boolean; accessCodeConfigured: boolean }>("/api/admin/session").then((r) => { setCodeOk(r.accessCodeConfigured); setAuth(r.authenticated ? "in" : "gate"); }).catch((e) => { setAuth("gate"); setMsg({ kind: "err", text: e instanceof Error ? e.message : "Could not reach admin" }); }); }, []);
  const reload = useCallback(async () => {
    try { const o = await apiFetch<AdminOverviewDTO>("/api/admin/overview"); setOv(o); }
    catch (e) { if (e instanceof ApiClientError && e.status === 401) setAuth("gate"); setMsg({ kind: "err", text: e instanceof Error ? e.message : "Could not load admin" }); }
  }, []);
  useEffect(() => { if (auth === "in") { reload(); const t = setInterval(reload, 25_000); return () => clearInterval(t); } }, [auth, reload]);
  async function unlock(e: React.FormEvent) { e.preventDefault(); setBusy(true); try { await apiFetch("/api/admin/unlock", { method: "POST", body: JSON.stringify({ code }) }); setCode(""); setAuth("in"); } catch (err) { setMsg({ kind: "err", text: err instanceof Error ? err.message : "Login failed" }); } finally { setBusy(false); } }
  async function estop() { if (!ov) return; setBusy(true); try { const r = await apiFetch<{ message: string }>("/api/admin/emergency-stop", { method: "POST", body: JSON.stringify({ action: ov.settings.emergencyStop ? "release" : "engage", closePositions: true }) }); setMsg({ kind: "ok", text: r.message }); await reload(); } catch (e) { setMsg({ kind: "err", text: e instanceof Error ? e.message : "Emergency action failed" }); } finally { setBusy(false); } }
  if (auth === "loading") return <div className="shell-grid flex min-h-100dvh items-center justify-center text-sm text-[#9aa4b2]">Checking owner session…</div>;
  if (auth === "gate" || !ov) return (
    <div className="shell-grid flex min-h-100dvh items-center justify-center p-4"><form onSubmit={unlock} className="panel panel-blue w-full max-w-md rounded-3xl p-6">
      <BrandLogo showTag /><p className="label-tech mt-6 text-[#6fb1ff]">OWNER ONLY · /admin</p><h1 className="font-display mt-1 text-2xl font-semibold">Admin access code</h1>
      <p className="mt-2 text-xs leading-relaxed text-[#9aa4b2]">Checked on the server with attempt limits. No public sign-up or admin link.{!codeOk ? " ADMIN_ACCESS_CODE is not set on the server." : ""}</p>
      {msg?.kind === "err" && <p role="alert" className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">{msg.text}</p>}
      <input type="password" className="input-dark mt-4 font-mono-num" placeholder="Owner access code" value={code} onChange={(e) => setCode(e.target.value)} />
      <button disabled={busy || !code} className="btn-primary mt-4 min-h-12 w-full rounded-xl text-sm font-semibold">Unlock Admin</button>
    </form></div>
  );
  const connTargets = ["fxapis", "database", "openrouter", "openai", "gemini", "supabase"];
  async function modelAction(id: string, body: Record<string, unknown>) { try { await apiFetch(`/api/admin/models/${id}`, { method: "PATCH", body: JSON.stringify(body) }); await reload(); } catch (e) { setMsg({ kind: "err", text: e instanceof Error ? e.message : "Model update failed" }); } }
  return (
    <div className="shell-grid min-h-100dvh px-4 py-5 sm:px-8"><div className="mx-auto max-w-6xl">
      <header className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-3"><BrandLogo showTag /><span className="rounded-lg border border-[#1E7BFF]/40 px-2.5 py-1 text-[10px] font-mono-num text-[#6fb1ff]">OWNER ADMIN</span></div>
        <div className="flex gap-2"><button disabled={busy} onClick={estop} className={`flex min-h-11 items-center gap-2 rounded-xl px-4 text-xs font-bold ${ov.settings.emergencyStop ? "btn-primary" : "btn-danger"}`}><OctagonX className="h-4 w-4" />{ov.settings.emergencyStop ? "Release emergency stop" : "Emergency stop"}</button><button onClick={async () => { await apiFetch("/api/admin/logout", { method: "POST", body: "{}" }); setAuth("gate"); }} className="btn-ghost flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-xs"><LogOut className="h-3.5 w-3.5" />Lock</button></div>
      </header>
      <nav className="mt-5 flex gap-2 overflow-x-auto pb-2">{(["models", "trading", "chart", "connections", "members", "audit"] as const).map((t) => <button key={t} onClick={() => setTab(t)} className={`shrink-0 rounded-xl px-4 py-3 text-xs font-semibold capitalize ${tab === t ? "btn-primary" : "btn-ghost"}`}>{t === "trading" ? "Trading settings" : t === "chart" ? "Live chart" : t}</button>)}</nav>
      {msg && <div className={`mt-2 rounded-xl border p-3 text-xs ${msg.kind === "ok" ? "border-[#1E7BFF]/35 text-[#b9d8ff]" : "border-red-500/35 text-red-200"}`}>{msg.text}</div>}
      {tab === "models" && <div className="mt-4 space-y-5"><OpenRouterAdminPanel overview={ov} reload={reload} setMsg={setMsg} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[["Grok", "Lead", "Structure, entries and news. Preferred lead."], ["Claude", "Risk", "Risk filter. Blocks weak or late setups."], ["ChatGPT", "Structure", "Technical structure and breakouts."], ["Gemini", "Confirm", "Optional confirmation only. Not required."]].map(([name, role, blurb]) => <div key={name} className="panel rounded-2xl p-4"><p className="text-[10px] uppercase tracking-[0.16em] text-[#6fb1ff]">{role}</p><p className="font-display mt-1 text-base font-semibold">{name}</p><p className="mt-1 text-xs leading-relaxed text-[#9aa4b2]">{blurb}</p></div>)}</div>
        <div><h2 className="font-display text-lg font-semibold">Active verified models</h2><p className="text-xs text-[#8c96a5]">Turn a model on, then set Lead or Check. The robot still decides with local rules. AI is asked only when a real setup is already there. Grok is the preferred lead.</p></div>
        <div className="grid gap-3 md:grid-cols-2">{ov.models.map((m) => <div key={m.id} className="panel rounded-2xl p-4"><p className="font-mono-num break-all text-xs font-semibold">{m.modelId}</p><p className="mt-1 text-xs text-[#8c96a5]">{m.provider} · ${m.priceIn}/${m.priceOut} per 1M {m.isPrimary ? "· Primary" : ""}{m.isReviewer ? " · Reviewer" : ""}</p><div className="mt-3 flex flex-wrap gap-2"><button onClick={() => modelAction(m.id, { enabled: !m.enabled })} className="btn-ghost rounded-lg px-3 py-2 text-xs">{m.enabled ? "Disable" : "Enable"}</button><button onClick={() => modelAction(m.id, { isPrimary: true, enabled: true })} className="btn-ghost rounded-lg px-3 py-2 text-xs">Set Primary</button><button onClick={() => modelAction(m.id, { isReviewer: true, enabled: true })} className="btn-ghost rounded-lg px-3 py-2 text-xs">Set Reviewer</button><button onClick={async () => { const r = await apiFetch<{ message: string }>("/api/admin/models/test", { method: "POST", body: JSON.stringify({ id: m.id }) }); setResults((x) => ({ ...x, [m.id]: r.message })); await reload(); }} className="btn-ghost rounded-lg px-3 py-2 text-xs text-[#6fb1ff]">Test</button></div>{results[m.id] && <p className="mt-2 text-xs text-[#9ec8ff]">{results[m.id]}</p>}</div>)}</div>
        {ov.unavailableConfigured.length > 0 && <div className="panel rounded-2xl p-4 text-xs text-[#9aa4b2]"><p className="font-semibold text-white/80">Configured models not currently verified active</p>{ov.unavailableConfigured.map((u) => <p key={u.provider + u.modelId} className="mt-1 font-mono-num">{u.modelId}: {u.reason}</p>)}</div>}
      </div>}
      {tab === "trading" && <div className="mt-4 space-y-5"><Restrictions /><TargetRiskPanel overview={ov} reload={reload} setMsg={setMsg} /><div className="panel rounded-3xl p-5"><p className="font-semibold">Live trading switch: {ov.settings.liveTradingEnabled ? "ON" : "OFF (default)"}</p><p className="mt-1 text-xs text-[#9aa4b2]">Unknown account environment is treated as live. Demo verification still obeys all risk gates.</p><div className="mt-3 flex flex-wrap gap-2"><input className="input-dark max-w-xs font-mono-num" placeholder="Type ENABLE LIVE TRADING" value={liveConfirm} onChange={(e) => setLiveConfirm(e.target.value)} /><button onClick={async () => { await apiFetch("/api/admin/settings", { method: "POST", body: JSON.stringify({ liveTradingEnabled: !ov.settings.liveTradingEnabled, confirmText: liveConfirm }) }); setLiveConfirm(""); await reload(); }} className="btn-ghost rounded-xl px-4 text-xs">{ov.settings.liveTradingEnabled ? "Turn live OFF" : "Confirm & turn live ON"}</button></div></div></div>}
      {tab === "chart" && <AdminChart />}
      {tab === "connections" && <div className="mt-4 grid gap-3 sm:grid-cols-2">{connTargets.map((t) => <div key={t} className="panel rounded-2xl p-4"><div className="flex items-center justify-between"><span className="font-mono-num text-xs uppercase">{t}</span><button onClick={async () => { const r = await apiFetch<{ message: string; ok: boolean }>("/api/admin/connections/test", { method: "POST", body: JSON.stringify({ target: t }) }); setResults((x) => ({ ...x, [t]: r.message })); }} className="btn-ghost rounded-xl px-3 py-2 text-xs">Test</button></div>{results[t] && <p className="mt-2 text-xs text-[#9ec8ff]">{results[t]}</p>}</div>)}</div>}
      {tab === "members" && <div className="panel mt-4 rounded-3xl p-6"><p className="font-display text-lg font-semibold">Members</p><p className="mt-2 text-sm text-[#9aa4b2]">Coming soon. Sign-up stays off until the robot itself is solid. Only you can use it for now.</p></div>}
      {tab === "audit" && <div className="panel mt-4 rounded-2xl p-4 text-xs">{ov.audit.map((a) => <p key={a.id} className="border-b border-white/5 py-2 font-mono-num"><span className="text-[#6fb1ff]">{a.action}</span> · {a.detail}</p>)}</div>}
    </div></div>
  );
}
