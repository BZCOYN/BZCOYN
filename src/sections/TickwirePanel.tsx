import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Cpu, Eye, EyeOff, Lock, LogOut, Play, ShieldCheck, Square, Target, X, Zap } from "lucide-react";
import { apiFetch, fmtNum } from "@/lib/api";
import type { DeskBot, DeskPosition, DeskSnapshot } from "@/lib/deskTypes";


const PAIRS = ["XAUUSD", "BTCUSD"] as const;
const PREFS_KEY = "bzcoyn_desk_prefs_v1";

type Prefs = { pick: string[]; useAi: boolean; target: string; hideNumbers: boolean; lotSize: string; orders: string };
function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Prefs>;
      const pick = Array.isArray(p.pick) ? p.pick.filter((x) => x === "XAUUSD" || x === "BTCUSD") : ["XAUUSD", "BTCUSD"];
      return {
        pick: pick.length ? pick : ["XAUUSD", "BTCUSD"], useAi: Boolean(p.useAi),
        target: typeof p.target === "string" ? p.target : "100", hideNumbers: Boolean(p.hideNumbers),
        lotSize: typeof p.lotSize === "string" && p.lotSize ? p.lotSize : "0.10",
        orders: typeof p.orders === "string" && p.orders ? p.orders : "1",
      };
    }
  } catch { /* ignore */ }
  return { pick: ["XAUUSD", "BTCUSD"], useAi: false, target: "100", hideNumbers: false, lotSize: "0.10", orders: "1" };
}

function pairLogo(base: string): string {
  return base.toUpperCase().includes("BTC") ? "/brand/btc.svg" : "/brand/xau.svg";
}

function moneySymbol(currency?: string | null): string {
  if (currency === "ZAR") return "R";
  if (currency === "USD") return "$";
  return currency ? `${currency} ` : "";
}

export interface TickwirePanelProps {
  snapshot: DeskSnapshot | null;
  fresh: boolean;
  syncing: boolean;
  dataError: string | null;
  onRefresh: () => Promise<void>;
  onBotChange: (bot: DeskBot) => void;
  onLocked: () => void;
}

