import { useEffect, useMemo, useState } from "react";
import { Play, RefreshCw, Square } from "lucide-react";
import { apiFetch, fmtNum } from "@/lib/api";
import type { DeskBot, DeskPairAnalysis, DeskPosition, DeskSnapshot, DeskTfBias, DeskTfName } from "@/lib/deskTypes";
import { idleReason } from "@/lib/idleReason";
import { hardRefreshDesk } from "@/lib/hardRefresh";
import DeskChart from "@/sections/DeskChart";

export const DEFAULT_PAIRS = ["FXVOL20", "FXVOL60", "FLIPX4", "FLIPX5"] as const;
const TF_ORDER: DeskTfName[] = ["D", "H4", "H1", "M30", "M15", "M5", "M1"];
const PAIR_LABEL: Record<string, string> = {
  FXVOL20: "FX Vol 20",
  FXVOL60: "FX Vol 60",
  FLIPX4: "FlipX 4",
  FLIPX5: "FlipX 5",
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

function pairName(symbol: string, base?: string) {
  const key = (base || symbol).toUpperCase().replace(/[^A-Z0-9]/g, "");
  for (const pair of DEFAULT_PAIRS) {
    if (key.includes(pair)) return PAIR_LABEL[pair];
  }
  return PAIR_LABEL[key] || symbol;
}

function joburgClock() {
  return new Date().toLocaleTimeString("en-GB", { timeZone: "Africa/Johannesburg", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function biasWord(bias: DeskTfBias | null | undefined) {
  if (bias === "bull") return "BULL";
  if (bias === "bear") return "BEAR";
  return "—";
}

function isWeltrade(snapshot: DeskSnapshot | null) {
  const name = `${snapshot?.broker?.brokerName || ""} ${snapshot?.broker?.server || ""}`.toLowerCase();
  return name.includes("weltrade");
}

export default function TickwirePanel({ snapshot, fresh, dataError, onRefresh, onBotChange }: TickwirePanelProps) {
  const bot = snapshot?.bot ?? null;
  const live = Boolean(bot?.running);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [lot, setLot] = useState("0.01");
  const [autoLot, setAutoLot] = useState(false);
  const [dailyLoss, setDailyLoss] = useState("0");
  const [profitTarget, setProfitTarget] = useState("0");
  const [maxSymbols, setMaxSymbols] = useState("4");
  const [logsOpen, setLogsOpen] = useState(false);
  const [beNote, setBeNote] = useState<string | null>(null);
  const [emergencyOpen, setEmergencyOpen] = useState(false);
  const [closeOnEmergency, setCloseOnEmergency] = useState(false);
  const [openSymbol, setOpenSymbol] = useState<string | null>(null);
  const [clock, setClock] = useState(joburgClock);
  const [refreshing, setRefreshing] = useState(false);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const shownLot = live && bot?.lotSize ? String(bot.lotSize) : lot;
  const savedLoss = bot?.dailyLossAmount ?? 0;
  const savedTarget = bot?.target ?? 0;
  const savedSymbols = bot?.maxSymbols ?? 4;

  useEffect(() => {
    const t = window.setInterval(() => setClock(joburgClock()), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (bot?.maxSymbols) setMaxSymbols(String(bot.maxSymbols));
  }, [bot?.maxSymbols]);

  const figures = snapshot?.figures ?? null;
  const stats = snapshot?.stats ?? null;
  const positions = (snapshot?.positions ?? []).filter((p) => !hiddenIds.includes(p.id));
  const grouped = useMemo(() => {
    const map = new Map<string, DeskPosition[]>();
    for (const p of positions) {
      const key = pairName(p.symbol, p.base);
      map.set(key, [...(map.get(key) || []), p]);
    }
    return [...map.entries()];
  }, [positions]);
  const analysis = snapshot?.analysis?.pairs?.length ? snapshot.analysis.pairs : DEFAULT_PAIRS.map((pair) => ({
    pair, label: PAIR_LABEL[pair], bid: null, ask: null, frames: { D: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
  }));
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
          body: JSON.stringify({ symbols: [...DEFAULT_PAIRS], useAi: false, target: savedTarget || 0, mode: "hft", lotSize: shownLot || "0.01", autoLot, orders: 1, basket: 0, overall: 0, maxOpenLots: 0, maxMarginUsagePct: 0, maxDailyLossPct: 0, liveEnabled: false, multiOrder: false }),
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

  async function saveLimits(nextLoss = dailyLoss, nextTarget = profitTarget, nextSymbols = maxSymbols) {
    if (nextLoss === "" || nextTarget === "") return;
    const dailyLossAmount = Number(nextLoss) || 0;
    const target = Number(nextTarget) || 0;
    const symbolsN = Math.min(4, Math.max(1, Number(nextSymbols) || 4));
    try {
      const updated = await apiFetch<DeskBot>("/api/desk/bot/limits", {
        method: "POST",
        body: JSON.stringify({ dailyLossAmount, profitTarget: target, equity: figures?.equity ?? 0, maxSymbols: symbolsN }),
      });
      setMaxSymbols(String(symbolsN));
      setDailyLoss(String(dailyLossAmount));
      setProfitTarget(String(target));
      onBotChange(updated);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save the money limits.");
    }
  }

  async function closeOne(id: string) {
    setHiddenIds((ids) => ids.includes(id) ? ids : [...ids, id]);
    try {
      await apiFetch("/api/desk/positions/close", {
        method: "POST",
        body: JSON.stringify({ positionId: id, idempotencyKey: crypto.randomUUID() }),
        timeoutMs: 10_000,
      });
    } catch (e) {
      setHiddenIds((ids) => ids.filter((x) => x !== id));
      setErr(e instanceof Error ? e.message : "Could not close.");
    }
    void onRefresh();
  }

  async function closeAll() {
    const ids = (snapshot?.positions ?? []).map((p) => p.id);
    setHiddenIds(ids);
    try {
      const r = await apiFetch<{ closed: number; failed: number }>("/api/desk/positions/close-all", { method: "POST", body: JSON.stringify({}), timeoutMs: 20_000 });
      if (r.failed > 0) {
        setHiddenIds([]);
        setErr("Some trades did not close. The board is showing the broker list again.");
      }
    } catch (e) {
      setHiddenIds([]);
      setErr(e instanceof Error ? e.message : "Could not close all trades.");
    }
    void onRefresh();
  }

  async function emergency() {
    try {
      await apiFetch("/api/desk/bot/emergency", {
        method: "POST",
        body: JSON.stringify({ confirm: "ACCEPT", closePositions: closeOnEmergency }),
        timeoutMs: 20_000,
      });
      setEmergencyOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Emergency shutdown failed.");
    }
    void onRefresh();
  }

  async function decide(base: string, action: "allow" | "deny") {
    try {
      await apiFetch("/api/desk/bot/signal", { method: "POST", body: JSON.stringify({ base, action }), timeoutMs: 16_000 });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not answer that signal.");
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
  const weltrade = isWeltrade(snapshot);

  return (
    <div className="min-h-100dvh bg-black text-white">
      <div className="mx-auto w-full max-w-[1440px] px-3 pb-6 pt-3 lg:px-5">
        <header className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <img src="/brand/coyn-logo.png" alt="COYN POWER" className="h-9 w-9 shrink-0 object-contain" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-wide">COYN POWER 1.0</p>
              <p className="text-[10px] uppercase tracking-[0.18em] text-white/45">{fresh ? "Live" : "Connecting"}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="font-mono text-[12px] text-white/80">{clock}</p>
            <button type="button" disabled={refreshing} onClick={() => { setRefreshing(true); void hardRefreshDesk(); }} className="inline-flex items-center gap-1 rounded-full border border-white/15 px-2.5 py-1 text-[11px] text-white/75 disabled:opacity-50">
              <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <button type="button" onClick={() => setEmergencyOpen(true)} className="rounded-full border border-red-500/50 px-2.5 py-1 text-[11px] text-red-400">Emergency</button>
            <span className={`inline-block rounded-full border px-2.5 py-1 text-[11px] ${live ? "border-blue-500/50 text-blue-400" : "border-white/15 text-white/50"}`}>{live ? "Running" : "Idle"}</span>
          </div>
        </header>

        {emergencyOpen && (
          <div className="mt-3 rounded-2xl border border-red-500/40 bg-[#0b0b0b] p-3">
            <p className="text-sm font-semibold text-white">Emergency shutdown</p>
            <p className="mt-1 text-[12px] text-white/80">Accept stops new entries and automated trading, and cancels pending signals. Open trades stay open with their stop loss unless you also choose Close all. Deny cancels this action. Nothing happens before you accept.</p>
            <label className="mt-2 flex items-center gap-2 text-[12px] text-white">
              <input type="checkbox" checked={closeOnEmergency} onChange={(e) => setCloseOnEmergency(e.target.checked)} />
              Also close all open positions
            </label>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => void emergency()} className="flex-1 rounded-xl bg-red-600 py-2 text-sm font-semibold">Accept</button>
              <button type="button" onClick={() => setEmergencyOpen(false)} className="flex-1 rounded-xl border border-white/15 py-2 text-sm">Deny</button>
            </div>
          </div>
        )}

        <section className="mt-3 rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            <div>
              <p className="text-[10px] uppercase tracking-wider text-white/40">Balance</p>
              <p className="font-mono text-sm font-semibold">{money(figures?.balance, figures?.currency)}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-white/40">Equity</p>
              <p className="font-mono text-sm font-semibold text-blue-400">{money(figures?.equity, figures?.currency)}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-white/40">Open P&L</p>
              <p className={`font-mono text-sm font-semibold ${pnlColor}`}>{money(floating, figures?.currency)}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-white/40">Daily P&L</p>
              <p className={`font-mono text-sm font-semibold ${(stats?.todayNetProfit ?? 0) >= 0 ? "text-blue-400" : "text-red-400"}`}>{money(stats?.todayNetProfit, figures?.currency)}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-white/40">Risk</p>
              <p className="font-mono text-sm font-semibold">{savedLoss > 0 ? money(savedLoss, figures?.currency) : "Off"}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-white/40">Status</p>
              <p className="text-sm font-semibold">{live ? "Running" : "Idle"}</p>
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2 text-[11px] text-white/50">
            {weltrade && <img src="/brand/weltrade-logo.svg" alt="Weltrade" className="h-4 w-auto" />}
            <p>{snapshot?.broker?.login ? `#${snapshot.broker.login}` : "Account"} · {snapshot?.broker?.server || "Linked"} · {snapshot?.broker?.connected ? "connected" : "checking"}{snapshot?.broker?.isDemo ? " · demo" : ""}</p>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] text-white/60 sm:grid-cols-4">
            <label>Lot <input value={shownLot} onChange={(e) => setLot(e.target.value.replace(/[^0-9.]/g, ""))} disabled={live} className="mt-1 w-full rounded-lg border border-white/15 bg-black px-2 py-1.5 font-mono text-white" /></label>
            <label>Daily loss ($)<input value={dailyLoss || String(savedLoss)} onChange={(e) => setDailyLoss(e.target.value.replace(/[^0-9.]/g, ""))} onBlur={() => void saveLimits()} className="mt-1 w-full rounded-lg border border-white/15 bg-black px-2 py-1.5 font-mono text-white" /></label>
            <label>Profit target ($)<input value={profitTarget || String(savedTarget)} onChange={(e) => setProfitTarget(e.target.value.replace(/[^0-9.]/g, ""))} onBlur={() => void saveLimits()} className="mt-1 w-full rounded-lg border border-white/15 bg-black px-2 py-1.5 font-mono text-white" /></label>
            <label>Max symbols<input value={maxSymbols || String(savedSymbols)} onChange={(e) => setMaxSymbols(e.target.value.replace(/[^1-4]/g, "").slice(0, 1))} onBlur={() => void saveLimits()} className="mt-1 w-full rounded-lg border border-white/15 bg-black px-2 py-1.5 font-mono text-white" /></label>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button type="button" disabled={live} onClick={() => setAutoLot((v) => !v)} className={`rounded-lg border px-2 py-1.5 text-[11px] ${autoLot ? "border-blue-500 text-blue-400" : "border-white/15 text-white/50"}`}>Auto lot</button>
            <button type="button" onClick={() => void toggle()} disabled={busy} className={`flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-semibold ${live ? "bg-red-600 text-white" : "bg-blue-600 text-white"} disabled:opacity-50`}>
              {busy ? "Working…" : live ? <><Square className="h-4 w-4" /> Stop</> : <><Play className="h-4 w-4" /> Start</>}
            </button>
          </div>
          {(err || dataError) && <p className="mt-2 text-xs text-red-400">{err || dataError}</p>}
          {bot?.ai?.available && <p className="mt-2 text-[10px] text-white">{bot.ai.busy ? "AI reading this setup…" : (bot.ai.text || "AI key detected. It will read a setup, then stop.")}</p>}
        </section>

        <div className="mt-3 grid gap-3 lg:grid-cols-[1.7fr_1fr]">
          <div className="space-y-3">
            <DeskChart />
            <section className="rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
              <div className="flex items-baseline justify-between">
                <h2 className="text-sm font-semibold">Multi-timeframe</h2>
                <span className="text-[10px] uppercase tracking-wider text-white/35">Closed bars</span>
              </div>
              <div className="mt-2 grid grid-cols-7 text-center text-[9px] uppercase tracking-wider text-white/35">
                {TF_ORDER.map((tf) => <span key={tf}>{tf}</span>)}
              </div>
              <div className="mt-1 space-y-1.5">
                {analysis.map((row) => (
                  <div key={row.pair} className="grid grid-cols-[72px_1fr] items-center gap-2">
                    <p className="text-[11px] text-white/70">{row.label}</p>
                    <div className="grid grid-cols-7 text-center">
                      {TF_ORDER.map((tf) => {
                        const bias = row.frames?.[tf] ?? null;
                        const tone = bias === "bull" ? "text-blue-400" : bias === "bear" ? "text-red-400" : "text-white/25";
                        return <span key={tf} className={`font-mono text-[10px] ${tone}`}>{biasWord(bias)}</span>;
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <div className="space-y-3">
            <section className="rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
              <p className="text-sm font-semibold">{live ? "Scanning" : "Idle"}</p>
              <p className="mt-1 text-[11px] text-white/70">{idleReason({ running: live, phase: bot?.phase, lastTickAt: bot?.lastTickAt })}</p>
              <div className="mt-2 space-y-1.5">
                {analysis.map((row: DeskPairAnalysis) => {
                  const pending = bot?.pending?.find((s) => s.base === row.pair);
                  return (
                    <div key={row.pair} className="flex items-start justify-between gap-2 text-[11px]">
                      <span className="text-white/80">{row.label}</span>
                      <span className="text-right">
                        <span className="font-mono text-white">{row.bid ?? "—"}</span>
                        <span className="block text-white/50">{live ? (bot?.status?.[row.pair] || "Waiting") : "Idle"}</span>
                        {pending && (
                          <span className="mt-1 flex justify-end gap-1">
                            <button type="button" onClick={() => void decide(row.pair, "allow")} className="rounded border border-blue-500/50 px-1.5 py-0.5 text-blue-400">Allow</button>
                            <button type="button" onClick={() => void decide(row.pair, "deny")} className="rounded border border-white/15 px-1.5 py-0.5">Deny</button>
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Live trades</h2>
                <div className="flex gap-1.5">
                  <button type="button" onClick={() => void breakEven()} className="rounded-lg border border-white/15 px-2 py-1 text-[11px]">Break even</button>
                  <button type="button" onClick={() => void closeAll()} className="rounded-lg border border-red-500/40 px-2 py-1 text-[11px] text-red-400">Close all</button>
                </div>
              </div>
              <p className={`mt-1 font-mono text-sm ${pnlColor}`}>Floating {money(floating, figures?.currency)}</p>
              {beNote && <p className="mt-1 text-[11px] text-white/60">{beNote}</p>}
              <div className="mt-2 max-h-64 space-y-2 overflow-y-auto">
                {grouped.length === 0 && <p className="text-xs text-white/40">No open trades.</p>}
                {grouped.map(([name, rows]) => {
                  const pnl = rows.reduce((s, p) => s + p.netProfit, 0);
                  const lots = rows.reduce((s, p) => s + p.volume, 0);
                  const beCount = rows.filter((p) => p.stopLoss != null && ((p.side === "buy" && p.stopLoss >= p.openPrice) || (p.side === "sell" && p.stopLoss <= p.openPrice))).length;
                  const open = openSymbol === name;
                  return (
                    <div key={name} className="rounded-xl border border-white/10 p-2">
                      <button type="button" onClick={() => setOpenSymbol(open ? null : name)} className="flex w-full items-center justify-between text-left">
                        <span>
                          <span className="text-sm font-semibold">{name} · {rows.length} {rows.length === 1 ? "order" : "orders"}</span>
                          <span className="mt-0.5 block text-[10px] text-white/55">{lots.toFixed(2)} lot · BE {beCount}/{rows.length} · SL {rows.every((p) => p.stopLoss != null) ? "set" : "missing"}</span>
                        </span>
                        <span className={`font-mono text-sm ${pnl >= 0 ? "text-blue-400" : "text-red-400"}`}>{money(pnl, figures?.currency)}</span>
                      </button>
                      {open && rows.map((p) => (
                        <div key={p.id} className="mt-1 flex items-center justify-between text-[11px]">
                          <span><span className={p.side === "buy" ? "text-blue-400" : "text-red-400"}>{p.side}</span> {p.volume} · SL {p.stopLoss ?? "—"}</span>
                          <span className="flex items-center gap-2">
                            <span className={p.netProfit >= 0 ? "text-blue-400" : "text-red-400"}>{money(p.netProfit, figures?.currency)}</span>
                            <button type="button" onClick={() => void closeOne(p.id)} className="text-red-400">Close</button>
                          </span>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </section>

            <section>
              <button type="button" onClick={() => setLogsOpen((v) => !v)} className="text-sm font-semibold">Logs</button>
              {!logsOpen && <p className="mt-1 text-[11px] text-white/40">{logs.length === 1 ? "1 recent event" : logs.length ? `${logs.length} recent events` : "No logs yet."}</p>}
              {logsOpen && (
                <div className="mt-2 max-h-40 space-y-1 overflow-auto rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
                  {logs.length === 0 && <p className="text-xs text-white/40">No logs yet.</p>}
                  {logs.slice(0, 12).map((l, i) => (
                    <p key={`${l.at}-${i}`} className={`text-[11px] leading-relaxed ${l.kind === "error" ? "text-red-400" : l.kind === "trade" ? "text-blue-300" : "text-white/70"}`}>{l.text}</p>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
