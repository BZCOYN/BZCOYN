import { useState } from "react";
import { Play, Square } from "lucide-react";
import { apiFetch, fmtNum } from "@/lib/api";
import type { DeskBot, DeskSnapshot } from "@/lib/deskTypes";

export const SCAN_PAIRS = ["FXVOL20", "FXVOL60", "PAINX600", "GAINX600", "FLIPX4", "FLIPX5", "SFXVOL40"] as const;

const LABELS: Record<string, string> = {
  FXVOL20: "FX Vol 20",
  FXVOL60: "FX Vol 60",
  PAINX600: "PainX 600",
  GAINX600: "GainX 600",
  FLIPX4: "FlipX 4",
  FLIPX5: "FlipX 5",
  SFXVOL40: "SFX Vol 40",
};

export interface TickwirePanelProps {
  snapshot: DeskSnapshot | null;
  fresh: boolean;
  syncing: boolean;
  dataError: string | null;
  onRefresh: () => Promise<void>;
  onBotChange: (bot: DeskBot) => void;
  onLocked: () => void;
}

function money(n: number | null | undefined, currency?: string | null) {
  if (n == null || !Number.isFinite(n)) return "—";
  const sym = currency === "ZAR" ? "R" : currency === "USD" ? "$" : "";
  const abs = `${sym}${fmtNum(Math.abs(n))}`;
  return n < 0 ? `-${abs}` : abs;
}

