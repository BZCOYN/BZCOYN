import React from "react";
import { useCallback, useEffect, useState } from "react";
import { LogOut, OctagonX } from "lucide-react";
import type { AdminOverviewDTO } from "@contracts/bzcoyn";
import { apiFetch, ApiClientError } from "@/lib/api";
import { BrandLogo } from "@/components/BrandBits";
import OpenRouterAdminPanel from "@/components/OpenRouterAdminPanel";
import TargetRiskPanel from "@/components/TargetRiskPanel";

type Msg = { kind: "ok" | "err"; text: string };


function GoldStopCard() {
  const [min, setMin] = React.useState("25");
  const [max, setMax] = React.useState("70");
  const [msg, setMsg] = React.useState("");
  React.useEffect(() => { apiFetch<{ min: number; max: number }>("/api/admin/gold-stop").then((r) => { setMin(String(r.min)); setMax(String(r.max)); }).catch(() => undefined); }, []);
  return (
    <div className="panel rounded-3xl p-5">
      <p className="font-semibold">Gold stop loss</p>
      <p className="mt-1 text-xs text-[#9aa4b2]">Auto. Quiet candle uses the low number. A bigger candle steps up. It never goes past the high number. 25, 30, 50, 70 points.</p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="text-xs text-[#9aa4b2]">From<input className="input-dark mt-1 block w-24 font-mono-num" value={min} onChange={(e) => setMin(e.target.value.replace(/[^0-9]/g, ""))} /></label>
        <label className="text-xs text-[#9aa4b2]">Up to<input className="input-dark mt-1 block w-24 font-mono-num" value={max} onChange={(e) => setMax(e.target.value.replace(/[^0-9]/g, ""))} /></label>
        <button className="btn-ghost rounded-xl px-4 py-2 text-xs" onClick={async () => { await apiFetch("/api/admin/gold-stop", { method: "POST", body: JSON.stringify({ min: Number(min) || 25, max: Number(max) || 70 }) }); setMsg("Saved"); }}>Save</button>
        {msg && <span className="text-xs text-[#9ec8ff]">{msg}</span>}
      </div>
    </div>
  );
}

function AdminKeyEditor() {
  const [password, setPassword] = React.useState("");
  const [unlocked, setUnlocked] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [meta, setMeta] = React.useState<{ tickwireApiKeyLast4?: string | null; tickwireTradingKeyLast4?: string | null; fiveSocketKeyLast4?: string | null; tickwireAccountId?: string } | null>(null);
  const [form, setForm] = React.useState({ tickwireApiKey: "", tickwireTradingKey: "", tickwireAccountId: "", fiveSocketKey: "", fiveSocketAccountId: "" });
  async function openEditor() {
    setNote("");
    try {
      const r = await apiFetch<NonNullable<typeof meta>>("/api/desk/connection", { headers: { "x-admin-password": password } });
      setMeta(r);
      setUnlocked(true);
    } catch (e) {
      setUnlocked(false);
      setNote(e instanceof Error ? e.message : "Key editor is off.");
    }
  }
  if (!unlocked) {
    return (
      <div className="panel rounded-2xl p-4">
        <p className="font-semibold">Broker keys</p>
        <p className="mt-1 text-xs text-[#9aa4b2]">Keys normally come from Render environment variables. The manual editor stays off unless ADMIN_PASSWORD is set. Full keys are never shown again.</p>
        <input type="password" className="input-dark mt-3 font-mono-num" placeholder="ADMIN_PASSWORD" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="btn-ghost mt-2 rounded-xl px-3 py-2 text-xs" onClick={() => void openEditor()}>Open key editor</button>
        {note && <p className="mt-2 text-xs text-red-200">{note}</p>}
      </div>
    );
  }
  return (
    <div className="panel rounded-2xl p-4 text-xs text-[#9aa4b2]">
      <p className="font-semibold text-white">Broker keys</p>
      <p className="mt-1">Saved keys show only the last 4 characters.</p>
      <label className="mt-2 block">Tickwire API key {meta?.tickwireApiKeyLast4 ? `· saved …${meta.tickwireApiKeyLast4}` : ""}<input type="password" className="input-dark mt-1 font-mono-num" value={form.tickwireApiKey} onChange={(e) => setForm((f) => ({ ...f, tickwireApiKey: e.target.value }))} /></label>
      <label className="mt-2 block">Tickwire trading key {meta?.tickwireTradingKeyLast4 ? `· saved …${meta.tickwireTradingKeyLast4}` : ""}<input type="password" className="input-dark mt-1 font-mono-num" value={form.tickwireTradingKey} onChange={(e) => setForm((f) => ({ ...f, tickwireTradingKey: e.target.value }))} /></label>
      <label className="mt-2 block">Tickwire account ID<input className="input-dark mt-1 font-mono-num" value={form.tickwireAccountId} onChange={(e) => setForm((f) => ({ ...f, tickwireAccountId: e.target.value }))} /></label>
      <label className="mt-2 block">FiveSocket key {meta?.fiveSocketKeyLast4 ? `· saved …${meta.fiveSocketKeyLast4}` : ""}<input type="password" className="input-dark mt-1 font-mono-num" value={form.fiveSocketKey} onChange={(e) => setForm((f) => ({ ...f, fiveSocketKey: e.target.value }))} /></label>
      <div className="mt-3 flex gap-2">
        <button className="btn-ghost rounded-xl px-3 py-2" onClick={() => { void apiFetch<{ message: string }>("/api/desk/connection", { method: "POST", body: JSON.stringify({ ...form, adminPassword: password }) }).then((r) => setNote(r.message)).catch((e) => setNote(e instanceof Error ? e.message : "Save failed")); }}>Save</button>
        <button className="btn-ghost rounded-xl px-3 py-2" onClick={() => { void apiFetch<{ message: string }>("/api/desk/connection/test", { method: "POST", body: JSON.stringify({ ...form, adminPassword: password }) }).then((r) => setNote(r.message)).catch((e) => setNote(e instanceof Error ? e.message : "Test failed")); }}>Test</button>
      </div>
      {note && <p className="mt-2 text-white/80">{note}</p>}
    </div>
  );
}

