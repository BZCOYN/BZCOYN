import { useState } from "react";
import { useNavigate } from "react-router";
import { apiFetch } from "@/lib/api";

export default function Home() {
  const nav = useNavigate();
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setMsg(null);
    try {
      const r = await apiFetch<{ ok: boolean; message?: string }>(mode === "signup" ? "/api/auth/signup" : "/api/auth/login", {
        method: "POST", body: JSON.stringify({ email, password }), timeoutMs: 12_000,
      });
      setMsg(mode === "signup" ? (r.message || "Account created. You can log in now.") : "Logged in. Open the desk.");
      setPassword("");
      if (mode === "signup") setMode("login");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not reach the account service.");
    } finally { setBusy(false); }
  }

  return (
    <div className="mx-auto flex min-h-100dvh w-full max-w-[640px] flex-col px-3 pt-6">
      <header className="flex items-center gap-2.5">
        <img src="/brand/bzcoyn-logo-transparent.svg" alt="BZCOYN" className="h-9 w-9 rounded-full object-contain" />
        <div>
          <p className="font-display text-sm font-bold text-white">BZCOYN <span className="text-white">AI</span></p>
          <p className="font-mono-num text-[9px] uppercase tracking-[0.2em] text-[#8a8a8a]">Intelligence in motion</p>
        </div>
      </header>

      <main className="mt-10 flex flex-1 flex-col">
        <h1 className="font-display text-3xl font-bold text-white">Your trading desk.</h1>
        <p className="mt-2 text-sm text-[#9a9a9a]">Create an account, or open the desk if you already have access.</p>

        <div className="panel mt-6 rounded-3xl p-4">
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => { setMode("signup"); setMsg(null); }} className={`min-h-[42px] rounded-xl text-xs font-semibold ${mode === "signup" ? "bg-white text-black" : "border border-white/10 text-[#9a9a9a]"}`}>Sign up</button>
            <button type="button" onClick={() => { setMode("login"); setMsg(null); }} className={`min-h-[42px] rounded-xl text-xs font-semibold ${mode === "login" ? "bg-white text-black" : "border border-white/10 text-[#9a9a9a]"}`}>Log in</button>
          </div>
          <form onSubmit={submit} className="mt-3 space-y-2">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="Email" className="w-full rounded-xl border border-white/10 bg-black/50 px-3 py-3 text-sm text-white" />
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} placeholder="Password" className="w-full rounded-xl border border-white/10 bg-black/50 px-3 py-3 text-sm text-white" />
            <button type="submit" disabled={busy} className="btn-primary flex min-h-[46px] w-full items-center justify-center rounded-2xl text-sm font-bold">{busy ? "Working…" : mode === "signup" ? "Create account" : "Log in"}</button>
          </form>
          {msg && <p className="mt-2 text-xs text-[#9a9a9a]">{msg}</p>}
        </div>

        <button type="button" onClick={() => nav("/desk")} className="btn-primary mt-4 flex min-h-[50px] w-full items-center justify-center rounded-2xl text-sm font-bold">Open desk</button>
      </main>
    </div>
  );
}
