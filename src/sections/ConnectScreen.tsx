import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, Lock, Server, ShieldCheck } from "lucide-react";
import type { ModelBadgePair, ServerSuggestion } from "@contracts/bzcoyn";
import { apiFetch } from "@/lib/api";
import { BrandLogo } from "@/components/BrandBits";
import TickwirePanel, { useTickwireHealth } from "@/sections/TickwirePanel";

export default function ConnectScreen({
  models,
  onConnected,
  onSkipDemo,
  onBack,
  onCoinIntro,
}: {
  models: ModelBadgePair;
  onConnected: (accountId: string, autoStart: boolean) => void;
  onSkipDemo: () => void;
  onBack: () => void;
  onCoinIntro?: () => void;
}) {
  void models;
  void onCoinIntro;
  void onBack;
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [server, setServer] = useState("");
  const [autoStart, setAutoStart] = useState(false);
  const [suggestions, setSuggestions] = useState<ServerSuggestion[]>([]);
  const [showSuggest, setShowSuggest] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const { health: tw } = useTickwireHealth();
  const [forceFx, setForceFx] = useState(false);
  const useTw = Boolean(tw?.account?.connected) && !forceFx;

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setShowSuggest(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  useEffect(() => {
    if (useTw) return;
    const q = server.trim();
    setSuggestions([]);
    if (q.length < 2) {
      setSearchNote(null);
      return;
    }
    let on = true;
    const t = setTimeout(async () => {
      try {
        const r = await apiFetch<{ data: ServerSuggestion[] }>(`/api/broker/servers?q=${encodeURIComponent(q)}`);
        if (!on) return;
        setSuggestions(r.data || []);
        setSearchNote(r.data?.length ? null : "No matching servers. You can still type the exact name.");
      } catch (e) {
        if (on) setSearchNote(e instanceof Error ? e.message : "Server search unavailable.");
      }
    }, 280);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [server, useTw]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setShowSuggest(false);
    const clean = login.trim();
    if (!/^\d{4,20}$/.test(clean)) return setError("MT5 account number must be digits only, 4 to 20.");
    if (!password) return setError("Enter the MT5 trading password.");
    if (server.trim().length < 2) return setError("Enter the exact MT5 server name.");
    setBusy(true);
    try {
      const r = await apiFetch<{ accountId: string }>("/api/broker/connect", {
        method: "POST",
        body: JSON.stringify({ login: clean, password, server: server.trim(), autoStart }),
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
    <div className="mx-auto flex min-h-100dvh w-full max-w-[430px] flex-col bg-black px-4 pb-8 pt-5">
      <header className="flex items-center justify-between">
        <BrandLogo showTag />
        <span className="rounded-full border border-white/10 px-2.5 py-1 text-[10px] uppercase tracking-wider text-[#9aa4b2]">
          {useTw ? "Demo" : "MT5"}
        </span>
      </header>

      <div className="mt-6">
        <p className="text-[11px] uppercase tracking-[0.18em] text-[#6fb1ff]">BZCOYN AI</p>
        <h1 className="font-display mt-1 text-3xl font-semibold tracking-tight">Connect MT5</h1>
        <p className="mt-2 text-sm text-[#9aa4b2]">
          Same screen as the phone. No models here. The robot does not start until you press the button.
        </p>
      </div>

      <div className="panel panel-blue mt-5 rounded-3xl p-4">
        {useTw && tw ? (
          <TickwirePanel health={tw} onUseFxapis={() => setForceFx(true)} />
        ) : (
          <form onSubmit={submit} className="space-y-3" noValidate>
            <label className="block">
              <span className="label-tech mb-1.5 block">MT5 login</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                className="input-dark font-mono-num"
                placeholder="e.g. 297520401"
                value={login}
                disabled={busy}
                onChange={(e) => setLogin(e.target.value.replace(/\s/g, ""))}
              />
            </label>
            <label className="block">
              <span className="label-tech mb-1.5 block">Trading password</span>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" />
                <input
                  type={showPass ? "text" : "password"}
                  autoComplete="off"
                  className="input-dark pl-11 pr-12"
                  placeholder="MT5 master password"
                  value={password}
                  disabled={busy}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  aria-label={showPass ? "Hide password" : "Show password"}
                  onClick={() => setShowPass(!showPass)}
                  className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center text-white/60"
                >
                  {showPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </label>
            <div ref={boxRef} className="relative">
              <label className="block">
                <span className="label-tech mb-1.5 block">Server</span>
                <div className="relative">
                  <Server className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" />
                  <input
                    autoComplete="off"
                    role="combobox"
                    aria-expanded={showSuggest}
                    className="input-dark pl-11 font-mono-num"
                    placeholder="e.g. Exness-MT5Real9"
                    value={server}
                    disabled={busy}
                    onChange={(e) => {
                      setServer(e.target.value);
                      setShowSuggest(true);
                    }}
                  />
                </div>
              </label>
              {showSuggest && suggestions.length > 0 && (
                <div role="listbox" className="absolute z-30 mt-2 max-h-52 w-full overflow-y-auto rounded-2xl border border-white/15 bg-black p-2">
                  {suggestions.map((s) => (
                    <button
                      key={s.name}
                      type="button"
                      onClick={() => {
                        setServer(s.name);
                        setShowSuggest(false);
                      }}
                      className="flex w-full justify-between rounded-xl p-3 text-left text-xs hover:bg-[#1E7BFF]/15"
                    >
                      <span className="font-mono-num">{s.name}</span>
                      <span>{s.kind}</span>
                    </button>
                  ))}
                </div>
              )}
              {searchNote && <p className="mt-2 text-xs text-[#8c96a5]">{searchNote}</p>}
            </div>
            <label className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-3 text-xs">
              <input
                type="checkbox"
                checked={autoStart}
                disabled={busy}
                onChange={(e) => setAutoStart(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#1E7BFF]"
              />
              <span>Start the robot after the 5 checks. Off by default. A refresh will not start it.</span>
            </label>
            {error && (
              <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">
                <strong>Not connected. </strong>
                {error}
              </div>
            )}
            <button type="submit" disabled={busy} className="btn-primary min-h-13 w-full rounded-2xl px-5 py-3.5 text-base">
              {busy ? "Contacting broker…" : "Connect & start bot"}
            </button>
          </form>
        )}
        <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-3 text-[11px]">
          <span className="flex items-center gap-1.5 text-[#8c96a5]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#1E7BFF]" /> Password is not stored
          </span>
          <button type="button" onClick={onSkipDemo} className="min-h-11 text-[#6fb1ff] underline">
            Look around
          </button>
        </div>
      </div>
    </div>
  );
}