export default function TickwirePanel({ snapshot, fresh, syncing, dataError, onRefresh, onBotChange }: TickwirePanelProps) {
  const bot = snapshot?.bot ?? null;
  const live = Boolean(bot?.running);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [lot, setLot] = useState("0.01");
  const [autoLot, setAutoLot] = useState(false);
  const [logsOpen, setLogsOpen] = useState(true);
  const figures = snapshot?.figures ?? null;
  const stats = snapshot?.stats ?? null;
  const positions = snapshot?.positions ?? [];
  const floating = stats?.floatingProfit ?? null;
  const pnlColor = floating == null || floating === 0 ? "text-white" : floating > 0 ? "text-blue-400" : "text-red-400";

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      if (live) {
        const updated = await apiFetch<DeskBot>("/api/desk/bot/stop", {
          method: "POST",
          body: JSON.stringify({ reason: "Stopped." }),
          timeoutMs: 12_000,
        });
        onBotChange(updated);
      } else {
        const updated = await apiFetch<DeskBot>("/api/desk/bot/start", {
          method: "POST",
          body: JSON.stringify({ symbols: [...SCAN_PAIRS], useAi: true, target: 0, mode: "hft", lotSize: lot || "0.01", autoLot, orders: 1, basket: 0, overall: 0 }),
          timeoutMs: 16_000,
        });
        onBotChange(updated);
      }
      await onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Bot request failed.");
      try { await onRefresh(); } catch { /* ignore */ }
    } finally {
      setBusy(false);
    }
  }

  async function closeOne(id: string) {
    try {
      await apiFetch("/api/desk/positions/close", {
        method: "POST",
        body: JSON.stringify({ positionId: id, idempotencyKey: crypto.randomUUID() }),
        timeoutMs: 10_000,
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not close.");
    }
    void onRefresh();
  }

  const logs = bot?.log || [];

  return (
    <div className="min-h-100dvh bg-black text-white">
      <div className="mx-auto w-full max-w-[560px] px-3 pb-10 pt-4">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <img src="/brand/coyn-logo.png" alt="COYN" className="h-10 w-10 rounded-full object-cover" />
            <div>
              <p className="text-sm font-semibold tracking-wide">COYN</p>
              <p className="text-[10px] uppercase tracking-[0.18em] text-white/45">{fresh ? (syncing ? "Updating" : "Live") : "Connecting"}</p>
            </div>
          </div>
          <span className={`rounded-full border px-2.5 py-1 text-[11px] ${live ? "border-blue-500/50 text-blue-400" : "border-white/15 text-white/50"}`}>
            {live ? "Running" : "Idle"}
          </span>
        </header>

        <section className="mt-4 grid grid-cols-3 gap-2">
          <div className="rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
            <p className="text-[10px] uppercase tracking-wider text-white/40">Balance</p>
            <p className="mt-1 font-mono text-sm font-semibold">{money(figures?.balance, figures?.currency)}</p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
            <p className="text-[10px] uppercase tracking-wider text-white/40">Equity</p>
            <p className="mt-1 font-mono text-sm font-semibold text-blue-400">{money(figures?.equity, figures?.currency)}</p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
            <p className="text-[10px] uppercase tracking-wider text-white/40">Open P&L</p>
            <p className={`mt-1 font-mono text-sm font-semibold ${pnlColor}`}>{money(floating, figures?.currency)}</p>
          </div>
        </section>

        <p className="mt-2 text-[11px] text-white/40">
          {snapshot?.broker?.login ? `#${snapshot.broker.login}` : "Account"} · {snapshot?.broker?.server || "Linked"} · {snapshot?.broker?.connected ? "connected" : "checking"}
        </p>

        <section className="mt-4 rounded-2xl border border-white/10 bg-[#0b0b0b] p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold">Start</p>
              <p className="mt-0.5 text-[11px] text-white/45">Robot picks the pair. You do not choose.</p>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-white/50">
              <label>
                Lot
                <input value={lot} onChange={(e) => setLot(e.target.value.replace(/[^0-9.]/g, ""))} disabled={live} className="ml-2 w-16 rounded-lg border border-white/15 bg-black px-2 py-1.5 font-mono text-white" />
              </label>
              <button
                type="button"
                disabled={live}
                onClick={() => setAutoLot((v) => !v)}
                className={`rounded-lg border px-2 py-1.5 ${autoLot ? "border-blue-500 text-blue-400" : "border-white/15 text-white/50"}`}
                title="Raise the lot as the balance grows"
              >
                Auto
              </button>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {SCAN_PAIRS.map((p) => (
              <span key={p} className="rounded-full border border-blue-500/30 px-2 py-0.5 text-[10px] text-blue-300">{LABELS[p]}</span>
            ))}
          </div>
          <button type="button" onClick={() => void toggle()} disabled={busy} className={`mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold ${live ? "bg-red-600 text-white" : "bg-blue-600 text-white"} disabled:opacity-50`}>
            {busy ? "Working…" : live ? <><Square className="h-4 w-4" /> Stop</> : <><Play className="h-4 w-4" /> Start</>}
          </button>
          {(err || dataError) && <p className="mt-2 text-xs text-red-400">{err || dataError}</p>}
        </section>

        <section className="mt-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Live trades</h2>
            <span className="text-[11px] text-white/40">{positions.length}</span>
          </div>
          <div className="mt-2 space-y-2">
            {positions.length === 0 && <p className="rounded-2xl border border-white/10 bg-[#0b0b0b] px-3 py-4 text-xs text-white/40">No open trades.</p>}
            {positions.map((p) => (
              <div key={p.id} className="flex items-center justify-between rounded-2xl border border-white/10 bg-[#0b0b0b] px-3 py-3">
                <div>
                  <p className="text-sm font-semibold">{p.symbol} <span className={p.side === "buy" ? "text-blue-400" : "text-red-400"}>{p.side}</span></p>
                  <p className="text-[11px] text-white/40">{p.volume} · {p.openPrice}</p>
                </div>
                <div className="text-right">
                  <p className={`font-mono text-sm ${p.netProfit >= 0 ? "text-blue-400" : "text-red-400"}`}>{money(p.netProfit, figures?.currency)}</p>
                  <button type="button" onClick={() => void closeOne(p.id)} className="mt-1 text-[11px] text-red-400">Close</button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-4">
          <button type="button" onClick={() => setLogsOpen((v) => !v)} className="text-sm font-semibold">Logs</button>
          {logsOpen && (
            <div className="mt-2 max-h-64 space-y-1 overflow-auto rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
              {logs.length === 0 && <p className="text-xs text-white/40">No logs yet.</p>}
              {logs.map((l, i) => (
                <p key={`${l.at}-${i}`} className={`text-[11px] leading-relaxed ${l.kind === "error" ? "text-red-400" : l.kind === "trade" ? "text-blue-300" : "text-white/60"}`}>
                  {l.text}
                </p>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