function CoynStrategyCard() {
  const [mode, setMode] = React.useState("structure");
  const [note, setNote] = React.useState("");
  React.useEffect(() => { apiFetch<{ mode: string }>("/api/admin/coyn-strategy").then((r) => setMode(r.mode)).catch(() => undefined); }, []);
  return (
    <div className="panel mt-4 rounded-2xl p-4">
      <p className="font-semibold">Robot strategy</p>
      <p className="mt-1 text-xs text-[#9aa4b2]">Default is CP Structure. The five older tools stay in the code and can be switched back here. This switch is not on the main board.</p>
      <div className="mt-3 flex gap-2">
        <button className="btn-ghost rounded-xl px-3 py-2 text-xs" onClick={async () => { const r = await apiFetch<{ mode: string }>("/api/admin/coyn-strategy", { method: "POST", body: JSON.stringify({ mode: "structure" }) }); setMode(r.mode); setNote("CP Structure is on."); }}>Use CP Structure</button>
        <button className="btn-ghost rounded-xl px-3 py-2 text-xs" onClick={async () => { const r = await apiFetch<{ mode: string }>("/api/admin/coyn-strategy", { method: "POST", body: JSON.stringify({ mode: "five-tool" }) }); setMode(r.mode); setNote("Five-tool mode is on."); }}>Use five tools</button>
      </div>
      <p className="mt-2 text-xs text-[#9ec8ff]">Current: {mode}{note ? ` · ${note}` : ""}</p>
    </div>
  );
}

