import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Circle, Loader2, RotateCcw } from "lucide-react";
import type { ChecklistStep, ConnectionStatus, ModelBadgePair } from "@contracts/bzcoyn";
import { apiFetch } from "@/lib/api";
import { BrandLogo, ModelLogos, StatusBadge } from "@/components/BrandBits";

interface LiveMini {
  status: ConnectionStatus;
  statusDetail: string | null;
  models: ModelBadgePair;
  account: { login: string; server: string; environment: string | null } | null;
}

export default function StartingScreen({
  accountId, autoStart, onDone, onBack,
}: {
  accountId: string; autoStart: boolean;
  onDone: (notice?: string) => void;
  onBack: () => void;
}) {
  const [steps, setSteps] = useState<ChecklistStep[]>([
    { key: "server", label: "Server connection", state: "active", detail: "Contacting broker server…", checkedAt: null },
    { key: "account", label: "Account & balance", state: "pending", detail: null, checkedAt: null },
    { key: "market", label: "Market data", state: "pending", detail: null, checkedAt: null },
    { key: "ai", label: "AI ready", state: "pending", detail: null, checkedAt: null },
    { key: "engine", label: "Engine online", state: "pending", detail: null, checkedAt: null },
  ]);
  const [live, setLive] = useState<LiveMini | null>(null);
  const [busy, setBusy] = useState(false);
  const [showFix, setShowFix] = useState(false);
  const [fixPass, setFixPass] = useState("");
  const [fixServer, setFixServer] = useState("");
  const [fixMsg, setFixMsg] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const doneRef = useRef(false);
  const inFlight = useRef(false);

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const l = await apiFetch<LiveMini>(`/api/broker/live?accountId=${encodeURIComponent(accountId)}`);
        if (alive) setLive(l);
      } catch { /* checklist carries plain error */ }
    };
    pull();
    const t = setInterval(pull, 4000);
    return () => { alive = false; clearInterval(t); };
  }, [accountId]);

  useEffect(() => {
    let alive = true;
    const run = async (forceAi = false) => {
      if (inFlight.current || doneRef.current) return;
      inFlight.current = true;
      setBusy(true);
      try {
        const r = await apiFetch<{ checklist: ChecklistStep[]; allDone: boolean }>("/api/broker/checklist", {
          method: "POST", body: JSON.stringify({ accountId, forceAi }),
        });
        if (!alive) return;
        setSteps(r.checklist);
        if (r.allDone && !doneRef.current) {
          doneRef.current = true;
          clearInterval(timer);
          let notice: string | undefined;
          if (autoStart) {
            try {
              const st = await apiFetch<{ message: string }>("/api/broker/engine", {
                method: "POST", body: JSON.stringify({ accountId, action: "start" }),
              });
              notice = st.message;
            } catch (e) {
              notice = e instanceof Error ? `Checks passed, but auto-start was held: ${e.message}` : "Checks passed — press Start when ready.";
            }
          }
          setTimeout(() => { if (alive) onDone(notice); }, 650);
        }
      } catch (e) {
        if (!alive) return;
        const msg = e instanceof Error ? e.message : "Checklist request failed.";
        setSteps((prev) => prev.map((s, i) => i === 0 && s.state !== "done" ? { ...s, state: "error", detail: msg } : s));
      } finally {
        inFlight.current = false;
        if (alive) setBusy(false);
      }
    };
    const first = setTimeout(() => run(retryTick > 0), 50);
    const timer = setInterval(() => { run(false); }, 3000);
    return () => { alive = false; clearTimeout(first); clearInterval(timer); };
  }, [accountId, autoStart, onDone, retryTick]);

  const hasError = steps.some((s) => s.state === "error");
  const allDone = steps.every((s) => s.state === "done");

  async function submitFix(e: React.FormEvent) {
    e.preventDefault();
    setFixMsg(null);
    if (!fixPass) { setFixMsg("Enter the new MT5 trading password."); return; }
    try {
      const r = await apiFetch<{ message: string }>("/api/broker/password", {
        method: "POST", body: JSON.stringify({ accountId, password: fixPass, server: fixServer.trim() || undefined }),
      });
      setFixPass("");
      setFixMsg(r.message);
      setShowFix(false);
      setRetryTick((n) => n + 1);
    } catch (err) {
      setFixMsg(err instanceof Error ? err.message : "Could not update credentials.");
    } finally {
      setFixPass("");
    }
  }

  return (
    <div className="shell-grid relative min-h-100dvh px-4 py-6 sm:px-6">
      <div className="mx-auto w-full max-w-xl">
        <header className="flex items-center justify-between">
          <BrandLogo showTag />
          <StatusBadge status={live?.status || "Connecting"} />
        </header>

        <div className="panel panel-blue mt-6 rounded-3xl p-5 sm:p-7">
          <div className="flex items-center justify-between border-b border-white/10 pb-4">
            <div>
              <p className="label-tech text-[#4b98ff]">Starting robot</p>
              <h1 className="font-display mt-1 text-2xl font-semibold">Starting bot</h1>
            </div>
            <ModelLogos models={live?.models || { primary: null, reviewer: null }} />
          </div>

          <div className="mt-5 space-y-3">
            {steps.map((s) => (
              <div
                key={s.key}
                className={`rounded-2xl border px-4 py-3.5 transition-colors duration-200 ${
                  s.state === "done" ? "border-[#1E7BFF]/30 bg-[#1E7BFF]/[0.07]" :
                  s.state === "error" ? "border-[#ff4d5e]/35 bg-[#ff4d5e]/[0.07]" :
                  s.state === "active" ? "border-white/15 bg-white/[0.03]" : "border-white/5 bg-transparent opacity-65"
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    {s.state === "done" ? (
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#1E7BFF] text-white"><Check className="h-3.5 w-3.5" /></span>
                    ) : s.state === "active" ? (
                      <Loader2 className="h-5 w-5 animate-spin text-[#1E7BFF]" />
                    ) : s.state === "error" ? (
                      <AlertCircle className="h-5 w-5 text-[#ff5d6d]" />
                    ) : (
                      <Circle className="h-5 w-5 text-white/25" />
                    )}
                    <span className="font-medium">{s.label}</span>
                  </div>
                  <span className="font-mono-num text-[10px] uppercase tracking-wider text-[#8c96a5]">
                    {s.state === "done" ? "Done" : s.state === "error" ? "Error" : s.state === "active" ? "Checking" : "Pending"}
                  </span>
                </div>
                {s.detail && (
                  <p className={`mt-2 pl-8 text-xs leading-relaxed ${s.state === "error" ? "text-[#ff9aa4]" : "text-[#9aa4b2]"}`}>{s.detail}</p>
                )}
              </div>
            ))}
          </div>

          {live?.statusDetail && !hasError && (
            <p className="mt-4 text-xs text-[#8c96a5]">{live.statusDetail}</p>
          )}

          {hasError && (
            <div className="mt-6 space-y-3 border-t border-white/10 pt-5">
              <p className="text-xs leading-relaxed text-[#9aa4b2]">
                A real step did not pass, so the checklist is not ticked through and no automatic trades can open. Existing broker stop losses are untouched.
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setRetryTick((n) => n + 1)} disabled={busy} className="btn-primary flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm">
                  <RotateCcw className="h-4 w-4" /> Retry checks
                </button>
                <button type="button" onClick={() => setShowFix((s) => !s)} className="btn-ghost min-h-11 rounded-xl px-4 text-sm">
                  Fix password / server
                </button>
                <button type="button" onClick={onBack} className="btn-ghost min-h-11 rounded-xl px-4 text-sm">
                  Back
                </button>
              </div>
            </div>
          )}

          {showFix && (
            <form onSubmit={submitFix} className="mt-4 space-y-3 rounded-2xl border border-white/10 bg-black/50 p-4">
              <label className="label-tech block">New trading password</label>
              <input type="password" autoComplete="off" className="input-dark" value={fixPass} onChange={(e) => setFixPass(e.target.value)} placeholder="MT5 trading password" />
              <label className="label-tech block">Server (leave blank to keep current)</label>
              <input className="input-dark font-mono-num" value={fixServer} onChange={(e) => setFixServer(e.target.value)} placeholder={live?.account?.server || "Broker server"} />
              <button type="submit" className="btn-primary min-h-11 w-full rounded-xl px-4 text-sm">Update &amp; reconnect</button>
            </form>
          )}
          {fixMsg && <p className="mt-3 text-xs text-[#9ec8ff]">{fixMsg}</p>}

          <div className="mt-6 flex items-center justify-between text-xs text-[#8c96a5]">
            <span>{live?.account ? `MT5 ${live.account.login} · ${live.account.server}` : `Account session ${accountId.slice(0, 8)}…`}</span>
            <span>{allDone ? "Opening live view…" : autoStart ? "Auto-start after checks" : "Manual start mode"}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
