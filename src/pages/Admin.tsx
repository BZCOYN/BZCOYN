import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Cpu, Database, KeyRound, LogOut, OctagonX, Plug, Plus, RefreshCw, Shield, Trash2, Users } from "lucide-react";
import type {
  AdminOverviewDTO, ConnectionTestResult, ModelAdminDTO, Provider, SettingsDTO,
} from "@contracts/bzcoyn";
import { ApiClientError, apiFetch } from "@/lib/api";
import { BrandLogo, Modal, ProviderLogo } from "@/components/BrandBits";

const PRICE_PRESETS: Record<string, { in: string; out: string }> = {
  "gpt-6-luna": { in: "0.10", out: "0.50" },
  "gemini-4-hydrogen": { in: "1.50", out: "7.50" },
  "gpt-6.2-sol": { in: "2", out: "10" },
};

export default function Admin() {
  const [authState, setAuthState] = useState<"loading" | "gate" | "in">("loading");
  const [codeConfigured, setCodeConfigured] = useState(true);
  const [code, setCode] = useState("");
  const [gateErr, setGateErr] = useState<string | null>(null);
  const [lockSec, setLockSec] = useState(0);
  const [unlocking, setUnlocking] = useState(false);

  const [overview, setOverview] = useState<AdminOverviewDTO | null>(null);
  const [tab, setTab] = useState<"models" | "trading" | "connections" | "members" | "audit">("models");
  const [globalMsg, setGlobalMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [estopOpen, setEstopOpen] = useState(false);
  const [estopClose, setEstopClose] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch<{ authenticated: boolean; accessCodeConfigured: boolean }>("/api/admin/session")
      .then((r) => { setCodeConfigured(r.accessCodeConfigured); setAuthState(r.authenticated ? "in" : "gate"); })
      .catch(() => setAuthState("gate"));
  }, []);

  useEffect(() => {
    if (lockSec <= 0) return;
    const t = setInterval(() => setLockSec((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [lockSec]);

  const loadOverview = useCallback(async () => {
    try {
      const o = await apiFetch<AdminOverviewDTO>("/api/admin/overview");
      setOverview(o);
      return o;
    } catch (e) {
      if (e instanceof ApiClientError && e.status === 401) setAuthState("gate");
      setGlobalMsg({ kind: "err", text: e instanceof Error ? e.message : "Could not load admin data." });
      return null;
    }
  }, []);

  useEffect(() => {
    if (authState !== "in") return;
    loadOverview();
    const t = setInterval(() => { loadOverview(); }, 25_000);
    return () => clearInterval(t);
  }, [authState, loadOverview]);

  async function unlock(e: React.FormEvent) {
    e.preventDefault();
    if (!code || unlocking || lockSec > 0) return;
    setUnlocking(true); setGateErr(null);
    try {
      await apiFetch("/api/admin/unlock", { method: "POST", body: JSON.stringify({ code }) });
      setCode("");
      setAuthState("in");
    } catch (err) {
      setCode("");
      if (err instanceof ApiClientError) {
        setGateErr(err.message);
        if (err.retryAfterSec) setLockSec(err.retryAfterSec);
        else if (err.status === 429) setLockSec(Number(err.payload?.retryAfterSec || 900));
      } else setGateErr("Could not reach server.");
    } finally { setUnlocking(false); }
  }

  async function logout() {
    await apiFetch("/api/admin/logout", { method: "POST", body: "{}" }).catch(() => undefined);
    setOverview(null);
    setAuthState("gate");
  }

  async function doEmergency(action: "engage" | "release") {
    setBusy(true);
    try {
      const r = await apiFetch<{ message: string; outcomes?: unknown[] }>("/api/admin/emergency-stop", {
        method: "POST", body: JSON.stringify({ action, closePositions: estopClose }),
      });
      let extra = "";
      if (action === "engage" && r.outcomes?.length) extra = ` Account close outcomes: ${JSON.stringify(r.outcomes)}`;
      setGlobalMsg({ kind: action === "engage" ? "err" : "ok", text: r.message + extra });
      setEstopOpen(false);
      await loadOverview();
    } catch (e) {
      setGlobalMsg({ kind: "err", text: e instanceof Error ? e.message : "Emergency stop request failed — press again." });
    } finally { setBusy(false); }
  }

  if (authState === "loading") {
    return <div className="shell-grid flex min-h-100dvh items-center justify-center text-sm text-[#8c96a5]"><span className="spinner mr-3" /> Checking owner session…</div>;
  }

  if (authState === "gate") {
    return (
      <div className="shell-grid flex min-h-100dvh items-center justify-center px-4 py-10">
        <div className="panel panel-blue w-full max-w-md rounded-3xl p-6 sm:p-8">
          <BrandLogo showTag />
          <div className="mt-8 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#1E7BFF]/40 bg-[#1E7BFF]/10"><KeyRound className="h-5 w-5 text-[#4b98ff]" /></div>
            <div>
              <p className="label-tech">Owner only · /admin</p>
              <h1 className="font-display text-xl font-semibold">Admin access code</h1>
            </div>
          </div>
          <p className="mt-4 text-xs leading-relaxed text-[#8c96a5]">
            Protected by server-side access code with attempt limits. There is no public sign-up or admin link.
          </p>
          <form onSubmit={unlock} className="mt-6 space-y-4">
            <label htmlFor="admin-code" className="label-tech block">Access code</label>
            <input
              id="admin-code" type="password" autoComplete="off" className="input-dark font-mono-num"
              value={code} onChange={(e) => setCode(e.target.value)} disabled={unlocking || lockSec > 0}
              placeholder="Owner access code"
            />
            {gateErr && <div role="alert" className="rounded-xl border border-[#ff4d5e]/40 bg-[#ff4d5e]/10 p-3 text-xs text-[#ffb3ba]">{gateErr}</div>}
            {lockSec > 0 && <p className="font-mono-num text-xs text-[#ff9aa4]">Locked for {lockSec}s</p>}
            <button type="submit" disabled={!code || unlocking || lockSec > 0} className="btn-primary min-h-12 w-full rounded-xl text-sm">
              {unlocking ? "Checking on server…" : "Unlock Admin"}
            </button>
          </form>
          {!codeConfigured && (
            <div className="mt-5 rounded-2xl border border-[#1E7BFF]/30 bg-[#1E7BFF]/8 p-4 text-xs leading-relaxed text-[#cfe3ff]">
              <strong>Server setup needed:</strong> <code className="font-mono-num">ADMIN_ACCESS_CODE</code> is not set in this environment's secrets yet. Add it (and <code className="font-mono-num">SESSION_SECRET</code>) in server settings — never in the browser or Git — then reload.
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="shell-grid min-h-100dvh pb-14">
      <div className="mx-auto w-full max-w-6xl px-4 pt-5 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <BrandLogo />
            <span className="rounded-lg border border-[#1E7BFF]/40 bg-[#1E7BFF]/10 px-2.5 py-1 font-mono-num text-[10px] font-semibold uppercase tracking-wider text-[#7db6ff]">Owner Admin</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {overview?.settings.emergencyStop ? (
              <button type="button" onClick={() => doEmergency("release")} disabled={busy} className="btn-primary min-h-11 rounded-xl px-4 text-xs">
                Release emergency stop
              </button>
            ) : null}
            <button type="button" onClick={() => setEstopOpen(true)} className="btn-danger flex min-h-11 items-center gap-2 rounded-xl px-4 text-xs font-semibold">
              <OctagonX className="h-4 w-4" /> Emergency stop
            </button>
            <button type="button" onClick={logout} className="btn-ghost flex min-h-11 items-center gap-2 rounded-xl px-3 text-xs">
              <LogOut className="h-3.5 w-3.5" /> Lock
            </button>
          </div>
        </header>

        {overview?.settings.emergencyStop && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#ff4d5e]/50 bg-[#ff4d5e]/15 px-4 py-3 text-xs font-medium text-[#ffc2c7]">
            <AlertTriangle className="h-4 w-4" /> EMERGENCY STOP IS ACTIVE — all automatic new trades are blocked. Release does not auto-resume engines.
          </div>
        )}

        <nav aria-label="Admin sections" className="mt-5 flex gap-2 overflow-x-auto pb-1">
          {([
            ["models", "Models"], ["trading", "Trading settings"], ["connections", "Connections"],
            ["members", `Members (${overview?.members.length ?? 0})`], ["audit", "Activity"],
          ] as const).map(([k, label]) => (
            <button
              key={k} type="button" onClick={() => setTab(k)}
              className={`min-h-11 shrink-0 rounded-xl px-4 text-xs font-semibold transition-colors ${tab === k ? "bg-[#1E7BFF] text-white" : "bg-white/[0.04] text-[#9aa4b2] hover:text-white"}`}
            >
              {label}
            </button>
          ))}
          <button type="button" onClick={loadOverview} aria-label="Refresh admin data" className="btn-ghost ml-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-xl">
            <RefreshCw className="h-4 w-4" />
          </button>
        </nav>

        {globalMsg && (
          <div role="status" className={`mt-4 flex items-start justify-between gap-4 rounded-xl border px-4 py-3 text-xs leading-relaxed ${globalMsg.kind === "err" ? "border-[#ff4d5e]/35 bg-[#ff4d5e]/10 text-[#ffc2c7]" : "border-[#1E7BFF]/35 bg-[#1E7BFF]/10 text-[#cfe3ff]"}`}>
            <span>{globalMsg.text}</span>
            <button type="button" onClick={() => setGlobalMsg(null)} aria-label="Dismiss" className="text-white/60 hover:text-white">✕</button>
          </div>
        )}

        {!overview ? (
          <div className="py-24 text-center text-sm text-[#8c96a5]"><span className="spinner mr-3" /> Loading server data…</div>
        ) : (
          <div className="mt-5">
            {tab === "models" && <ModelsTab overview={overview} reload={loadOverview} setMsg={setGlobalMsg} />}
            {tab === "trading" && <TradingTab overview={overview} reload={loadOverview} setMsg={setGlobalMsg} />}
            {tab === "connections" && <ConnectionsTab overview={overview} />}
            {tab === "members" && <MembersTab members={overview.members} onRefresh={loadOverview} />}
            {tab === "audit" && (
              <div className="panel rounded-3xl p-5">
                <h2 className="font-display text-lg font-semibold">Audit &amp; engine activity</h2>
                <div className="mt-4 divide-y divide-white/8">
                  {overview.audit.map((a) => (
                    <div key={a.id} className="py-3 text-xs">
                      <div className="font-mono-num flex flex-wrap justify-between gap-2 text-[#8c96a5]">
                        <span className="text-[#6fb1ff]">{a.action}</span><span>{new Date(a.createdAt).toLocaleString()}</span>
                      </div>
                      <p className="mt-1 break-words text-white/85">{a.detail}</p>
                    </div>
                  ))}
                  {!overview.audit.length && <p className="py-8 text-center text-xs text-[#8c96a5]">No audited actions yet.</p>}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <Modal open={estopOpen} onClose={() => setEstopOpen(false)} title="Engage emergency stop" busy={busy}>
        <div className="space-y-4 text-sm text-[#c7d0dc]">
          <p>Emergency stop immediately blocks all robot and manual new orders server-side and halts every running account engine.</p>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#ff4d5e]/30 bg-[#ff4d5e]/10 p-3 text-xs text-[#ffc2c7]">
            <input type="checkbox" checked={estopClose} onChange={(e) => setEstopClose(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#ff4d5e]" />
            <span>Also send market close orders for all open positions right now (recommended). Broker SL/TP stay until closed.</span>
          </label>
          <div className="flex gap-2 pt-2">
            <button type="button" disabled={busy} onClick={() => setEstopOpen(false)} className="btn-ghost min-h-11 flex-1 rounded-xl text-xs">Cancel</button>
            <button type="button" disabled={busy} onClick={() => doEmergency("engage")} className="btn-danger min-h-11 flex-1 rounded-xl text-xs font-bold text-white">
              {busy ? "Engaging…" : "Engage emergency stop"}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

type SetMsg = (m: { kind: "ok" | "err"; text: string }) => void;

function ModelsTab({ overview, reload, setMsg }: { overview: AdminOverviewDTO; reload: () => Promise<unknown>; setMsg: SetMsg }) {
  const [testStates, setTestStates] = useState<Record<string, { busy: boolean; text?: string; ok?: boolean }>>({});
  const [priceEdits, setPriceEdits] = useState<Record<string, { priceIn: string; priceOut: string }>>({});
  const [provider, setProvider] = useState<Provider>("openai");
  const [liveIds, setLiveIds] = useState<string[]>([]);
  const [liveFilter, setLiveFilter] = useState("");
  const [liveMsg, setLiveMsg] = useState<string | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [newId, setNewId] = useState("");
  const [newIn, setNewIn] = useState("0");
  const [newOut, setNewOut] = useState("0");
  const [cap, setCap] = useState(overview.settings.dailyAiCapUsd);
  const [deleteTarget, setDeleteTarget] = useState<ModelAdminDTO | null>(null);

  useEffect(() => { setCap(overview.settings.dailyAiCapUsd); }, [overview.settings.dailyAiCapUsd]);

  async function loadLive() {
    setLiveBusy(true); setLiveMsg(null);
    try {
      const r = await apiFetch<{ ok: boolean; models: string[]; error?: string }>(`/api/admin/live-models?provider=${provider}&refresh=1`);
      setLiveIds(r.models || []);
      if (!r.ok) setLiveMsg(r.error || "Could not load live model list.");
      else setLiveMsg(`${r.models.length} models returned by the ${provider} API key.`);
    } catch (e) { setLiveMsg(e instanceof Error ? e.message : "Failed"); }
    finally { setLiveBusy(false); }
  }

  async function patchModel(m: ModelAdminDTO, body: Record<string, unknown>) {
    try {
      await apiFetch(`/api/admin/models/${m.id}`, { method: "PATCH", body: JSON.stringify(body) });
      await reload();
    } catch (e) { setMsg({ kind: "err", text: e instanceof Error ? e.message : "Model update failed" }); }
  }

  async function testModel(m: ModelAdminDTO) {
    setTestStates((s) => ({ ...s, [m.id]: { busy: true } }));
    try {
      const r = await apiFetch<{ ok: boolean; message: string; inputTokens?: number; outputTokens?: number; costUsd?: string }>("/api/admin/models/test", {
        method: "POST", body: JSON.stringify({ id: m.id }),
      });
      setTestStates((s) => ({
        ...s, [m.id]: {
          busy: false, ok: r.ok,
          text: r.ok ? `OK · ${r.message} · ${r.inputTokens}→${r.outputTokens} tok · $${r.costUsd}` : `Failed: ${r.message}`,
        },
      }));
      await reload();
    } catch (e) {
      setTestStates((s) => ({ ...s, [m.id]: { busy: false, ok: false, text: e instanceof Error ? e.message : "Test failed" } }));
    }
  }

  async function addModel(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch("/api/admin/models", {
        method: "POST",
        body: JSON.stringify({ provider, modelId: newId.trim(), priceIn: newIn || "0", priceOut: newOut || "0" }),
      });
      setNewId("");
      setMsg({ kind: "ok", text: "Model added (verified against the live provider list)." });
      await reload();
    } catch (e) { setMsg({ kind: "err", text: e instanceof Error ? e.message : "Could not add model" }); }
  }

  const filteredLive = liveIds.filter((id) => id.toLowerCase().includes(liveFilter.toLowerCase())).slice(0, 40);

  return (
    <div className="space-y-5">
      <div className="panel rounded-3xl p-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="label-tech">AI cost control · never called per tick</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold">
              ${overview.aiCostTodayUsd} <span className="text-sm font-normal text-[#8c96a5]">/ ${overview.settings.dailyAiCapUsd} daily cap</span>
            </p>
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try { await apiFetch("/api/admin/settings", { method: "POST", body: JSON.stringify({ dailyAiCapUsd: cap }) }); setMsg({ kind: "ok", text: "Daily AI cost cap saved." }); await reload(); }
              catch (err) { setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to save cap" }); }
            }}
            className="flex items-end gap-2"
          >
            <div>
              <label htmlFor="ai-cap" className="label-tech mb-1 block">Daily cap (USD)</label>
              <input id="ai-cap" className="input-dark font-mono-num w-32" value={cap} onChange={(e) => setCap(e.target.value)} />
            </div>
            <button type="submit" className="btn-ghost min-h-12 rounded-xl px-4 text-xs">Save cap</button>
          </form>
        </div>
        <p className="mt-3 text-xs text-[#8c96a5]">Models run only when code detects an EMA setup (direction) and once more to review an actual candidate. A model test button also counts toward real usage and is logged.</p>
      </div>

      <div className="flex items-center justify-between">
        <h2 className="font-display text-lg font-semibold">Active usable models</h2>
        <span className="text-xs text-[#8c96a5]">Only models verified on the API key's live list appear here</span>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {overview.models.map((m) => {
          const pe = priceEdits[m.id] || { priceIn: m.priceIn, priceOut: m.priceOut };
          const ts = testStates[m.id];
          return (
            <div key={m.id} className={`panel rounded-3xl p-5 ${m.isPrimary || m.isReviewer ? "panel-blue" : ""}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3.5">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-black p-2.5">
                    <ProviderLogo provider={m.provider} className="h-7 w-7" />
                  </div>
                  <div>
                    <div className="font-mono-num text-sm font-semibold">{m.modelId}</div>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      <span className="rounded bg-white/8 px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-[#9aa4b2]">{m.provider}</span>
                      {m.isPrimary && <span className="rounded bg-[#1E7BFF]/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-[#7db6ff]">Primary</span>}
                      {m.isReviewer && <span className="rounded bg-[#1E7BFF]/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-[#7db6ff]">Reviewer</span>}
                    </div>
                  </div>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-[#9aa4b2]">
                  <input type="checkbox" checked={m.enabled} onChange={(e) => patchModel(m, { enabled: e.target.checked })} className="h-4 w-4 accent-[#1E7BFF]" /> Enabled
                </label>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2">
                <button type="button" disabled={m.isPrimary || !m.enabled} onClick={() => patchModel(m, { isPrimary: true })} className={`min-h-10 rounded-xl text-xs font-medium ${m.isPrimary ? "bg-[#1E7BFF]/20 text-[#6fb1ff] border border-[#1E7BFF]/40" : "btn-ghost"}`}>
                  {m.isPrimary ? "Primary model" : "Set primary"}
                </button>
                <button type="button" disabled={m.isReviewer || !m.enabled} onClick={() => patchModel(m, { isReviewer: true })} className={`min-h-10 rounded-xl text-xs font-medium ${m.isReviewer ? "bg-[#1E7BFF]/20 text-[#6fb1ff] border border-[#1E7BFF]/40" : "btn-ghost"}`}>
                  {m.isReviewer ? "Reviewer model" : "Set reviewer"}
                </button>
              </div>

              <div className="mt-3 flex items-end gap-2">
                <div className="flex-1">
                  <label className="label-tech mb-1 block text-[9px]">$ / 1M in</label>
                  <input className="input-dark font-mono-num px-2.5 text-xs min-h-10 h-10" value={pe.priceIn} onChange={(e) => setPriceEdits((s) => ({ ...s, [m.id]: { ...pe, priceIn: e.target.value } }))} />
                </div>
                <div className="flex-1">
                  <label className="label-tech mb-1 block text-[9px]">$ / 1M out</label>
                  <input className="input-dark font-mono-num px-2.5 text-xs min-h-10 h-10" value={pe.priceOut} onChange={(e) => setPriceEdits((s) => ({ ...s, [m.id]: { ...pe, priceOut: e.target.value } }))} />
                </div>
                {(pe.priceIn !== m.priceIn || pe.priceOut !== m.priceOut) && (
                  <button type="button" onClick={() => patchModel(m, pe).then(() => setPriceEdits((s) => { const n = { ...s }; delete n[m.id]; return n; }))} className="btn-primary min-h-10 h-10 rounded-lg px-3 text-[11px]">Save</button>
                )}
              </div>

              <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/10 pt-4">
                <button type="button" onClick={() => testModel(m)} disabled={ts?.busy} className="btn-primary min-h-10 rounded-xl px-4 text-xs">
                  {ts?.busy ? "Testing…" : "Test model"}
                </button>
                <button type="button" aria-label={`Remove ${m.modelId}`} onClick={() => setDeleteTarget(m)} className="btn-ghost min-h-10 rounded-xl px-3 text-[#9aa4b2] hover:text-[#ff8b96]">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {ts?.text && <p className={`mt-3 rounded-lg p-2.5 text-[11px] leading-relaxed ${ts.ok ? "bg-[#1E7BFF]/10 text-[#9ec8ff]" : "bg-[#ff4d5e]/10 text-[#ff9aa4]"}`}>{ts.text}</p>}
            </div>
          );
        })}
        {!overview.models.length && (
          <div className="panel rounded-3xl p-8 text-center text-xs leading-relaxed text-[#8c96a5] md:col-span-2">
            No models are currently verified against the API keys' live lists. Add <code className="font-mono-num">OPENAI_API_KEY</code> and <code className="font-mono-num">GEMINI_API_KEY</code> in server secrets, or load the live list below to see the exact reason.
          </div>
        )}
      </div>

      {overview.unavailableConfigured.length > 0 && (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 text-xs text-[#9aa4b2]">
          <p className="font-semibold text-white/85">Hidden from active model list (API key cannot currently use these):</p>
          <ul className="mt-2 space-y-1.5">
            {overview.unavailableConfigured.map((u) => <li key={`${u.provider}-${u.modelId}`}><span className="font-mono-num text-white/85">{u.modelId}</span> — {u.reason}</li>)}
          </ul>
        </div>
      )}

      <div className="panel rounded-3xl p-5">
        <h3 className="font-display flex items-center gap-2 text-base font-semibold"><Plus className="h-4 w-4 text-[#1E7BFF]" /> Add model from live provider list</h3>
        <form onSubmit={addModel} className="mt-4 grid gap-3 sm:grid-cols-4">
          <div>
            <label className="label-tech mb-1.5 block">Provider</label>
            <select value={provider} onChange={(e) => { const p = e.target.value as Provider; setProvider(p); setLiveIds([]); }} className="input-dark text-sm">
              <option value="openai">OpenAI</option>
              <option value="gemini">Google Gemini</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="new-model-id" className="label-tech mb-1.5 block">Model ID (verified on server)</label>
            <input
              id="new-model-id" list="live-model-ids" className="input-dark font-mono-num" placeholder={provider === "openai" ? "gpt-6.2-sol" : "gemini-4-hydrogen"}
              value={newId} onChange={(e) => {
                const v = e.target.value; setNewId(v);
                if (PRICE_PRESETS[v]) { setNewIn(PRICE_PRESETS[v].in); setNewOut(PRICE_PRESETS[v].out); }
              }}
            />
            <datalist id="live-model-ids">{liveIds.map((id) => <option key={id} value={id} />)}</datalist>
          </div>
          <div className="flex items-end"><button type="submit" className="btn-primary min-h-12 w-full rounded-xl text-xs font-semibold">Verify &amp; add</button></div>
          <div>
            <label className="label-tech mb-1.5 block">Price in / 1M</label>
            <input className="input-dark font-mono-num" value={newIn} onChange={(e) => setNewIn(e.target.value)} />
          </div>
          <div>
            <label className="label-tech mb-1.5 block">Price out / 1M</label>
            <input className="input-dark font-mono-num" value={newOut} onChange={(e) => setNewOut(e.target.value)} />
          </div>
          <div className="flex items-end sm:col-span-2">
            <button type="button" onClick={loadLive} disabled={liveBusy} className="btn-ghost min-h-12 w-full rounded-xl text-xs">
              {liveBusy ? "Loading…" : `Load live ${provider} model list`}
            </button>
          </div>
        </form>
        {liveMsg && <p className="mt-3 text-xs text-[#9aa4b2]">{liveMsg}</p>}
        {liveIds.length > 0 && (
          <div className="mt-3">
            <input placeholder="Filter live model IDs…" value={liveFilter} onChange={(e) => setLiveFilter(e.target.value)} className="input-dark min-h-10 py-2 text-xs" />
            <div className="mt-2 flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
              {filteredLive.map((id) => (
                <button key={id} type="button" onClick={() => { setNewId(id); if (PRICE_PRESETS[id]) { setNewIn(PRICE_PRESETS[id].in); setNewOut(PRICE_PRESETS[id].out); } }} className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 font-mono-num text-[11px] hover:border-[#1E7BFF]">{id}</button>
              ))}
            </div>
          </div>
        )}
      </div>

      <Modal open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)} title="Remove model from Admin registry?">
        <p className="text-sm text-[#b7c0cc]">Removes <span className="font-mono-num text-white">{deleteTarget?.modelId}</span> from BZCOYN settings only. Your provider API account is untouched.</p>
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={() => setDeleteTarget(null)} className="btn-ghost min-h-11 flex-1 rounded-xl text-xs">Cancel</button>
          <button type="button" onClick={async () => { if (deleteTarget) { await apiFetch(`/api/admin/models/${deleteTarget.id}`, { method: "DELETE" }); setDeleteTarget(null); await reload(); } }} className="btn-danger min-h-11 flex-1 rounded-xl text-xs">Remove model</button>
        </div>
      </Modal>
    </div>
  );
}

function TradingTab({ overview, reload, setMsg }: { overview: AdminOverviewDTO; reload: () => Promise<unknown>; setMsg: SetMsg }) {
  const [form, setForm] = useState<SettingsDTO>(overview.settings);
  const dirty = useRef(false);
  const [liveModal, setLiveModal] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!dirty.current) setForm(overview.settings);
  }, [overview.settings]);

  const s = form;
  const set = <K extends keyof SettingsDTO>(k: K, v: SettingsDTO[K]) => { dirty.current = true; setForm((f) => ({ ...f, [k]: v })); };

  async function save(patch?: Record<string, unknown>) {
    setBusy(true);
    try {
      const body = patch || {
        lotSize: s.lotSize, maxLotSize: s.maxLotSize, maxPositions: Number(s.maxPositions), maxPerSymbol: Number(s.maxPerSymbol),
        maxDailyTrades: Number(s.maxDailyTrades), dailyLossPct: s.dailyLossPct, maxSpreadPoints: Number(s.maxSpreadPoints),
        slAtrMult: s.slAtrMult, tpStopMult: s.tpStopMult, timeExitMinutes: Number(s.timeExitMinutes),
        skipWideSpread: s.skipWideSpread, skipNews: s.skipNews,
        symbols: typeof s.symbols === "string" ? (s.symbols as unknown as string).split(",").map((x) => x.trim()).filter(Boolean) : s.symbols,
        commissionPerLot: s.commissionPerLot,
      };
      const r = await apiFetch<{ settings: SettingsDTO }>("/api/admin/settings", { method: "POST", body: JSON.stringify(body) });
      dirty.current = false; setForm(r.settings);
      setMsg({ kind: "ok", text: "Trading settings saved on the server." });
      await reload();
    } catch (e) { setMsg({ kind: "err", text: e instanceof Error ? e.message : "Save failed" }); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-5">
      <div className="panel rounded-3xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Shield className="mt-0.5 h-5 w-5 text-[#ff5d6d]" />
            <div>
              <h3 className="font-display text-base font-semibold">Live trading switch</h3>
              <p className="mt-1 text-xs text-[#9aa4b2]">
                Broker environment from fxapis decides demo vs live (unknown is treated as live). Live orders also need explicit confirmation. Currently: <strong className={s.liveTradingEnabled ? "text-[#ff8b96]" : "text-[#6fb1ff]"}>{s.liveTradingEnabled ? "ON" : "OFF"}</strong>.
              </p>
              <p className="mt-1 text-[11px] text-[#667080]">Initial value seeded from LIVE_TRADING_ENABLED ({overview.liveTradingMasterEnv ? "true" : "false"}); afterwards this Admin switch is stored in the database. On the free fxapis trial expect demo accounts only.</p>
            </div>
          </div>
          <button
            type="button" disabled={busy}
            onClick={() => { if (s.liveTradingEnabled) save({ liveTradingEnabled: false }); else { setConfirmText(""); setLiveModal(true); } }}
            className={`min-h-11 rounded-xl px-5 text-xs font-bold ${s.liveTradingEnabled ? "btn-ghost" : "btn-danger"}`}
          >
            {s.liveTradingEnabled ? "Turn live trading OFF" : "Turn live trading ON…"}
          </button>
        </div>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); save(); }} className="panel space-y-6 rounded-3xl p-5 sm:p-6">
        <div>
          <h3 className="font-display text-base font-semibold">Symbols &amp; position sizing</h3>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="label-tech mb-1.5 block">Symbols (comma separated broker symbols)</label>
              <input className="input-dark font-mono-num" value={Array.isArray(s.symbols) ? s.symbols.join(", ") : String(s.symbols)} onChange={(e) => set("symbols", e.target.value.split(",").map((x) => x.trim()).filter(Boolean))} />
              <p className="mt-1 text-[11px] text-[#667080]">Tip: if your broker names it XAUUSDm or XAUUSD.a, enter that exact symbol from MT5.</p>
            </div>
            <div>
              <label className="label-tech mb-1.5 block">Lot size</label>
              <input className="input-dark font-mono-num" value={s.lotSize} onChange={(e) => set("lotSize", e.target.value)} />
            </div>
            <div>
              <label className="label-tech mb-1.5 block">Max lot size (hard cap)</label>
              <input className="input-dark font-mono-num" value={s.maxLotSize} onChange={(e) => set("maxLotSize", e.target.value)} />
            </div>
            <div>
              <label className="label-tech mb-1.5 block">Max open positions</label>
              <input type="number" min={1} max={50} className="input-dark font-mono-num" value={s.maxPositions} onChange={(e) => set("maxPositions", Number(e.target.value))} />
            </div>
            <div>
              <label className="label-tech mb-1.5 block">Max per symbol</label>
              <input type="number" min={1} max={10} className="input-dark font-mono-num" value={s.maxPerSymbol} onChange={(e) => set("maxPerSymbol", Number(e.target.value))} />
            </div>
          </div>
        </div>

        <div className="border-t border-white/10 pt-5">
          <h3 className="font-display text-base font-semibold">Limits &amp; protections (code enforced — AI cannot override)</h3>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <div>
              <label className="label-tech mb-1.5 block">Max new trades / day</label>
              <input type="number" min={1} max={500} className="input-dark font-mono-num" value={s.maxDailyTrades} onChange={(e) => set("maxDailyTrades", Number(e.target.value))} />
            </div>
            <div>
              <label className="label-tech mb-1.5 block">Stop day at loss (% equity)</label>
              <input className="input-dark font-mono-num" value={s.dailyLossPct} onChange={(e) => set("dailyLossPct", e.target.value)} />
            </div>
            <div>
              <label className="label-tech mb-1.5 block">Max spread (points)</label>
              <input type="number" min={1} className="input-dark font-mono-num" value={s.maxSpreadPoints} onChange={(e) => set("maxSpreadPoints", Number(e.target.value))} />
            </div>
            <div>
              <label className="label-tech mb-1.5 block">Stop loss × ATR</label>
              <input className="input-dark font-mono-num" value={s.slAtrMult} onChange={(e) => set("slAtrMult", e.target.value)} />
            </div>
            <div>
              <label className="label-tech mb-1.5 block">Target × stop distance</label>
              <input className="input-dark font-mono-num" value={s.tpStopMult} onChange={(e) => set("tpStopMult", e.target.value)} />
            </div>
            <div>
              <label className="label-tech mb-1.5 block">Close after (minutes)</label>
              <input type="number" min={1} max={1440} className="input-dark font-mono-num" value={s.timeExitMinutes} onChange={(e) => set("timeExitMinutes", Number(e.target.value))} />
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-white/10 p-4 text-xs">
              <span>Skip wide spreads</span>
              <input type="checkbox" checked={s.skipWideSpread} onChange={(e) => set("skipWideSpread", e.target.checked)} className="h-4 w-4 accent-[#1E7BFF]" />
            </label>
            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-white/10 p-4 text-xs">
              <span>Skip high-impact news (±window; fail-safe if calendar offline)</span>
              <input type="checkbox" checked={s.skipNews} onChange={(e) => set("skipNews", e.target.checked)} className="h-4 w-4 accent-[#1E7BFF]" />
            </label>
          </div>
          <p className="mt-4 rounded-xl bg-white/[0.03] p-3 text-xs leading-relaxed text-[#9aa4b2]">
            Always on and not toggleable off: stop loss mandatory on every order, no martingale, no grid, SL/TP placed at the broker so they keep working if AI or data fails. Placeholder rules: M5 EMA50/200 trend, M1 EMA20 pullback entry, 1.5× ATR stop, 1.5× stop target, time exit. Unproven to make money.
          </p>
        </div>

        <button type="submit" disabled={busy} className="btn-primary min-h-12 rounded-xl px-6 text-sm">{busy ? "Saving…" : "Save trading settings"}</button>
      </form>

      <Modal open={liveModal} onClose={() => setLiveModal(false)} title="Enable live trading">
        <div className="space-y-4 text-sm text-[#c7d0dc]">
          <p className="rounded-xl border border-[#ff4d5e]/35 bg-[#ff4d5e]/10 p-3 text-xs leading-relaxed text-[#ffc2c7]">
            Live accounts can lose real money quickly. Live trading stays OFF by default and robots never trade a live account without this switch ON plus per-order/live confirmation. Test your demo account first.
          </p>
          <label className="label-tech block">Type ENABLE LIVE TRADING to confirm</label>
          <input className="input-dark font-mono-num" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="ENABLE LIVE TRADING" />
          <div className="flex gap-2">
            <button type="button" onClick={() => setLiveModal(false)} className="btn-ghost min-h-11 flex-1 rounded-xl text-xs">Cancel</button>
            <button
              type="button" disabled={confirmText !== "ENABLE LIVE TRADING" || busy}
              onClick={async () => { setLiveModal(false); await save({ liveTradingEnabled: true, confirmText }); }}
              className="btn-danger min-h-11 flex-1 rounded-xl text-xs font-bold text-white"
            >Confirm live ON</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function ConnectionsTab({ overview }: { overview: AdminOverviewDTO }) {
  const targets: { id: ConnectionTestResult["target"]; label: string; icon: typeof Plug }[] = [
    { id: "fxapis", label: "fxapis broker API", icon: Plug },
    { id: "database", label: "Database (MySQL)", icon: Database },
    { id: "openai", label: "OpenAI provider", icon: Cpu },
    { id: "gemini", label: "Gemini provider", icon: Cpu },
    { id: "supabase", label: "Supabase (existing project check only)", icon: Database },
  ];
  const [results, setResults] = useState<Partial<Record<ConnectionTestResult["target"], ConnectionTestResult & { busy?: boolean }>>>({});

  async function test(target: ConnectionTestResult["target"]) {
    setResults((s) => ({ ...s, [target]: { busy: true } as never }));
    try {
      const r = await apiFetch<ConnectionTestResult>("/api/admin/connections/test", { method: "POST", body: JSON.stringify({ target }) });
      setResults((s) => ({ ...s, [target]: r }));
    } catch (e) {
      setResults((s) => ({ ...s, [target]: { target, ok: false, latencyMs: 0, message: e instanceof Error ? e.message : "Test failed" } }));
    }
  }

  return (
    <div className="space-y-5">
      <div className="panel rounded-3xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold">Engine loop &amp; closed-phone operation</h3>
            <p className="mt-1 text-xs text-[#9aa4b2]">The engine loop runs on the server, never in your phone browser. Closing your phone does not stop it while the server/worker process runs.</p>
          </div>
          <div className="font-mono-num text-xs text-[#9aa4b2]">
            Heartbeat: <strong className="text-white">{overview.engineHeartbeat.lastTickAt ? new Date(overview.engineHeartbeat.lastTickAt).toLocaleTimeString() : "starting…"}</strong> · {overview.engineHeartbeat.tickIntervalMs}ms
          </div>
        </div>
        <div className="mt-4 rounded-2xl border border-white/10 bg-black/60 p-4 text-xs leading-relaxed text-[#b7c0cc]">
          <p><strong className="text-white">24/7 guarantee:</strong> if your web host sleeps when idle, run the included separate worker service (see README &amp; HANDOVER):</p>
          <code className="font-mono-num mt-2 block rounded-lg bg-white/5 px-3 py-2 text-[#6fb1ff]">npm run build && npm run worker</code>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {targets.map((t) => {
          const Icon = t.icon;
          const r = results[t.id];
          return (
            <div key={t.id} className="panel rounded-3xl p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3"><Icon className="h-4 w-4 text-[#1E7BFF]" /><span className="font-medium">{t.label}</span></div>
                {r && !r.busy && (
                  <span className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase ${r.ok ? "bg-[#1E7BFF]/20 text-[#7db6ff]" : "bg-[#ff4d5e]/15 text-[#ff8b96]"}`}>{r.ok ? "OK" : "Failed"}</span>
                )}
              </div>
              {r && !r.busy && <p className={`mt-3 text-xs leading-relaxed ${r.ok ? "text-[#b7c0cc]" : "text-[#ff9aa4]"}`}>{r.message} {r.ok && `(${r.latencyMs}ms)`}</p>}
              <button type="button" disabled={Boolean(r?.busy)} onClick={() => test(t.id)} className="btn-ghost mt-4 min-h-10 rounded-xl px-4 text-xs">
                {r?.busy ? "Testing…" : "Test connection"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MembersTab({ members, onRefresh }: { members: AdminOverviewDTO["members"]; onRefresh: () => Promise<unknown> }) {
  return (
    <div className="panel rounded-3xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-[#1E7BFF]" />
          <h3 className="font-display text-base font-semibold">Connected accounts</h3>
          <span className="text-xs text-[#8c96a5]">({members.length})</span>
        </div>
        <button type="button" onClick={onRefresh} className="btn-ghost min-h-10 rounded-xl px-3 text-xs">Refresh</button>
      </div>
      <p className="mt-2 text-xs text-[#8c96a5]">Basic read-only list from fxapis. Each account keeps its own balance, equity and floating P/L. Passwords are never shown or stored here.</p>
      {members.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed border-white/10 py-10 text-center text-xs text-[#8c96a5]">No MT5 accounts connected in this fxapis workspace yet.</p>
      ) : (
        <div className="mt-4 space-y-3">
          {members.map((m) => (
            <div key={m.fxAccountId} className="rounded-2xl border border-white/10 bg-black/50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono-num text-sm font-semibold">MT5 {m.login} <span className="font-normal text-[#8c96a5]">· {m.server}</span></div>
                <div className="flex items-center gap-2">
                  <span className={`rounded px-2 py-0.5 text-[10px] uppercase ${m.environment === "live" ? "bg-[#ff4d5e]/15 text-[#ff8b96]" : "bg-[#1E7BFF]/15 text-[#7db6ff]"}`}>{m.environment || "env ?"}</span>
                  <span className="font-mono-num text-[11px] text-[#9aa4b2]">{m.state}</span>
                </div>
              </div>
              <div className="font-mono-num mt-3 grid grid-cols-3 gap-2 text-xs">
                <div><span className="block text-[10px] text-[#667080]">BALANCE</span>{m.balance != null ? `${m.balance} ${m.currency || ""}` : "—"}</div>
                <div><span className="block text-[10px] text-[#667080]">EQUITY</span>{m.equity != null ? `${m.equity} ${m.currency || ""}` : "—"}</div>
                <div><span className="block text-[10px] text-[#667080]">FLOATING P/L</span>{m.profit != null ? m.profit : "—"}</div>
              </div>
              <p className="mt-2 text-[11px] text-[#667080]">{m.brokerName || "Broker"} · {m.mode} · {m.sessionCount} browser session(s) linked</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
