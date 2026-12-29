import { useEffect, useRef, useState } from "react";
import { ArrowRight, Eye, EyeOff, Layers, Lock, ShieldCheck, Sparkles } from "lucide-react";
import { apiFetch, ApiClientError, setDeskToken } from "@/lib/api";
import { BrandLogo } from "@/components/BrandBits";
import EagleWayScene from "@/components/EagleWayScene";

/**
 * Access-code-only entry. No MT5 login/password/server form, OAuth or PIN on home.
 * In environments with no broker bridge (preview sandboxes), a clearly labelled read-only
 * 3D desk preview button is offered; it is never available when a broker is linked.
 */
export default function ConnectScreen({
  onUnlocked,
  checkingSession = false,
}: {
  onUnlocked: (token: string) => void;
  checkingSession?: boolean;
}) {
  const [code, setCode] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewAvailable, setPreviewAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (window.matchMedia("(min-width: 640px)").matches) inputRef.current?.focus();
    apiFetch<{ previewAvailable?: boolean }>("/api/desk/session", { timeoutMs: 6_000 })
      .then((r) => setPreviewAvailable(Boolean(r.previewAvailable)))
      .catch(() => undefined);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const clean = code.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ authenticated: boolean; token: string; expiresAt: string }>("/api/desk/unlock", {
        method: "POST",
        body: JSON.stringify({ code: clean }),
        timeoutMs: 12_000,
      });
      if (!r.authenticated || !r.token) throw new Error("Unlock did not return a session.");
      setDeskToken(r.token);
      setCode("");
      onUnlocked(r.token);
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 503 || err.status === 401 || err.status === 429)) setError(err.message);
      else setError(err instanceof Error ? err.message : "Could not verify the code. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  }

  async function openPreview() {
    if (previewBusy) return;
    setPreviewBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ authenticated: boolean; token: string }>("/api/desk/preview", {
        method: "POST", body: "{}", timeoutMs: 8_000,
      });
      if (!r.token) throw new Error("Preview session was not issued.");
      setDeskToken(r.token);
      onUnlocked(r.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open preview desk.");
    } finally {
      setPreviewBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-100dvh w-full max-w-[430px] flex-col px-4 pb-7 pt-4 lg:max-w-5xl lg:px-6 lg:pt-6">
      <header className="flex items-center justify-between">
        <BrandLogo showTag />
        <span className="flex items-center gap-1.5 rounded-full border border-[#00F48E]/30 bg-[#00F48E]/[0.08] px-2.5 py-1 font-mono-num text-[10px] uppercase tracking-wider text-[#00F48E]">
          <ShieldCheck className="h-3 w-3" /> MT5 Demo · Scalper
        </span>
      </header>

      <main className="mt-4 grid flex-1 items-center gap-4 lg:mt-8 lg:grid-cols-[1.15fr_1fr] lg:gap-8">
        {/* 3D Eagle Way structure card */}
        <section className="panel panel-green relative order-1 h-36 overflow-hidden rounded-3xl sm:h-48 lg:h-[480px]" aria-label="Eagle Way 3D zone model">
          <EagleWayScene mode="respect" compact />
          <div className="pointer-events-none absolute left-4 top-3.5 right-4 hidden justify-between sm:flex lg:left-5 lg:right-5 lg:top-5">
            <div>
              <p className="font-mono-num text-[10px] uppercase tracking-[0.22em] text-[#00F48E]">Eagle Way · 3D sensitivity map</p>
              <p className="font-display mt-1 text-xl font-bold text-white lg:text-2xl">Rectangles. Reaction. Close.</p>
            </div>
            <Layers className="h-5 w-5 text-[#00F48E]" />
          </div>
          <div className="pointer-events-none absolute bottom-8 left-4 right-4 hidden flex-wrap gap-2 lg:flex">
            {["2–3 separated touches", "Close above / below", "Hop out at next zone"].map((t) => (
              <span key={t} className="rounded-full border border-[#00F48E]/25 bg-black/80 px-2.5 py-1 text-[11px] font-medium text-[#d9ffec]">{t}</span>
            ))}
          </div>
        </section>

        {/* Access panel */}
        <div className="order-2">
          <div className="px-1">
            <p className="font-mono-num text-[10px] uppercase tracking-[0.2em] text-[#00F48E] sm:text-[11px]">Bacardi Fx method · deterministic execution</p>
            <h1 className="font-display mt-1 text-2xl font-bold leading-tight tracking-tight text-white sm:text-3xl lg:text-4xl">Eagle Way Scalper</h1>
            <p className="mt-1.5 text-xs leading-relaxed text-[#8fb3a0] sm:text-sm lg:max-w-md lg:leading-6">
              Pure M5/M1 rectangle scalping with hard SL/TP, one position per pair and a 3% daily loss lock. Built to scalp — not to swing or basket average.
            </p>
          </div>

          <form onSubmit={submit} className="panel mt-3.5 rounded-3xl p-4 sm:mt-4 sm:p-5" noValidate>
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-white">Enter access code</h2>
              <span className="flex items-center gap-1 text-[11px] text-[#8fb3a0]"><Lock className="h-3 w-3 text-[#00F48E]" /> Owner only · 90-day device</span>
            </div>

            <label className="mt-3 block">
              <span className="sr-only">Access code</span>
              <div className="relative">
                <input
                  ref={inputRef}
                  type={show ? "text" : "password"}
                  value={code}
                  onChange={(e) => { setCode(e.target.value); if (error) setError(null); }}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder="Type your access code"
                  disabled={busy}
                  className="input-dark pr-12 font-mono-num"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? "unlock-error" : undefined}
                />
                <button
                  type="button"
                  aria-label={show ? "Hide access code" : "Show access code"}
                  onClick={() => setShow((s) => !s)}
                  className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-[#8fb3a0] transition-colors hover:text-[#00F48E]"
                >
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </label>

            {error && (
              <div id="unlock-error" role="alert" className="mt-3 rounded-xl border border-[#ff4d5e]/40 bg-[#ff4d5e]/10 p-2.5 text-xs leading-relaxed text-[#ffb4bc]">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy || !code.trim()}
              className="btn-primary mt-3.5 flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl px-5 text-sm"
            >
              {busy ? <><span className="spinner" /> Checking access…</> : <>Open bot desk <ArrowRight className="h-4 w-4" /></>}
            </button>

            {previewAvailable && (
              <button
                type="button"
                onClick={() => void openPreview()}
                disabled={previewBusy || busy}
                className="btn-ghost mt-2.5 flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-xs font-semibold"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#00F48E]" />
                {previewBusy ? "Opening preview…" : "Preview 3D desk (no broker connected)"}
              </button>
            )}

            {checkingSession && <p className="mt-2.5 text-center font-mono-num text-[10px] text-[#6fa88b]">Checking for an existing session…</p>}
          </form>

          <div className="mt-3 grid grid-cols-3 gap-2">
            <div className="panel rounded-2xl px-2.5 py-2.5"><p className="label-tech text-[9px]">Lot cap</p><p className="mt-1 text-xs font-semibold text-[#00F48E]">0.01 max</p></div>
            <div className="panel rounded-2xl px-2.5 py-2.5"><p className="label-tech text-[9px]">Focus</p><p className="mt-1 text-xs font-semibold text-white">Gold · BTC · JPY</p></div>
            <div className="panel rounded-2xl px-2.5 py-2.5"><p className="label-tech text-[9px]">Protection</p><p className="mt-1 text-xs font-semibold text-white">SL · News · 3%</p></div>
          </div>
        </div>
      </main>
    </div>
  );
}
