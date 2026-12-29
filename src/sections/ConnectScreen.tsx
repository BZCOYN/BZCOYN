import { useEffect, useState } from "react";
import EagleWayScene from "../components/EagleWayScene";
import { setDeskToken } from "../lib/deskAuth";

export default function ConnectScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewAvailable, setPreviewAvailable] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch("/api/desk/session", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { previewAvailable?: boolean } | null) => {
        if (alive && d?.previewAvailable) setPreviewAvailable(true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/desk/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-bzcoyn-request": "1" },
        credentials: "same-origin",
        body: JSON.stringify({ code: code.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setError(data.error || "Access code rejected.");
        return;
      }
      setDeskToken(data.token);
      onUnlocked();
    } catch {
      setError("Could not reach the desk server. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  }

  async function openPreview() {
    if (previewBusy) return;
    setPreviewBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/desk/preview", {
        method: "POST",
        headers: { "x-bzcoyn-request": "1" },
        credentials: "same-origin",
      });
      const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setError(data.error || "Preview is only available when no broker account is linked.");
        return;
      }
      setDeskToken(data.token);
      onUnlocked();
    } catch {
      setError("Preview request failed.");
    } finally {
      setPreviewBusy(false);
    }
  }

  return (
    <div className="min-h-[100dvh] bg-black text-white flex justify-center">
      <div className="w-full max-w-[430px] px-5 pt-8 pb-10 flex flex-col gap-5">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[#00F48E]">BZCOYN</div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">Eagle Way Scalper</h1>
          </div>
          <span className="rounded-full border border-[#00F48E]/30 bg-[#00F48E]/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#00F48E]">
            Demo MT5
          </span>
        </div>

        <EagleWayScene mode="respect" compact />

        <p className="text-sm leading-relaxed text-zinc-400">
          Rectangle zones on D1/H4/H1, confirmed on M1. One clean position per pair, 0.01 lot max, stop-loss always attached, news blackout and a 3% daily loss lock.
        </p>

        <form onSubmit={submit} className="rounded-3xl border border-white/10 bg-zinc-950 p-4 space-y-3">
          <label htmlFor="access-code" className="block text-xs font-medium text-zinc-300">
            Desk access code
          </label>
          <input
            id="access-code"
            type="password"
            autoComplete="current-password"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Enter access code"
            className="w-full rounded-2xl border border-white/15 bg-black px-4 py-3 text-base text-white placeholder:text-zinc-600 focus:border-[#00F48E] focus:outline-none"
          />
          {error ? <p className="text-xs text-[#ff4d5e]">{error}</p> : null}
          <button
            type="submit"
            disabled={busy || !code.trim()}
            className="w-full rounded-2xl bg-[#00F48E] py-3.5 text-sm font-bold text-black transition disabled:opacity-40"
          >
            {busy ? "Checking…" : "Unlock desk"}
          </button>
          <p className="text-[11px] leading-relaxed text-zinc-500">
            Access stays signed on this device for 90 days. Your broker login never touches this website — only the server talks to Tickwire.
          </p>
        </form>

        {previewAvailable ? (
          <div className="rounded-3xl border border-[#00F48E]/25 bg-[#00F48E]/[0.04] p-4 space-y-2">
            <div className="text-xs font-semibold text-[#00F48E]">3D preview build (no broker linked)</div>
            <p className="text-[11px] leading-relaxed text-zinc-400">
              This server has no Tickwire key, so order routing is off. Open the desk to inspect the 3D zone model and scalper rules. The Start button stays locked for real orders.
            </p>
            <button
              type="button"
              onClick={openPreview}
              disabled={previewBusy}
              className="w-full rounded-2xl border border-[#00F48E]/40 py-2.5 text-xs font-semibold text-[#00F48E] disabled:opacity-50"
            >
              {previewBusy ? "Opening…" : "Preview 3D desk (no broker connected)"}
            </button>
          </div>
        ) : null}

        <div className="grid grid-cols-3 gap-2 text-center">
          {[
            { top: "0.01 max", sub: "Hard lot cap" },
            { top: "Gold · BTC · JPY", sub: "3 pairs scanned" },
            { top: "SL · News · 3%", sub: "Hard protections" },
          ].map((c) => (
            <div key={c.top} className="rounded-2xl border border-white/10 bg-zinc-950 px-2 py-2.5">
              <div className="text-[11px] font-bold text-[#00F48E]">{c.top}</div>
              <div className="mt-0.5 text-[10px] text-zinc-500">{c.sub}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
