import { useEffect, useRef, useState } from "react";
import { ArrowRight, Eye, EyeOff, Lock, ShieldCheck, Zap } from "lucide-react";
import { apiFetch, ApiClientError, setDeskToken } from "@/lib/api";
import { BrandLogo } from "@/components/BrandBits";

/**
 * Access-code-only entry. The linked MT5 demo account is already configured on the server;
 * there is no MT5 login/password/server form, OAuth or PIN flow here.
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
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"code" | "login" | "signup">("code");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (window.matchMedia("(min-width: 640px)").matches) inputRef.current?.focus();
  }, []);


  async function account(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null); setNote(null);
    try {
      const r = await apiFetch<{ ok: boolean; message?: string }>(mode === "signup" ? "/api/auth/signup" : "/api/auth/login", {
        method: "POST", body: JSON.stringify({ email, password }), timeoutMs: 12_000,
      });
      if (mode === "signup") { setNote(r.message || "Account created. You can log in now."); setMode("login"); }
      else setNote("Logged in. Enter your access code to open the desk.");
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reach the account service.");
    } finally { setBusy(false); }
  }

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
      if (err instanceof ApiClientError && err.status === 503) setError(err.message);
      else if (err instanceof ApiClientError && (err.status === 401 || err.status === 429)) setError(err.message);
      else setError(err instanceof Error ? err.message : "Could not verify the code. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-100dvh w-full max-w-[430px] flex-col px-4 pb-8 pt-6">
      <header className="flex items-center justify-between">
        <BrandLogo showTag />
        <span className="flex items-center gap-1.5 rounded-full border border-[#00F48E]/30 bg-[#00F48E]/[0.08] px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-[#00F48E]">
          <Zap className="h-3 w-3" /> MT5
        </span>
      </header>

      <main className="mt-12 flex flex-1 flex-col justify-center">
        <p className="font-mono-num text-[11px] uppercase tracking-[0.2em] text-[#00F48E]">Your trading workspace</p>
        <h1 className="font-display mt-2 text-4xl font-bold leading-tight tracking-tight text-white">Welcome back.</h1>
        <p className="mt-3 text-sm leading-relaxed text-[#8fb3a0]">
          Your demo MT5 account is linked. Enter your access code once to open the bot desk.
        </p>


        <div className="mt-6 grid grid-cols-3 gap-2">
          {(["code", "login", "signup"] as const).map((m) => (
            <button key={m} type="button" onClick={() => { setMode(m); setError(null); setNote(null); }}
              className={`min-h-[40px] rounded-xl text-xs font-semibold ${mode === m ? "bg-[#00F48E] text-black" : "border border-white/10 text-[#8fb3a0]"}`}>
              {m === "code" ? "Access code" : m === "login" ? "Log in" : "Sign up"}
            </button>
          ))}
        </div>
        {note && <p className="mt-3 text-xs text-[#00F48E]">{note}</p>}

        <form onSubmit={mode === "code" ? submit : account} className="panel panel-green mt-4 rounded-3xl p-5" noValidate>
          <div className="flex items-center justify-between">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#00F48E]/25 bg-[#00F48E]/10 text-[#00F48E]">
              <Lock className="h-5 w-5" />
            </span>
            <span className="flex items-center gap-1.5 text-[11px] text-[#8fb3a0]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#00F48E]" /> Owner access only
            </span>
          </div>


          {mode !== "code" && (
            <>
              <h2 className="font-display mt-5 text-xl font-semibold text-white">{mode === "signup" ? "Create account" : "Log in"}</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-[#8fb3a0]">Email and password. Sign up is free. The desk still needs your access code after you log in.</p>
              <label className="mt-4 block text-[11px] text-[#8fb3a0]">Email
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required className="mt-1 w-full rounded-xl border border-white/10 bg-black/50 px-3 py-3 text-sm text-white" />
              </label>
              <label className="mt-3 block text-[11px] text-[#8fb3a0]">Password
                <input type={show ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} className="mt-1 w-full rounded-xl border border-white/10 bg-black/50 px-3 py-3 text-sm text-white" />
              </label>
            </>
          )}
          {mode === "code" && <h2 className="font-display mt-5 text-xl font-semibold text-white">Enter access code</h2>}
          {mode === "code" && <p className="mt-1.5 text-xs leading-relaxed text-[#8fb3a0]">
            This device stays unlocked for 90 days and returns straight to your desk. Leaving the app never restarts the bot.
          </p>

          {mode === "code" && <label className="mt-5 block">
            <span className="label-tech mb-2 block">Access code</span>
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
                className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-[#8fb3a0] hover:text-[#00F48E]"
              >
                {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </label>}

          {error && (
            <div id="unlock-error" role="alert" className="mt-3 rounded-xl border border-[#ff4d5e]/40 bg-[#ff4d5e]/10 p-3 text-xs leading-relaxed text-[#ffb4bc]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || (mode === "code" ? !code.trim() : !email.trim() || password.length < 6)}
            className="btn-primary mt-5 flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl px-5 text-[15px]"
          >
            {busy ? <><span className="spinner" /> Working…</> : mode === "signup" ? <>Create account <ArrowRight className="h-4 w-4" /></> : mode === "login" ? <>Log in <ArrowRight className="h-4 w-4" /></> : <>Open bot desk <ArrowRight className="h-4 w-4" /></>}
          </button>

          {checkingSession && (
            <p className="mt-3 text-center font-mono-num text-[11px] text-[#6fa88b]">Checking for an existing session…</p>
          )}
        </form>

        <div className="mt-4 grid grid-cols-3 gap-2">
          <div className="panel rounded-2xl p-3"><p className="label-tech text-[9px]">Engine</p><p className="mt-1.5 text-xs font-semibold text-[#00F48E]">MT5 Demo</p></div>
          <div className="panel rounded-2xl p-3"><p className="label-tech text-[9px]">Pairs</p><p className="mt-1.5 text-xs font-semibold text-white">Gold · BTC</p></div>
          <div className="panel rounded-2xl p-3"><p className="label-tech text-[9px]">Session</p><p className="mt-1.5 text-xs font-semibold text-white">Persistent</p></div>
        </div>
      </main>

      <footer className="mt-10 text-center font-mono-num text-[10px] uppercase tracking-[0.22em] text-[#5d806e]">
        BZCOYN AI · Your intelligence edge
      </footer>
    </div>
  );
}