function SessionReport() {
  const [r, setR] = React.useState<{ timezone: string; sessionsNote: string; sourceNote?: string; bestPair: string | null; bestSession: string | null; bestHour: string | null; totalTrades: number; totalNet: number; overallWinRate: number; pairs: { pair: string; trades: number; net: number; winRate: number }[]; sessions: { session: string; trades: number; net: number; winRate: number }[]; hours: { hour: number; trades: number; net: number; winRate: number }[] } | null>(null);
  React.useEffect(() => { apiFetch<NonNullable<typeof r>>("/api/admin/session-report").then(setR).catch(() => setR(null)); }, []);
  if (!r) return null;
  return (
    <div className="panel mt-4 rounded-2xl p-4">
      <p className="text-[10px] uppercase tracking-[0.16em] text-[#6fb1ff]">Session report · {r.timezone}</p>
      <p className="mt-1 text-xs text-[#9aa4b2]">{r.sessionsNote}</p>
      {r.sourceNote && <p className="mt-1 text-xs text-[#9ec8ff]">{r.sourceNote}</p>}
      <p className="mt-2 text-sm text-white">Best pair: {r.bestPair || "—"} · Best session: {r.bestSession || "—"} · Best hour: {r.bestHour || "—"}</p>
      <p className="mt-1 text-xs text-[#9aa4b2]">Today: {r.totalTrades} trades · Net {r.totalNet} · Win rate {r.overallWinRate}%</p>
      <div className="mt-2 grid gap-1 text-xs text-[#9aa4b2]">
        {r.pairs.map((p) => <p key={p.pair}>{p.pair}: {p.trades} trades · {p.net} · {p.winRate}% wins</p>)}
        {r.sessions.map((s) => <p key={s.session}>{s.session}: {s.trades} trades · {s.net} · {s.winRate}% wins</p>)}
        {r.hours.slice(0, 6).map((h) => <p key={h.hour}>{String(h.hour).padStart(2, "0")}:00: {h.trades} trades · {h.net} · {h.winRate}% wins</p>)}
      </div>
    </div>
  );
}

