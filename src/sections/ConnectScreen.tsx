import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Eye, EyeOff, Lock, Server, ShieldCheck } from "lucide-react";
import type { ModelBadgePair, ServerSuggestion } from "@contracts/bzcoyn";
import { apiFetch } from "@/lib/api";
import { BrandLogo, ModelLogos } from "@/components/BrandBits";
import CoinScene from "@/components/CoinScene";

export default function ConnectScreen({
  models, onConnected, onSkipDemo, onBack, onCoinIntro,
}: {
  models: ModelBadgePair;
  onConnected: (accountId: string, autoStart: boolean) => void;
  onSkipDemo: () => void;
  onBack: () => void;
  onCoinIntro?: () => void;
}) {
  void onCoinIntro;
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [server, setServer] = useState("");
  const [autoStart, setAutoStart] = useState(true);
  const [suggestions, setSuggestions] = useState<ServerSuggestion[]>([]);
  const [showSuggest, setShowSuggest] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setShowSuggest(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  useEffect(() => {
    const q = server.trim();
    setSuggestions([]);
    if (q.length < 2) { setSearchNote(null); return; }
    let active = true;
    const t = setTimeout(async () => {
      try {
        const r = await apiFetch<{ data: ServerSuggestion[] }>(`/api/broker/servers?q=${encodeURIComponent(q)}`);
        if (!active) return;
        setSuggestions(r.data || []);
        setSearchNote(r.data?.length ? null : "No matching servers in catalogue — you can still submit the exact server name.");
      } catch (e) {
        if (!active) return;
        setSearchNote(e instanceof Error ? e.message : "Server search unavailable — type exact server name.");
      }
    }, 280);
    return () => { active = false; clearTimeout(t); };
  }, [server]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setShowSuggest(false);
    const cleanLogin = login.trim();
    if (!/^\d{4,20}$/.test(cleanLogin)) { setError("MT5 account number must contain digits only (4–20 digits)."); return; }
    if (!password) { setError("Enter your MT5 trading password."); return; }
    if (server.trim().length < 2) { setError("Enter your exact MT5 broker server name."); return; }

    setBusy(true);
    try {
      const r = await apiFetch<{ accountId: string }>("/api/broker/connect", {
        method: "POST",
        body: JSON.stringify({ login: cleanLogin, password, server: server.trim(), autoStart }),
      });
      onConnected(r.accountId, autoStart);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connection failed.");
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  return (
    <div className="relative z-10 mx-auto flex min-h-100dvh w-full max-w-6xl flex-col px-4 py-5 sm:px-6 lg:py-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <BrandLogo showTag />
        <div className="flex items-center gap-2 text-[11px] text-[#9aa4b2] font-mono-num">
          <span className="h-1.5 w-1.5 rounded-full bg-[#1E7BFF]" />
          MT5 · fxapis execution
        </div>
      </header>

      <main className="grid flex-1 items-center gap-3 pt-3 lg:grid-cols-[1.05fr_1fr] lg:gap-12 lg:pt-0">
        <div className="flex flex-col items-center lg:items-start">
          <div className="h-28 w-28 sm:h-44 sm:w-44 lg:h-80 lg:w-full lg:max-w-[420px]">
            
            <CoinScene className="h-full w-full" />
          </div>
          <div className="mt-1 text-center lg:mt-2 lg:text-left">
            <p className="label-tech text-[10px] text-[#4b98ff] lg:text-xs">Busy Coin · MT5 scalping robot</p>
            <h1 className="font-display mt-2 hidden text-5xl font-bold tracking-tight lg:block xl:text-6xl">
              Real execution.<br /><span className="text-[#1E7BFF] glow-text">Hard limits.</span>
            </h1>
            <p className="mt-3 hidden text-base text-[#9aa4b2] lg:block">
              Connect your MT5 account. Real positions only — no sign-up or payment.
            </p>
            <div className="mt-5 hidden lg:block"><ModelLogos models={models} /></div>
          </div>
        </div>

        <div className="panel panel-blue rounded-3xl p-4 sm:p-6 lg:p-7" style={{ perspective: "1200px" }}>
          <div className="mb-3 flex items-center justify-between">
            <button type="button" onClick={onBack} disabled={busy} className="btn-ghost flex min-h-11 items-center gap-2 rounded-xl px-3 text-xs font-medium">
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </button>
            <span className="label-tech">Connect MT5</span>
          </div>

          <div className="mb-2 lg:hidden [&_div]:flex-nowrap [&_span]:text-[10px]"><ModelLogos models={models} /></div>

          <h2 className="font-display text-2xl font-semibold tracking-tight">Connect broker</h2>
          <p className="mt-1 text-sm text-[#9aa4b2]">Trading password is used once on the server and never stored.</p>

          <form onSubmit={submit} className="mt-3 space-y-3 sm:mt-6 sm:space-y-4" noValidate>
            <div>
              <label htmlFor="mt5-login" className="label-tech mb-2 block">MT5 account number</label>
              <input
                id="mt5-login" inputMode="numeric" autoComplete="off" className="input-dark font-mono-num"
                placeholder="e.g. 81234567" value={login} disabled={busy}
                onChange={(e) => setLogin(e.target.value.replace(/\s/g, ""))}
              />
            </div>

            <div>
              <label htmlFor="mt5-pass" className="label-tech mb-2 block">Trading password (not investor)</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" />
                <input
                  id="mt5-pass" type={showPass ? "text" : "password"} autoComplete="off"
                  className="input-dark pl-11 pr-12" placeholder="MT5 master password"
                  value={password} disabled={busy} onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button" aria-label={showPass ? "Hide password" : "Show password"}
                  onClick={() => setShowPass((s) => !s)}
                  className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white"
                >
                  {showPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div ref={boxRef} className="relative">
              <label htmlFor="mt5-server" className="label-tech mb-2 block">Broker server</label>
              <div className="relative">
                <Server className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" />
                <input
                  id="mt5-server" autoComplete="off" role="combobox" aria-expanded={showSuggest} aria-controls="server-list"
                  className="input-dark pl-11 font-mono-num" placeholder="Search broker server…"
                  value={server} disabled={busy}
                  onFocus={() => { if (suggestions.length) setShowSuggest(true); }}
                  onChange={(e) => { setServer(e.target.value); setShowSuggest(true); }}
                  onKeyDown={(e) => { if (e.key === "Escape") setShowSuggest(false); }}
                />
              </div>
              {showSuggest && suggestions.length > 0 && (
                <div id="server-list" role="listbox" className="absolute z-30 mt-2 max-h-60 w-full overflow-y-auto rounded-2xl border border-white/15 bg-[#080b11] p-2 shadow-2xl">
                  {suggestions.map((s) => (
                    <button
                      key={s.name} type="button" role="option" aria-selected={server === s.name}
                      onClick={() => { setServer(s.name); setShowSuggest(false); }}
                      className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-3 text-left hover:bg-[#1E7BFF]/15"
                    >
                      <span>
                        <span className="block font-mono-num text-sm text-white">{s.name}</span>
                        {s.company && <span className="block text-xs text-[#8c96a5]">{s.company}</span>}
                      </span>
                      <span className={`rounded-md px-2 py-0.5 text-[10px] uppercase tracking-wider ${s.kind === "demo" ? "bg-[#1E7BFF]/15 text-[#6fb1ff]" : s.kind === "live" ? "bg-[#ff4d5e]/15 text-[#ff8b96]" : "bg-white/10 text-white/60"}`}>
                        {s.kind}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {searchNote && <p className="mt-2 text-xs leading-relaxed text-[#8c96a5]">{searchNote}</p>}
              <p className="mt-2 text-xs text-[#8c96a5]">Exact case and hyphens as shown in MT5. Server search calls fxapis live; you may also type a custom server.</p>
            </div>

            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <input
                type="checkbox" checked={autoStart} disabled={busy}
                onChange={(e) => setAutoStart(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#1E7BFF]"
              />
              <span className="text-xs leading-relaxed text-white/85">
                Start robot after all 5 real checks pass <span className="text-[#8c96a5]">(live accounts still obey the Admin live-trading switch)</span>
              </span>
            </label>

            {error && (
              <div role="alert" className="rounded-xl border border-[#ff4d5e]/40 bg-[#ff4d5e]/10 p-3.5 text-sm leading-relaxed text-[#ffb3ba]">
                <strong className="font-semibold">Not connected. </strong>{error}
              </div>
            )}

            <button type="submit" disabled={busy} className="btn-primary flex min-h-13 w-full items-center justify-center gap-2 rounded-2xl px-5 py-3.5 text-base">
              {busy ? <><span className="spinner" /> Contacting broker…</> : <>Connect broker <ArrowRight className="h-4 w-4" /></>}
            </button>
          </form>

          <div className="mt-4 flex flex-col items-center justify-between gap-2 border-t border-white/10 pt-4 text-xs sm:flex-row">
            <span className="flex items-center gap-1.5 text-[#8c96a5]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#1E7BFF]" /> Connected only from MT5
            </span>
            <button type="button" onClick={onSkipDemo} className="min-h-11 font-medium text-[#6fb1ff] underline decoration-[#1E7BFF]/40 underline-offset-4 hover:text-white">
              <span className="whitespace-nowrap">Skip <span className="text-[#8c96a5] no-underline">(demo · no orders)</span></span>
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
