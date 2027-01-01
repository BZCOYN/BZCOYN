import { useState } from "react";
import { Play, Square } from "lucide-react";
import { apiFetch, fmtNum } from "@/lib/api";
import type { DeskBot, DeskSnapshot } from "@/lib/deskTypes";

export const SCAN_PAIRS = ["FLIPX4", "FLIPX5", "FXVOL20", "FXVOL60", "SFXVOL40", "PAINX600", "GAINX600", "FLIPX1", "XAUUSD", "BTCUSD"] as const;
export const DEFAULT_PAIRS = ["FLIPX4", "FLIPX5", "FXVOL20", "FXVOL60", "SFXVOL40", "PAINX600", "GAINX600", "FLIPX1"] as const;
export const STRATS = [
  { id: "alchemist_msnr", label: "MSNR" },
  { id: "failure_wave_scalp", label: "Failure Wave" },
  { id: "crt_candle_range", label: "Candle Range" },
  { id: "trendline_break_pocket", label: "Trendline" },
  { id: "liquidity_sweep_trap", label: "Sweep" },
] as const;
const ALL_STRAT_IDS = STRATS.map((s) => s.id);

const LABELS: Record<string, string> = {
  FXVOL20: "FX Vol 20",
  FXVOL60: "FX Vol 60",
  PAINX600: "PainX 600",
  GAINX600: "GainX 600",
  FLIPX1: "FlipX 1",
  FLIPX4: "FlipX 4",
  FLIPX5: "FlipX 5",
  SFXVOL40: "SFX Vol 40",
  XAUUSD: "XAUUSD",
  BTCUSD: "BTCUSD",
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
  const [orders, setOrders] = useState("1");
  const [picked, setPicked] = useState<string[]>([...DEFAULT_PAIRS]);
  const [pairStrategies, setPairStrategies] = useState<Record<string, string[]>>(() => Object.fromEntries(DEFAULT_PAIRS.map((p) => [p, [...ALL_STRAT_IDS]])));
  const [maxLots, setMaxLots] = useState("1");
  const [maxMargin, setMaxMargin] = useState("30");
  const [liveEnabled, setLiveEnabled] = useState(false);
  const [closeOnEstop, setCloseOnEstop] = useState(false);
  const [multiOrder, setMultiOrder] = useState(true);
  const [gradeOrders, setGradeOrders] = useState({ "A+": "4", A: "3", B: "2", C: "1" });
  const [logsOpen, setLogsOpen] = useState(true);
  const [beNote, setBeNote] = useState<string | null>(null);
  const figures = snapshot?.figures ?? null;
  const stats = snapshot?.stats ?? null;
  const positions = snapshot?.positions ?? [];
  const floating = stats?.floatingProfit ?? null;
  const pnlColor = floating == null || floating === 0 ? "text-white" : floating > 0 ? "text-blue-400" : "text-red-400";

  function togglePair(p: string) {
    if (live) return;
    setPicked((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
    setPairStrategies((cur) => (cur[p] ? cur : { ...cur, [p]: [...ALL_STRAT_IDS] }));
  }

  function toggleStrat(pair: string, id: string) {
    if (live) return;
    setPairStrategies((cur) => {
      const now = cur[pair] || [...ALL_STRAT_IDS];
      const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
      return { ...cur, [pair]: next.length ? next : now };
    });
  }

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
        const symbols = picked.length ? picked : [...DEFAULT_PAIRS];
        const updated = await apiFetch<DeskBot>("/api/desk/bot/start", {
          method: "POST",
          body: JSON.stringify({ symbols, useAi: true, target: 0, mode: "hft", lotSize: lot || "0.01", autoLot, orders: Number(orders) || 1, basket: 0, overall: 0, pairStrategies, maxOpenLots: maxLots, maxMarginUsagePct: maxMargin, liveEnabled, multiOrder, gradeOrders: { "A+": Number(gradeOrders["A+"]) || 4, A: Number(gradeOrders.A) || 3, B: Number(gradeOrders.B) || 2, C: Number(gradeOrders.C) || 1 } }),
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

  async function emergency() {
    try {
      await apiFetch("/api/desk/bot/emergency", {
        method: "POST",
        body: JSON.stringify({ closeCoyn: closeOnEstop }),
        timeoutMs: 20_000,
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Emergency shutdown failed.");
    }
    void onRefresh();
  }

  async function breakEven() {
    setBeNote(null);
    try {
      const r = await apiFetch<{ moved: string[]; skipped: Array<{ id: string; symbol: string; reason: string }> }>("/api/desk/positions/breakeven", {
        method: "POST",
        body: JSON.stringify({}),
        timeoutMs: 20_000,
      });
      const skip = r.skipped?.length ? ` Skipped: ${r.skipped.map((s) => `${s.symbol} #${s.id} (${s.reason})`).join("; ")}` : "";
      setBeNote(`Moved ${r.moved?.length || 0}.${skip}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Break even failed.");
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
              <p className="mt-0.5 text-[11px] text-white/45">Choose pairs. Robot trades COYN setups.</p>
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
          <div className="mt-3 flex items-center gap-2 text-[11px] text-white/50">
            <label>
              Orders
              <input value={orders} onChange={(e) => setOrders(e.target.value.replace(/[^0-9]/g, ""))} disabled={live} className="ml-2 w-14 rounded-lg border border-white/15 bg-black px-2 py-1.5 font-mono text-white" />
            </label>
            <span className="text-white/35">max open at once</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-white/50">
            <label>
              Max lots
              <input value={maxLots} onChange={(e) => setMaxLots(e.target.value.replace(/[^0-9.]/g, ""))} disabled={live} className="ml-2 w-14 rounded-lg border border-white/15 bg-black px-2 py-1.5 font-mono text-white" />
            </label>
            <label>
              Max margin %
              <input value={maxMargin} onChange={(e) => setMaxMargin(e.target.value.replace(/[^0-9.]/g, ""))} disabled={live} className="ml-2 w-14 rounded-lg border border-white/15 bg-black px-2 py-1.5 font-mono text-white" />
            </label>
            <span className="text-white/35">0 = off</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-white/50">
            <button type="button" disabled={live} onClick={() => setLiveEnabled((v) => !v)} className={`rounded-lg border px-2 py-1.5 ${liveEnabled ? "border-red-500 text-red-400" : "border-white/15 text-white/50"}`}>
              {liveEnabled ? "Live trading ON" : "Live trading OFF"}
            </button>
            <span>{snapshot?.broker?.isDemo === false ? "Live account" : "Demo account"}</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-white/50">
            <button type="button" disabled={live} onClick={() => setMultiOrder((v) => !v)} className={`rounded-lg border px-2 py-1.5 ${multiOrder ? "border-blue-500 text-blue-400" : "border-white/15 text-white/50"}`}>
              {multiOrder ? "Multi-order ON" : "Multi-order OFF"}
            </button>
            {(["A+", "A", "B", "C"] as const).map((g) => (
              <label key={g}>
                {g}
                <input value={gradeOrders[g]} onChange={(e) => setGradeOrders((cur) => ({ ...cur, [g]: e.target.value.replace(/[^0-9]/g, "") }))} disabled={live} className="ml-1 w-10 rounded-lg border border-white/15 bg-black px-1 py-1 font-mono text-white" />
              </label>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {SCAN_PAIRS.map((p) => {
              const on = picked.includes(p);
              return (
                <button
                  key={p}
                  type="button"
                  disabled={live}
                  onClick={() => togglePair(p)}
                  className={`rounded-full border px-2 py-0.5 text-[10px] ${on ? "border-blue-500/30 text-blue-300" : "border-white/15 text-white/35"}`}
                >
                  {LABELS[p]}
                </button>
              );
            })}
          </div>
          {picked.map((pair) => (
            <div key={pair} className="mt-2">
              <p className="text-[10px] text-white/40">{LABELS[pair]} strategies</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {STRATS.map((s) => {
                  const on = (pairStrategies[pair] || ALL_STRAT_IDS).includes(s.id);
                  return (
                    <button key={s.id} type="button" disabled={live} onClick={() => toggleStrat(pair, s.id)} className={`rounded-full border px-2 py-0.5 text-[10px] ${on ? "border-blue-500/30 text-blue-300" : "border-white/15 text-white/35"}`}>
                      {s.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          <button type="button" onClick={() => void toggle()} disabled={busy} className={`mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold ${live ? "bg-red-600 text-white" : "bg-blue-600 text-white"} disabled:opacity-50`}>
            {busy ? "Working…" : live ? <><Square className="h-4 w-4" /> Stop</> : <><Play className="h-4 w-4" /> Start</>}
          </button>
          <button type="button" onClick={() => void breakEven()} className="mt-2 flex min-h-10 w-full items-center justify-center rounded-xl border border-white/15 text-sm text-white/80">
            Break even
          </button>
          <button type="button" onClick={() => void emergency()} className="mt-2 flex min-h-10 w-full items-center justify-center rounded-xl border border-red-500/40 text-sm text-red-400">
            Emergency shutdown
          </button>
          <label className="mt-2 flex items-center gap-2 text-[11px] text-white/45">
            <input type="checkbox" checked={closeOnEstop} onChange={(e) => setCloseOnEstop(e.target.checked)} />
            Also close all COYN positions
          </label>
          {beNote && <p className="mt-2 text-xs text-white/50">{beNote}</p>}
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
                  <p className="text-[11px] text-white/40">{p.volume} · {p.openPrice} · SL {p.stopLoss ?? "—"} · TP {p.takeProfit ?? "—"}</p>
                  <p className="text-[11px] text-white/35">{p.strategy || "manual / other"}{p.grade ? ` · ${p.grade}` : ""}</p>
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