export default function Admin() {
  const [auth, setAuth] = useState<"loading" | "gate" | "in">("loading"), [codeOk, setCodeOk] = useState(true), [code, setCode] = useState("");
  const [ov, setOv] = useState<AdminOverviewDTO | null>(null), [tab, setTab] = useState<"models" | "trading" | "connections" | "members" | "audit">("models"), [msg, setMsg] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false), [liveConfirm, setLiveConfirm] = useState(""), [results, setResults] = useState<Record<string, string>>({});
  useEffect(() => { apiFetch<{ authenticated: boolean; accessCodeConfigured: boolean }>("/api/admin/session").then((r) => { setCodeOk(r.accessCodeConfigured); setAuth(r.authenticated ? "in" : "gate"); }).catch(() => setAuth("gate")); }, []);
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
      <nav className="mt-5 flex gap-2 overflow-x-auto pb-2">{(["models", "trading", "connections", "members", "audit"] as const).map((t) => <button key={t} onClick={() => setTab(t)} className={`shrink-0 rounded-xl px-4 py-3 text-xs font-semibold capitalize ${tab === t ? "btn-primary" : "btn-ghost"}`}>{t === "trading" ? "Trading settings" : t}</button>)}</nav>
      {msg && <div className={`mt-2 rounded-xl border p-3 text-xs ${msg.kind === "ok" ? "border-[#1E7BFF]/35 text-[#b9d8ff]" : "border-red-500/35 text-red-200"}`}>{msg.text}</div>}
      {tab === "models" && <div className="mt-4 space-y-5"><OpenRouterAdminPanel overview={ov} reload={reload} setMsg={setMsg} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[["Grok", "Lead", "Structure, entries and news. Preferred lead."], ["Claude", "Risk", "Risk filter. Blocks weak or late setups."], ["ChatGPT", "Structure", "Technical structure and breakouts."], ["Gemini", "Confirm", "Optional confirmation only. Not required."]].map(([name, role, blurb]) => <div key={name} className="panel rounded-2xl p-4"><p className="text-[10px] uppercase tracking-[0.16em] text-[#6fb1ff]">{role}</p><p className="font-display mt-1 text-base font-semibold">{name}</p><p className="mt-1 text-xs leading-relaxed text-[#9aa4b2]">{blurb}</p></div>)}</div>
        <div><h2 className="font-display text-lg font-semibold">Active verified models</h2><p className="text-xs text-[#8c96a5]">Turn a model on, then set Lead or Check. The robot still decides with local rules. AI is asked only when a real setup is already there. Grok is the preferred lead.</p></div>
        <div className="grid gap-3 md:grid-cols-2">{ov.models.map((m) => <div key={m.id} className="panel rounded-2xl p-4"><p className="font-mono-num break-all text-xs font-semibold">{m.modelId}</p><p className="mt-1 text-xs text-[#8c96a5]">{m.provider} · ${m.priceIn}/${m.priceOut} per 1M {m.isPrimary ? "· Primary" : ""}{m.isReviewer ? "· Reviewer" : ""}</p><div className="mt-3 flex flex-wrap gap-2"><button onClick={() => modelAction(m.id, { enabled: !m.enabled })} className="btn-ghost rounded-lg px-3 py-2 text-xs">{m.enabled ? "Disable" : "Enable"}</button><button onClick={() => modelAction(m.id, { isPrimary: true, enabled: true })} className="btn-ghost rounded-lg px-3 py-2 text-xs">Set Primary</button><button onClick={() => modelAction(m.id, { isReviewer: true, enabled: true })} className="btn-ghost rounded-lg px-3 py-2 text-xs">Set Reviewer</button><button onClick={async () => { const r = await apiFetch<{ message: string }>("/api/admin/models/test", { method: "POST", body: JSON.stringify({ id: m.id }) }); setResults((x) => ({ ...x, [m.id]: r.message })); await reload(); }} className="btn-ghost rounded-lg px-3 py-2 text-xs text-[#6fb1ff]">Test</button></div>{results[m.id] && <p className="mt-2 text-xs text-[#9ec8ff]">{results[m.id]}</p>}</div>)}</div>
        {ov.unavailableConfigured.length > 0 && <div className="panel rounded-2xl p-4 text-xs text-[#9aa4b2]"><p className="font-semibold text-white/80">Configured models not currently verified active</p>{ov.unavailableConfigured.map((u) => <p key={u.provider + u.modelId} className="mt-1 font-mono-num">{u.modelId}: {u.reason}</p>)}</div>}
      </div>}
      
        <div className="panel mt-4 rounded-2xl p-4"><p className="text-[10px] uppercase tracking-[0.16em] text-[#6fb1ff]">Desk mode</p><p className="font-display mt-1 text-base font-semibold">HFT</p><p className="mt-1 text-xs leading-relaxed text-[#9aa4b2]">The main desk is locked to HFT. Scalping stays here if you ever need it. Clients do not see this switch.</p></div>
{tab === "trading" && <><GoldStopCard /><SessionReport /><CoynStrategyCard /></>}
      {tab === "trading" && <div className="mt-4 space-y-5"><TargetRiskPanel overview={ov} reload={reload} setMsg={setMsg} /><div className="panel rounded-3xl p-5"><p className="font-semibold">Live trading switch: {ov.settings.liveTradingEnabled ? "ON" : "OFF (default)"}</p><p className="mt-1 text-xs text-[#9aa4b2]">Unknown account environment is treated as live. Demo verification still obeys all risk gates.</p><div className="mt-3 flex flex-wrap gap-2"><input className="input-dark max-w-xs font-mono-num" placeholder="Type ENABLE LIVE TRADING" value={liveConfirm} onChange={(e) => setLiveConfirm(e.target.value)} /><button onClick={async () => { await apiFetch("/api/admin/settings", { method: "POST", body: JSON.stringify({ liveTradingEnabled: !ov.settings.liveTradingEnabled, confirmText: liveConfirm }) }); setLiveConfirm(""); await reload(); }} className="btn-ghost rounded-xl px-4 text-xs">{ov.settings.liveTradingEnabled ? "Turn live OFF" : "Confirm & turn live ON"}</button></div></div></div>}
      {tab === "connections" && <div className="mt-4 space-y-4"><div className="grid gap-3 sm:grid-cols-2">{connTargets.map((t) => <div key={t} className="panel rounded-2xl p-4"><div className="flex items-center justify-between"><span className="font-mono-num text-xs uppercase">{t}</span><button onClick={async () => { const r = await apiFetch<{ message: string; ok: boolean }>("/api/admin/connections/test", { method: "POST", body: JSON.stringify({ target: t }) }); setResults((x) => ({ ...x, [t]: r.message })); }} className="btn-ghost rounded-xl px-3 py-2 text-xs">Test</button></div>{results[t] && <p className="mt-2 text-xs text-[#9ec8ff]">{results[t]}</p>}</div>)}</div><AdminKeyEditor /></div>}
      {tab === "members" && <div className="panel mt-4 rounded-3xl p-6"><p className="font-display text-lg font-semibold">Members</p><p className="mt-2 text-sm text-[#9aa4b2]">Coming soon. Sign-up stays off until the robot itself is solid. Only you can use it for now.</p></div>}
      {tab === "audit" && <div className="panel mt-4 rounded-2xl p-4 text-xs">{ov.audit.map((a) => <p key={a.id} className="border-b border-white/5 py-2 font-mono-num"><span className="text-[#6fb1ff]">{a.action}</span> · {a.detail}</p>)}</div>}
    </div></div>
  );
}