export default function TickwirePanel({ snapshot, fresh, syncing, dataError, onRefresh, onBotChange, onLocked }: TickwirePanelProps) {
  const bot = snapshot?.bot ?? null;
  const live = Boolean(bot?.running);
  const [initialPrefs] = useState<Prefs>(loadPrefs);
  const [overrides, setOverrides] = useState<Partial<Prefs>>({});
  const [hideNumbers, setHideNumbers] = useState<boolean>(() => loadPrefs().hideNumbers);
  const [mode, setMode] = useState<"scalp" | "hft">("scalp");
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [busyBot, setBusyBot] = useState(false);
  const [busyTarget, setBusyTarget] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const pick = overrides.pick ?? (bot?.symbols?.length ? bot.symbols : initialPrefs.pick);
  const useAi = overrides.useAi ?? bot?.useAi ?? initialPrefs.useAi;
  const target = overrides.target ?? (bot && bot.target > 0 ? String(bot.target) : initialPrefs.target);
  const lotSize = overrides.lotSize ?? bot?.lotSize ?? initialPrefs.lotSize;
  const orders = overrides.orders ?? (bot?.orders != null ? String(bot.orders) : initialPrefs.orders);

  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ pick, useAi, target, hideNumbers, lotSize, orders } satisfies Prefs)); } catch { /* ignore */ }
  }, [pick, useAi, target, hideNumbers, lotSize, orders]);



  useEffect(() => {
    if (!confirmDisconnect) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !disconnecting) setConfirmDisconnect(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmDisconnect, disconnecting]);

  const broker = snapshot?.broker ?? null;
  const figures = snapshot?.figures ?? null;
  const stats = snapshot?.stats ?? null;
  const positions = snapshot?.positions ?? [];
  const currency = figures?.currency || "ZAR";
  const sym = moneySymbol(currency);
  const targetNum = Number(target) || 0;
  const progress = targetNum > 0 ? Math.max(0, Math.min(100, (Math.max(0, stats?.floatingProfit ?? 0) / targetNum) * 100)) : 0;
  const targetDirty = snapshot ? Number(target || 0) !== Number(snapshot.bot.target || 0) : false;

  const formatMoney = (n: number | null | undefined, signed = false) => {
    if (hideNumbers || n == null || !Number.isFinite(n)) return hideNumbers ? "••••" : "—";
    const abs = `${sym}${fmtNum(Math.abs(n))}`;
    if (signed) return n > 0 ? `+${abs}` : n < 0 ? `-${abs}` : abs;
    return abs;
  };

  const floating = stats?.floatingProfit ?? null;
  const profitColor = floating == null || floating === 0 ? "text-white" : floating > 0 ? "text-[#00F48E]" : "text-[#ff5d6d]";
  const winRateColor = stats?.winRate == null ? "text-white" : stats.winRate >= 50 ? "text-[#00F48E]" : "text-[#ff5d6d]";
  const closedTrades = stats?.closedToday ?? null;

  function togglePair(base: string) {
    if (live) return;
    setOverrides((o) => {
      const prev = o.pick ?? (bot?.symbols?.length ? bot.symbols : initialPrefs.pick);
      const on = prev.includes(base);
      if (on && prev.length === 1) return { ...o, pick: prev }; // keep at least one pair selected
      const nextPick = on ? prev.filter((x) => x !== base) : [...prev, base];
      return { ...o, pick: nextPick };
    });
  }

  
  async function resetDesk() {
    if (!window.confirm("Reset this session? Open trades stay open. Trades, P&L and win rate start fresh from now.")) return;
    setBusyBot(true);
    setActionErr(null);
    try {
      await apiFetch("/api/desk/bot/reset", { method: "POST", body: "{}" });
      await onRefresh();
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Reset failed");
    } finally {
      setBusyBot(false);
    }
  }


  async function toggleBot() {
    if (busyBot) return;
    setActionErr(null);
    setBusyBot(true);
    try {
      if (live) {
        const updated = await apiFetch<DeskBot>("/api/desk/bot/stop", {
          method: "POST",
          body: JSON.stringify({ reason: "Robot stopped by you. Pending stops cancelled; open trades keep their SL." }),
          timeoutMs: 12_000,
        });
        onBotChange(updated);
      } else {
        const updated = await apiFetch<DeskBot>("/api/desk/bot/start", {
          method: "POST",
          body: JSON.stringify({ symbols: pick, useAi: true, target: Number(target) || 0, mode, lotSize: lotSize || "0.10", orders: Number(orders) || 1 }),
          timeoutMs: 16_000,
        });
        onBotChange(updated);
      }
      await onRefresh();
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Bot request failed. Refreshing state…");
      try { await onRefresh(); } catch { /* ignore */ }
    } finally {
      setBusyBot(false);
    }
  }

  async function saveTarget() {
    if (busyTarget || !targetDirty) return;
    setActionErr(null);
    setBusyTarget(true);
    try {
      const updated = await apiFetch<DeskBot>("/api/desk/bot/target", {
        method: "POST",
        body: JSON.stringify({ target: Number(target) || 0 }),
        timeoutMs: 10_000,
      });
      onBotChange(updated);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Could not update target.");
    } finally {
      setBusyTarget(false);
    }
  }

  async function closePosition(id: string) {
    if (closingId) return;
    setActionErr(null);
    setClosingId(id);
    try {
      await apiFetch("/api/desk/positions/close", {
        method: "POST",
        body: JSON.stringify({ positionId: id, idempotencyKey: crypto.randomUUID() }),
        timeoutMs: 25_000,
      });
      await onRefresh();
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Could not close position.");
      await onRefresh().catch(() => undefined);
    } finally {
      setClosingId(null);
    }
  }

  async function disconnect() {
    if (disconnecting) return;
    setDisconnecting(true);
    try {
      if (live) {
        await apiFetch("/api/desk/bot/stop", { method: "POST", body: JSON.stringify({ reason: "Device disconnected; robot stopped." }), timeoutMs: 8_000 }).catch(() => undefined);
      }
      await apiFetch("/api/desk/lock", { method: "POST", body: "{}", timeoutMs: 6_000 }).catch(() => undefined);
    } finally {
      setConfirmDisconnect(false);
      setDisconnecting(false);
      onLocked();
    }
  }

  const logs = bot?.log || [];
  const brokerProblems = broker && !broker.verified ? (broker.problems || []) : [];
  const brokerWarnings = (broker?.warnings || []).filter((w) => !/database_url|mysql|tidb|memory fallback|sql/i.test(w));
  const shownLogs = logsOpen ? logs : logs.slice(0, 4);
  const lastSkip = logs.find((l) => l.kind === "skip" || l.kind === "error");

  return (
    <div className="min-h-100dvh w-full">
      <div className="mx-auto min-h-100dvh w-full max-w-[640px] border-[#00F48E]/10 px-2 pb-8 pt-4 sm:px-3 sm:pt-5">
        <header className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2.5">
            <img src="/brand/bzcoyn-logo-transparent.svg" alt="BZCOYN" className="h-8 w-8 rounded-full object-contain" />
            <div className="leading-tight">
              <p className="font-display text-sm font-bold tracking-wide text-white">BZCOYN <span className="text-[#00F48E]">AI</span></p>
              <p className="font-mono-num text-[9px] uppercase tracking-[0.2em] text-[#6fa88b]">Intelligence in motion</p>
            </div>
          </div>
          <span className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono-num text-[10px] ${!fresh ? "border-[#00F48E]/20 text-[#8fb3a0]" : syncing ? "border-[#00F48E]/30 text-[#7dffc2]" : "border-[#00F48E]/25 text-[#8fb3a0]"}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${!fresh || syncing ? "bg-[#00F48E] dot-live" : "bg-[#00F48E]"}`} />
            {!fresh ? "Updating…" : dataError ? "Reconnecting" : "Synced"}
          </span>
        </header>


        {/* Top three status cards */}
        <section className="mt-4 grid grid-cols-3 gap-2.5" aria-label="Desk status">
          <div className="panel rounded-2xl p-3">
            <div className="flex items-center justify-between">
              <p className="label-tech text-[9px]">Grok</p>
              <Cpu className="h-3.5 w-3.5 text-[#00F48E]" />
            </div>
            <p className={`font-display mt-2 text-xl font-bold ${bot?.grokReady ? "text-[#00F48E]" : "text-white"}`}>{bot?.grokReady ? "On" : "Off"}</p>
            <p className="mt-0.5 text-[10px] text-[#8fb3a0]">{bot?.grokReady ? "Key found" : "No key"}</p>
          </div>
          <div className="panel panel-green rounded-2xl p-3">
            <div className="flex items-center justify-between">
              <p className="label-tech text-[9px]">HF engine</p>
              <Zap className="h-3.5 w-3.5 text-[#00F48E]" />
            </div>
            <p className={`font-display mt-2 text-xl font-bold ${live ? "text-[#00F48E]" : "text-white"}`}>{live ? "Running" : "MT5"}</p>
            <p className="mt-0.5 flex items-center gap-1 text-[10px] text-[#8fb3a0]">
              <span className={`h-1.5 w-1.5 rounded-full ${broker?.connected ? "bg-[#00F48E]" : "bg-white/30"}`} />
              {broker?.connected == null ? "Checking" : broker.connected ? "Connected" : "Offline"}
            </p>
          </div>
          <div className="panel rounded-2xl p-3">
            <div className="flex items-center justify-between">
              <p className="label-tech text-[9px]">Access</p>
              <ShieldCheck className="h-3.5 w-3.5 text-[#00F48E]" />
            </div>
            <p className="font-display mt-2 text-xl font-bold text-[#00F48E]">Active</p>
            <p className="mt-0.5 text-[10px] text-[#8fb3a0]">Lifetime desk</p>
          </div>
        </section>

        {/* Bot card: title, Live/Idle badge, model chips, pairs and Start/Stop */}
        <section className={`panel mt-3 rounded-3xl p-4 ${live ? "panel-green" : ""}`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-[#00F48E]" />
              <h1 className="font-display text-[17px] font-bold tracking-wide text-white">HFT AI Bot</h1>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => void resetDesk()} disabled={busyBot} className="rounded-full border border-white/15 px-2.5 py-1 text-[11px] font-semibold text-[#8fb3a0] hover:border-[#00F48E]/40 hover:text-[#00F48E]">
                Reset
              </button>
              <span className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${live ? "border-[#00F48E]/50 bg-[#00F48E]/[0.12] text-[#00F48E]" : "border-[#00F48E]/20 bg-white/[0.02] text-[#8fb3a0]"}`}>
                <span className={`h-2 w-2 rounded-full ${live ? "bg-[#00F48E] dot-live" : "bg-[#6fa88b]"}`} />
                {live ? "Live" : "Idle"}
              </span>
            </div>
          </div>


          <div className="mt-3.5 rounded-2xl border border-[#00F48E]/15 bg-black/40 px-3 py-2.5">
            <p className="truncate font-mono-num text-[10px] text-[#8fb3a0]">
              {broker?.login ? `MT5 #${broker.login}` : "MT5 account"} · {broker?.server || "Linked server"}{broker?.isDemo ? " · Demo" : ""}
            </p>
            <div className="mt-1.5 grid grid-cols-[1fr_1fr_auto] items-center gap-3">
              <div>
                <p className="label-tech text-[9px]">Account balance</p>
                <p className="font-mono-num mt-0.5 text-sm font-bold text-white">{formatMoney(figures?.balance)}</p>
              </div>
              <div>
                <p className="label-tech text-[9px]">Equity</p>
                <p className="font-mono-num mt-0.5 text-sm font-bold text-[#00F48E]">{formatMoney(figures?.equity)}</p>
              </div>
              <button type="button" onClick={() => setConfirmDisconnect(true)} className="btn-danger flex min-h-[40px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold">
                <LogOut className="h-3.5 w-3.5" /> Disconnect
              </button>
            </div>
            {brokerProblems.length > 0 && (
              <div className="mt-2.5 space-y-1 rounded-xl border border-[#ff4d5e]/25 bg-[#ff4d5e]/[0.06] px-2.5 py-2 text-[10px] leading-relaxed text-[#ffb3ba]" role="status" aria-label="Broker connection problems">
                {brokerProblems.slice(0, 6).map((p, i) => <p key={i}>{p}</p>)}
              </div>
            )}
            {brokerProblems.length === 0 && brokerWarnings.length > 0 && (
              <div className="mt-2.5 space-y-1 rounded-xl border border-[#00F48E]/15 bg-black/40 px-2.5 py-2 text-[10px] leading-relaxed text-[#8fb3a0]" role="status" aria-label="Server configuration notes">
                {brokerWarnings.slice(0, 4).map((w, i) => <p key={i}>{w}</p>)}
              </div>
            )}
          </div>

          <div className="mt-3 grid grid-cols-3 gap-2">
          <div className="panel panel-green rounded-2xl p-3">
            <div className="flex items-center justify-between">
              <p className="label-tech text-[9px]">Profit</p>
              <button
                type="button"
                onClick={() => setHideNumbers((h) => !h)}
                aria-label={hideNumbers ? "Show profit values" : "Hide profit values"}
                className="-m-1 flex h-7 w-7 items-center justify-center rounded-lg text-[#8fb3a0] hover:text-[#00F48E]"
              >
                {hideNumbers ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <p className={`font-mono-num mt-2 text-lg font-bold tracking-tight ${profitColor}`}>{formatMoney(floating, true)}</p>
            <p className="mt-0.5 text-[10px] text-[#8fb3a0]">Open P&amp;L</p>
          </div>
          <div className="panel rounded-2xl p-3">
            <p className="label-tech text-[9px]">Trades</p>
            <p className="font-mono-num mt-2 text-lg font-bold text-white">{closedTrades != null && stats?.dealsAvailable ? closedTrades : positions.length}</p>
            <p className="mt-0.5 text-[10px] text-[#8fb3a0]">{positions.length} open</p>
          </div>
          <div className="panel rounded-2xl p-3">
            <p className="label-tech text-[9px]">Win rate</p>
            <p className={`font-mono-num mt-2 text-lg font-bold ${winRateColor}`}>{stats?.winRate != null ? `${stats.winRate}%` : "—"}</p>
            <p className="mt-0.5 text-[10px] text-[#8fb3a0]">Closed today</p>
          </div>
          </div>


          <div className="mt-4 flex items-center justify-between text-[11px]">
            <span className="text-[#8fb3a0]">Mode</span>
            <span className="text-[10px] text-[#6fa88b]">{mode === "hft" ? "One-minute fast scalps" : "Normal scalping"}</span>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button type="button" disabled={live} onClick={() => setMode("scalp")} className={`min-h-[40px] rounded-xl text-xs font-semibold ${mode === "scalp" ? "bg-[#00F48E] text-black" : "border border-white/10 text-[#8fb3a0]"}`}>Scalping</button>
            <button type="button" disabled={live} onClick={() => setMode("hft")} className={`min-h-[40px] rounded-xl text-xs font-semibold ${mode === "hft" ? "bg-[#00F48E] text-black" : "border border-white/10 text-[#8fb3a0]"}`}>HFT</button>
          </div>

          <div className="mt-3.5 grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="bzcoyn-lot-size" className="flex items-center justify-between text-[11px]">
                <span className="text-[#8fb3a0]">Lot size</span>
              </label>
              <input
                id="bzcoyn-lot-size"
                type="text"
                inputMode="decimal"
                disabled={live}
                value={lotSize}
                onChange={(e) => setOverrides((o) => ({ ...o, lotSize: e.target.value.replace(/[^0-9.]/g, "") }))}
                placeholder="0.10"
                aria-label="Lot size"
                className="input-dark mt-1.5 min-h-[44px] w-full py-2 font-mono-num text-sm disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="bzcoyn-orders" className="flex items-center justify-between text-[11px]">
                <span className="text-[#8fb3a0]">Orders</span>
              </label>
              <input
                id="bzcoyn-orders"
                type="text"
                inputMode="numeric"
                disabled={live}
                value={orders}
                onChange={(e) => setOverrides((o) => ({ ...o, orders: e.target.value.replace(/[^0-9]/g, "") }))}
                placeholder="1"
                aria-label="Orders"
                className="input-dark mt-1.5 min-h-[44px] w-full py-2 font-mono-num text-sm disabled:opacity-60"
              />
            </div>
          </div>
          <p className="mt-1.5 text-[10px] leading-relaxed text-[#6fa88b]">
            {live
              ? `Trading ${bot?.lotSize ?? lotSize} lot × ${bot?.orders ?? orders} per level · pending stops cancel on Stop`
              : "BUY STOP + SELL STOP flip · all orders of one side go at the same level"}
          </p>

          <div className="mt-4 flex items-center justify-between text-[11px]">
            <span className="text-[#8fb3a0]">Trading pairs</span>
            {live && <span className="text-[10px] text-[#6fa88b]">Stop robot to change pairs</span>}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {PAIRS.map((base) => {
              const on = pick.includes(base);
              return (
                <button
                  key={base}
                  type="button"
                  disabled={live}
                  aria-pressed={on}
                  onClick={() => togglePair(base)}
                  className={`flex min-h-[44px] items-center justify-between rounded-xl border px-3 text-xs font-semibold transition-colors ${on ? "border-[#00F48E]/55 bg-[#00F48E]/[0.12] text-white" : "border-white/10 bg-black/50 text-[#7d988a]"}`}
                >
                  <span className="flex items-center gap-2">
                    <img src={pairLogo(base)} alt="" className="h-5 w-5 rounded-full object-contain" />
                    {base}
                  </span>
                  <span className={`flex h-4 w-4 items-center justify-center rounded-full border text-[9px] ${on ? "border-[#00F48E] bg-[#00F48E] text-black" : "border-white/20"}`}>{on ? "✓" : ""}</span>
                </button>
              );
            })}
          </div>



          <button
            type="button"
            onClick={() => void toggleBot()}
            disabled={busyBot || (!live && pick.length === 0)}
            className={`mt-3 flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl text-sm font-bold ${live ? "btn-ghost !border-[#00F48E]/40 !bg-[#00F48E]/10 !text-[#00F48E]" : "btn-primary"}`}
          >
            {busyBot ? <><span className="spinner" /> {live ? "Stopping…" : "Starting engine…"}</> : live ? <><Square className="h-4 w-4" /> Stop robot</> : <><Play className="h-4 w-4 fill-current" /> Start robot</>}
          </button>
        </section>

        {/* Daily target */}
        <section className="panel mt-3 rounded-3xl p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display flex items-center gap-2 text-sm font-semibold text-white">
              <Target className="h-4 w-4 text-[#00F48E]" /> Daily target
            </h2>
            <span className="font-mono-num text-xs text-[#8fb3a0]">
              {hideNumbers ? "••••" : `${formatMoney(Math.max(0, floating ?? 0))} / ${targetNum > 0 ? formatMoney(targetNum) : "off"}`}
            </span>
          </div>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[#00F48E]/10" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100} aria-label="Profit target progress">
            <div className="h-full rounded-full bg-[#00F48E] transition-[width] duration-300" style={{ width: `${progress}%` }} />
          </div>
          <div className="mt-3 flex gap-2">
            <input
              className="input-dark min-h-[44px] flex-1 py-2 font-mono-num text-sm"
              inputMode="decimal"
              value={target}
              onChange={(e) => setOverrides((o) => ({ ...o, target: e.target.value.replace(/[^0-9.]/g, "") }))}
              placeholder={`Target in ${currency}`}
              aria-label={`Profit target in ${currency}`}
            />
            <button
              type="button"
              onClick={() => void saveTarget()}
              disabled={!targetDirty || busyTarget}
              className="btn-ghost min-h-[44px] rounded-xl px-3.5 text-xs font-semibold"
            >
              {busyTarget ? "Saving…" : targetDirty ? "Save" : "Saved"}
            </button>
          </div>
          <p className={`mt-2 text-[11px] leading-relaxed ${bot?.targetHit ? "font-semibold text-[#00F48E]" : "text-[#8fb3a0]"}`}>
            {bot?.targetHit
              ? "Target reached. Set any new target and press Start. It starts from zero again."
              : `Robot stops when floating or today's net profit (${currency}) reaches your target. Today's net: ${stats?.todayNetProfit != null ? formatMoney(stats.todayNetProfit, true) : "—"}.`}
          </p>
        </section>

        {/* Live trades */}
        <section className="panel mt-3 rounded-3xl p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-white">Live trades</h2>
            <span className="rounded-full border border-[#00F48E]/25 bg-[#00F48E]/10 px-2.5 py-0.5 font-mono-num text-[11px] font-semibold text-[#00F48E]">{positions.length}</span>
          </div>

          {!positions.length && (
            <div className="mt-3 rounded-2xl border border-dashed border-[#00F48E]/20 bg-[#00F48E]/[0.03] px-3.5 py-4 text-center">
              <p className="text-xs leading-relaxed text-[#a8cbb8]">
                {live
                  ? "Robot is live and looking for entries. Filled positions appear here straight from MT5."
                  : "No open trades. Press Start robot — analysis begins immediately."}
              </p>
              {live && lastSkip && <p className="mt-2 rounded-lg bg-black/50 px-2.5 py-2 text-left text-[11px] leading-relaxed text-[#8fb3a0]">Latest note: {lastSkip.text}</p>}
            </div>
          )}

          <div className="mt-2 max-h-[340px] space-y-1.5 overflow-y-auto pr-1">
            {positions.map((p: DeskPosition) => {
              const sell = p.side === "sell";
              const pnlCls = p.netProfit > 0 ? "text-[#00F48E]" : p.netProfit < 0 ? "text-[#ff5d6d]" : "text-white";
              return (
                <div key={p.id} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2.5 rounded-2xl border border-[#00F48E]/10 bg-black/55 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <img src={pairLogo(p.base || p.symbol)} alt="" className="h-7 w-7 shrink-0 rounded-full object-contain" />
                    <div className="min-w-0 leading-tight">
                      <p className="font-mono-num truncate text-xs font-bold text-white">{p.base || p.symbol}</p>
                      <p className="font-mono-num text-[10px] text-[#6fa88b]">{p.volume} lot</p>
                    </div>
                  </div>
                  <div className="text-right leading-tight">
                    <p className={`font-mono-num text-xs font-bold tracking-wide ${sell ? "text-[#ff5d6d]" : "text-[#00F48E]"}`}>{sell ? "SELL" : "BUY"}</p>
                    <p className="mt-0.5 flex items-center justify-end gap-1 text-[10px] font-medium text-[#00F48E]/85"><span className="h-1 w-1 rounded-full bg-[#00F48E]" />Trading</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className={`font-mono-num min-w-[58px] text-right text-xs font-bold ${pnlCls}`}>{hideNumbers ? "••••" : formatMoney(p.netProfit, true)}</span>
                    <button
                      type="button"
                      onClick={() => void closePosition(p.id)}
                      disabled={closingId !== null}
                      aria-label={`Close ${p.side.toUpperCase()} ${p.symbol}`}
                      title={`Close ${p.volume} ${p.symbol} (SL ${p.stopLoss ?? "—"} · TP ${p.takeProfit ?? "—"})`}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#00F48E]/15 bg-[#00F48E]/5 text-[#8fb3a0] transition-colors hover:border-[#ff4d5e]/40 hover:bg-[#ff4d5e]/10 hover:text-[#ff8b96] disabled:opacity-40"
                    >
                      {closingId === p.id ? <span className="spinner !border-t-[#00F48E]" /> : <X className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Activity log with clear skip reasons */}
        <section className="panel mt-3 rounded-3xl p-4">
          <button type="button" onClick={() => setLogsOpen((o) => !o)} aria-expanded={logsOpen} className="flex min-h-[32px] w-full items-center justify-between text-left">
            <span className="font-display text-xs font-semibold uppercase tracking-[0.14em] text-[#8fb3a0]">Bot activity ({logs.length})</span>
            <span className="flex items-center gap-1 text-[11px] text-[#00F48E]">{logsOpen ? "Show less" : "Show all"} {logsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}</span>
          </button>
          {shownLogs.length === 0 ? (
            <p className="mt-2 text-xs text-[#6fa88b]">Press Start to see live engine decisions and skip reasons here.</p>
          ) : (
            <ul className="mt-2.5 max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
              {shownLogs.map((l, i) => (
                <li key={`${l.at}-${i}`} className="flex gap-2.5 rounded-lg bg-black/40 px-2.5 py-2 text-[11px] leading-snug">
                  <span className="font-mono-num shrink-0 text-[10px] text-[#5d806e]">{new Date(l.at).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
                  <span className={l.kind === "error" ? "text-[#ff9aa4]" : l.kind === "trade" ? "text-[#00F48E]" : l.kind === "skip" ? "text-[#b9d9c7]" : "text-[#8fb3a0]"}>{l.text}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {(actionErr || dataError) && (
          <div role="status" className="mt-3 flex items-start justify-between gap-3 rounded-2xl border border-[#00F48E]/25 bg-[#00F48E]/[0.08] px-3.5 py-3 text-xs leading-relaxed text-[#b9d9c7]">
            <span>{actionErr || `Live sync paused: ${dataError}`}</span>
            {actionErr && <button type="button" onClick={() => setActionErr(null)} className="text-[#00F48E] underline">Dismiss</button>}
          </div>
        )}
      </div>

      {confirmDisconnect && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !disconnecting) setConfirmDisconnect(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Disconnect this device" className="panel panel-green w-full max-w-sm rounded-3xl p-5">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#00F48E]/25 bg-[#00F48E]/10 text-[#00F48E]"><Lock className="h-5 w-5" /></span>
            <h3 className="font-display mt-4 text-lg font-semibold text-white">Disconnect this device?</h3>
            <p className="mt-2 text-xs leading-relaxed text-[#8fb3a0]">
              The robot will cancel its pending stop orders, stop opening new trades and lock this device back to the access-code screen. Open trades stay protected at MT5 by their stop losses.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <button ref={cancelRef} type="button" disabled={disconnecting} onClick={() => setConfirmDisconnect(false)} className="btn-ghost min-h-[48px] rounded-xl text-sm font-semibold">Stay connected</button>
              <button type="button" disabled={disconnecting} onClick={() => void disconnect()} className="btn-danger min-h-[48px] rounded-xl text-sm font-semibold">{disconnecting ? "Locking…" : "Disconnect"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
