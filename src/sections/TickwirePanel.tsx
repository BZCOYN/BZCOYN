import { useEffect, useRef, useState } from "react";
import {
  Activity, BarChart3, ChevronDown, ChevronUp, Eye, EyeOff, Layers, Lock, LogOut,
  Play, ShieldAlert, ShieldCheck, Square, Target, X,
} from "lucide-react";
import { apiFetch, fmtNum } from "@/lib/api";
import type { DeskBacktestResult, DeskBot, DeskMarket, DeskPosition, DeskSnapshot } from "@/lib/deskTypes";
import EagleWayScene, { type SceneMode } from "@/components/EagleWayScene";

const PAIRS = ["XAUUSD", "BTCUSD", "USDJPY"] as const;
const PREFS_KEY = "bzcoyn_desk_prefs_v2";

type Prefs = { pick: string[]; target: string; hideNumbers: boolean };
function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Prefs>;
      const pick = Array.isArray(p.pick) ? p.pick.filter((x) => (PAIRS as readonly string[]).includes(x)) : ["XAUUSD", "BTCUSD"];
      return { pick: pick.length ? pick : ["XAUUSD", "BTCUSD"], target: typeof p.target === "string" ? p.target : "100", hideNumbers: Boolean(p.hideNumbers) };
    }
  } catch { /* ignore */ }
  return { pick: ["XAUUSD", "BTCUSD"], target: "100", hideNumbers: false };
}

function pairLogo(base: string): string | null {
  const u = base.toUpperCase();
  if (u.includes("BTC")) return "/brand/btc.svg";
  if (u.includes("XAU")) return "/brand/xau.svg";
  return null;
}

function PairIcon({ base, size = "md" }: { base: string; size?: "sm" | "md" }) {
  const src = pairLogo(base);
  const dim = size === "sm" ? "h-7 w-7" : "h-10 w-10";
  if (src) return <img src={src} alt="" className={`${dim} shrink-0 rounded-full object-contain`} />;
  return <span className={`${dim} flex shrink-0 items-center justify-center rounded-full border border-[#00F48E]/25 bg-[#00F48E]/10 font-mono-num text-xs font-bold text-[#00F48E]`}>¥</span>;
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
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [busyBot, setBusyBot] = useState(false);
  const [busyTarget, setBusyTarget] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [sceneMode, setSceneMode] = useState<SceneMode>("zones");
  const [mapPair, setMapPair] = useState<string>("XAUUSD");
  const [btOpen, setBtOpen] = useState(false);
  const [btSymbol, setBtSymbol] = useState<string>("XAUUSD");
  const [btBusy, setBtBusy] = useState(false);
  const [btResult, setBtResult] = useState<DeskBacktestResult | null>(null);
  const [btError, setBtError] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const pick = overrides.pick ?? (bot?.symbols?.length ? bot.symbols : initialPrefs.pick);
  const target = overrides.target ?? (bot && bot.target > 0 ? String(bot.target) : initialPrefs.target);

  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ pick, target, hideNumbers } satisfies Prefs)); } catch { /* ignore */ }
  }, [pick, target, hideNumbers]);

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
  const preview = Boolean(snapshot?.preview || (snapshot && !snapshot.broker.configured));
  const lossLocked = Boolean(bot?.dayLock?.lossLocked);
  const currency = figures?.currency || "ZAR";
  const sym = moneySymbol(currency);
  const targetNum = Number(target) || 0;
  const botFloating = bot && !preview ? bot.floatingProfit : null;
  const progress = targetNum > 0 ? Math.max(0, Math.min(100, (Math.max(0, botFloating ?? 0) / targetNum) * 100)) : 0;
  const targetDirty = snapshot ? Number(target || 0) !== Number(snapshot.bot.target || 0) : false;
  const rules = bot?.rules;

  const formatMoney = (n: number | null | undefined, signed = false) => {
    if (hideNumbers || n == null || !Number.isFinite(n)) return hideNumbers ? "••••" : "—";
    const abs = `${sym}${fmtNum(Math.abs(n))}`;
    if (signed) return n > 0 ? `+${abs}` : n < 0 ? `-${abs}` : abs;
    return abs;
  };

  const marketByBase = new Map<string, DeskMarket>((snapshot?.market || []).map((m) => [m.base, m]));
  const mapDiag = bot?.diagnostics?.[mapPair] || null;
  const mapDigits = mapPair === "USDJPY" ? 3 : mapPair === "XAUUSD" ? 2 : 1;
  const fmtZ = (z: { low: number; high: number; touches: number; timeframe: string } | null | undefined) =>
    z ? `${z.low.toFixed(mapDigits)}–${z.high.toFixed(mapDigits)}` : "—";

  function togglePair(base: string) {
    if (live) return;
    setOverrides((o) => {
      const prev = o.pick ?? (bot?.symbols?.length ? bot.symbols : initialPrefs.pick);
      const on = prev.includes(base);
      if (on && prev.length === 1) return { ...o, pick: prev };
      const nextPick = on ? prev.filter((x) => x !== base) : [...prev, base];
      return { ...o, pick: nextPick };
    });
  }

  async function resetDesk() {
    if (!window.confirm("Reset desk stats from now? Open trades stay open and your daily loss safety lock stays active.")) return;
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
    if (busyBot || preview || lossLocked) return;
    setActionErr(null);
    setBusyBot(true);
    try {
      if (live) {
        const updated = await apiFetch<DeskBot>("/api/desk/bot/stop", {
          method: "POST",
          body: JSON.stringify({ reason: "Scalper stopped by you. Open bot scalps keep SL/TP and trailing protection." }),
          timeoutMs: 12_000,
        });
        onBotChange(updated);
      } else {
        const updated = await apiFetch<DeskBot>("/api/desk/bot/start", {
          method: "POST",
          body: JSON.stringify({ symbols: pick, useAi: false, target: Number(target) || 0 }),
          timeoutMs: 16_000,
        });
        onBotChange(updated);
      }
      await onRefresh();
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Bot request failed. Refreshing state…");
      await onRefresh().catch(() => undefined);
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

  async function runBacktest() {
    if (btBusy || preview) return;
    setBtBusy(true);
    setBtError(null);
    try {
      const r = await apiFetch<DeskBacktestResult>("/api/desk/backtest", {
        method: "POST", body: JSON.stringify({ symbol: btSymbol }), timeoutMs: 45_000,
      });
      setBtResult(r);
    } catch (e) {
      setBtError(e instanceof Error ? e.message : "Backtest failed.");
    } finally {
      setBtBusy(false);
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
  const shownLogs = logsOpen ? logs : logs.slice(0, 4);

  return (
    <div className="min-h-100dvh w-full pb-36 lg:pb-8">
      <div className="mx-auto w-full max-w-[430px] px-3.5 pt-4 sm:px-4 lg:max-w-6xl lg:px-6 lg:pt-6">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <img src="/brand/bzcoyn-logo-transparent.svg" alt="BZCOYN" className="h-8 w-8 rounded-full object-contain" />
            <div className="leading-tight">
              <p className="font-display text-sm font-bold tracking-wide text-white">BZCOYN <span className="text-[#00F48E]">EAGLE</span></p>
              <p className="font-mono-num text-[9px] uppercase tracking-[0.2em] text-[#8fb3a0]">Rectangle scalping desk</p>
            </div>
          </div>
          <span className="flex items-center gap-1.5 rounded-full border border-[#00F48E]/25 bg-[#00F48E]/[0.06] px-2.5 py-1 font-mono-num text-[10px] text-[#b8f5d6]">
            <span className={`h-1.5 w-1.5 rounded-full bg-[#00F48E] ${!fresh || syncing ? "dot-live" : ""}`} />
            {preview ? "Preview" : !fresh ? "Updating…" : dataError ? "Reconnecting" : "Synced"}
          </span>
        </header>

        {lossLocked && (
          <div role="alert" className="mt-3 flex items-start gap-2.5 rounded-2xl border border-[#ff4d5e]/40 bg-[#ff4d5e]/10 p-3 text-xs leading-relaxed text-[#ffc2c8]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#ff4d5e]" />
            <div>
              <p className="font-semibold text-white">Daily loss lock active</p>
              <p className="mt-0.5">{bot?.dayLock?.reason || "New entries are blocked until the next Johannesburg trading day."}</p>
            </div>
          </div>
        )}

        <div className="mt-3.5 flex flex-col gap-3.5 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,430px)] lg:items-start lg:gap-5">
          {/* LEFT: 3D market structure + live zone map (sticky on desktop) */}
          <div className="contents lg:block lg:sticky lg:top-5 lg:space-y-3.5">
            <section className="panel panel-green order-1 overflow-hidden rounded-3xl" aria-label="Eagle Way 3D visualization">
              <div className="flex items-center justify-between px-4 pt-3.5">
                <div>
                  <p className="label-tech text-[9px]">Eagle Way structure model</p>
                  <p className="font-display mt-0.5 text-sm font-semibold text-white">
                    {sceneMode === "respect" ? "Respect → rejection close" : sceneMode === "breakout" ? "Disrespect → breakout hold" : "Sensitivity rectangles"}
                  </p>
                </div>
                <Layers className="h-4 w-4 text-[#00F48E]" />
              </div>
              <div className="h-[185px] sm:h-[230px] lg:h-[330px]">
                <EagleWayScene mode={sceneMode} />
              </div>
              <div className="grid grid-cols-3 gap-1.5 px-3 pb-3" role="group" aria-label="3D pattern view">
                {([
                  ["zones", "Zones"],
                  ["respect", "Respect"],
                  ["breakout", "Breakout"],
                ] as [SceneMode, string][]).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSceneMode(m)}
                    aria-pressed={sceneMode === m}
                    className={`min-h-[40px] rounded-xl border text-xs font-semibold transition-colors ${sceneMode === m ? "border-[#00F48E]/60 bg-[#00F48E]/15 text-[#00F48E]" : "border-white/10 bg-black/50 text-[#9ec7b1] hover:border-[#00F48E]/35"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </section>

            {/* How the scalper executes */}
            <section className="panel hidden rounded-3xl p-4 lg:block">
              <h2 className="font-display text-sm font-semibold text-white">How this scalper enters</h2>
              <ol className="mt-3 space-y-3 text-xs leading-relaxed text-[#9ec7b1]">
                <li><span className="font-semibold text-[#00F48E]">1. Rectangle map</span> — D1, H4 and H1 swing touches (2+ separated touches) build clean sensitivity zones; M15 adds uncovered intraday levels.</li>
                <li><span className="font-semibold text-[#00F48E]">2. Respect or disrespect</span> — respect closes back above (buy) or below (sell) the rectangle; disrespect closes through it. No wick-only entries.</li>
                <li><span className="font-semibold text-[#00F48E]">3. Confirmation &amp; exit</span> — second M1 close breaks the reaction candle. SL sits beyond the zone; TP is 1.5R capped before the next rectangle.</li>
              </ol>
            </section>
          </div>

          {/* RIGHT: clean trading desk */}
          <div className="order-2 space-y-3.5 lg:order-none">
            {/* Scalper control card */}
            <section className={`panel rounded-3xl p-4 ${live ? "panel-green" : ""}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#00F48E]" />
                  <h1 className="font-display text-[17px] font-bold text-white">Eagle Way Scalper</h1>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void resetDesk()}
                    disabled={busyBot || preview}
                    title="Reset desk statistics (daily safety locks stay active)"
                    className="min-h-[32px] rounded-full border border-white/15 px-2.5 text-[11px] font-semibold text-[#8fb3a0] transition-colors hover:border-[#00F48E]/40 hover:text-[#00F48E] disabled:opacity-40"
                  >
                    Reset
                  </button>
                  <span className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${live ? "border-[#00F48E]/50 bg-[#00F48E]/[0.12] text-[#00F48E]" : "border-[#00F48E]/20 bg-white/[0.02] text-[#8fb3a0]"}`}>
                    <span className={`h-2 w-2 rounded-full ${live ? "bg-[#00F48E] dot-live" : "bg-[#6fa88b]"}`} />
                    {live ? "Live" : "Idle"}
                  </span>
                </div>
              </div>

              <p className="mt-2 text-xs leading-relaxed text-[#8fb3a0]">
                Scalping on M5/M1 closes · D1/H4/H1 rectangles · code rules only (AI never approves or vetoes trades).
              </p>

              {/* Rules strip — configured limits, not market data */}
              <div className="mt-3 grid grid-cols-4 gap-1.5 text-center">
                {[
                  { k: "Lot cap", v: `${rules?.lotCap ?? 0.01}` },
                  { k: "Per pair", v: "1 pos" },
                  { k: "Risk / trade", v: `${rules?.riskPerTradePct ?? 1}%` },
                  { k: "Daily stop", v: `${rules?.dailyLossPct ?? 3}%` },
                ].map((r) => (
                  <div key={r.k} className="rounded-xl border border-[#00F48E]/12 bg-black/50 py-2">
                    <p className="font-mono-num text-xs font-bold text-[#00F48E]">{r.v}</p>
                    <p className="mt-0.5 text-[9px] text-[#8fb3a0]">{r.k}</p>
                  </div>
                ))}
              </div>

              <div className="mt-3.5 flex items-center justify-between text-[11px]">
                <span className="font-medium text-[#b8d8c7]">Trading pairs</span>
                <span className="text-[10px] text-[#6fa88b]">{live ? "Stop robot to change" : "Gold · Bitcoin · USDJPY focus"}</span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {PAIRS.map((base) => {
                  const on = pick.includes(base);
                  return (
                    <button
                      key={base}
                      type="button"
                      disabled={live}
                      aria-pressed={on}
                      onClick={() => togglePair(base)}
                      className={`flex min-h-[48px] flex-col items-center justify-center rounded-xl border px-1.5 transition-colors ${on ? "border-[#00F48E]/55 bg-[#00F48E]/[0.12] text-white" : "border-white/10 bg-black/50 text-[#8fb3a0] hover:border-white/25"}`}
                    >
                      <span className="font-mono-num text-[11px] font-bold">{base}</span>
                      <span className={`mt-0.5 text-[9px] ${on ? "text-[#00F48E]" : "text-[#5d806e]"}`}>{on ? "Selected" : "Off"}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => void toggleBot()}
                disabled={busyBot || lossLocked || preview || (!live && pick.length === 0)}
                className={`mt-3 flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl text-sm font-bold ${live ? "btn-ghost !border-[#00F48E]/40 !bg-[#00F48E]/10 !text-[#00F48E]" : "btn-primary"}`}
              >
                {busyBot ? <><span className="spinner" /> {live ? "Stopping…" : "Checking broker…"}</> : live ? <><Square className="h-4 w-4" /> Stop robot</> : lossLocked ? <><Lock className="h-4 w-4" /> Locked until tomorrow</> : <><Play className="h-4 w-4 fill-current" /> Start robot</>}
              </button>
              <p className="mt-2 text-[11px] leading-relaxed text-[#8fb3a0]">
                {preview
                  ? "Preview desk: no broker keys on this server. Your Render deployment trades the linked MT5 demo account."
                  : live
                    ? "Runs on the server every 5s — closing your phone never stops open-trade protection. Max hold 40m keeps every trade a scalp."
                    : "Start is manual only. Refreshing or reopening this page never auto-starts a stopped robot."}
              </p>
            </section>

            {/* Performance */}
            <section className="grid grid-cols-3 gap-2.5" aria-label="Performance">
              <div className="panel panel-green rounded-2xl p-3">
                <div className="flex items-center justify-between">
                  <p className="label-tech text-[9px]">Bot P&amp;L</p>
                  <button
                    type="button"
                    onClick={() => setHideNumbers((h) => !h)}
                    aria-label={hideNumbers ? "Show profit values" : "Hide profit values"}
                    className="-m-1 flex h-8 w-8 items-center justify-center rounded-lg text-[#8fb3a0] hover:text-[#00F48E]"
                  >
                    {hideNumbers ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <p className={`font-mono-num mt-1.5 text-base font-bold tracking-tight ${botFloating == null || botFloating === 0 ? "text-white" : botFloating > 0 ? "text-[#00F48E]" : "text-[#ff4d5e]"}`}>
                  {formatMoney(botFloating, true)}
                </p>
                <p className="mt-0.5 text-[10px] text-[#8fb3a0]">Bot open P&amp;L</p>
              </div>
              <div className="panel rounded-2xl p-3">
                <p className="label-tech text-[9px]">Trades</p>
                <p className="font-mono-num mt-1.5 text-base font-bold text-white">{stats?.closedToday != null && stats.dealsAvailable ? stats.closedToday : positions.length}</p>
                <p className="mt-0.5 text-[10px] text-[#8fb3a0]">{positions.length} open</p>
              </div>
              <div className="panel rounded-2xl p-3">
                <p className="label-tech text-[9px]">Win rate</p>
                <p className={`font-mono-num mt-1.5 text-base font-bold ${stats?.winRate == null ? "text-white" : stats.winRate >= 50 ? "text-[#00F48E]" : "text-[#ff4d5e]"}`}>{stats?.winRate != null ? `${stats.winRate}%` : "—"}</p>
                <p className="mt-0.5 text-[10px] text-[#8fb3a0]">Closed deals</p>
              </div>
            </section>

            {/* Daily target */}
            <section className="panel rounded-3xl p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display flex items-center gap-2 text-sm font-semibold text-white"><Target className="h-4 w-4 text-[#00F48E]" /> Daily profit target</h2>
                <span className="font-mono-num text-xs text-[#8fb3a0]">{botFloating == null ? "—" : formatMoney(Math.max(0, botFloating))} / {targetNum > 0 ? formatMoney(targetNum) : "off"}</span>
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
                <button type="button" onClick={() => void saveTarget()} disabled={!targetDirty || busyTarget} className="btn-ghost min-h-[44px] rounded-xl px-4 text-xs font-semibold">
                  {busyTarget ? "Saving…" : targetDirty ? "Save" : "Saved"}
                </button>
              </div>
              <p className="mt-2 text-[11px] text-[#8fb3a0]">
                {bot?.targetHit ? "Target reached — robot closed bot trades and stopped for today." : "Hitting the target closes bot positions and stops the robot. The 3% daily loss lock cannot be switched off."}
              </p>
            </section>

            {/* Market scan */}
            <section className="panel panel-green rounded-3xl p-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display flex items-center gap-2 text-sm font-semibold text-white"><Activity className="h-4 w-4 text-[#00F48E]" /> Market scan</h2>
                <span className={`font-mono-num text-[11px] font-semibold ${live ? "text-[#00F48E]" : "text-[#8fb3a0]"}`}>{live ? "Scanning 5s" : "Stopped"}</span>
              </div>
              <div className="mt-3 space-y-2">
                {PAIRS.map((base) => {
                  const m = marketByBase.get(base);
                  const q = m?.quote || null;
                  const selected = bot ? bot.symbols.includes(base) : pick.includes(base);
                  const st = bot?.status?.[base] || "";
                  const statusText = st || (preview ? "Preview only" : q && !q.marketOpen ? "Market closed" : q?.stale ? "Quote delayed" : q ? (selected ? "Ready" : "Not selected") : "Waiting for quote");
                  const diag = bot?.diagnostics?.[base];
                  const cls = st.startsWith("Opened") || st.startsWith("In trade") || st.startsWith("Buying") || st.startsWith("Selling")
                    ? "text-[#00F48E]"
                    : st.startsWith("Blocked") || st.startsWith("Paused") || lossLocked ? "text-[#ff8b96]" : selected ? "text-[#b9d9c7]" : "text-[#6fa88b]";
                  return (
                    <div key={base} className="rounded-2xl border border-[#00F48E]/[0.12] bg-black/50 px-3 py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <PairIcon base={base} />
                          <div className="min-w-0">
                            <p className="font-display text-xs font-bold text-white">{base}{diag ? <span className={`ml-1.5 font-mono-num text-[9px] font-semibold ${diag.bias === "buy" ? "text-[#00F48E]" : diag.bias === "sell" ? "text-[#ff4d5e]" : "text-[#8fb3a0]"}`}>{diag.bias.toUpperCase()}</span> : null}</p>
                            <p className="font-mono-num truncate text-[10px] text-[#8fb3a0]">{q ? `${q.bid} / ${q.ask}` : preview ? "Broker not linked here" : "—"}</p>
                          </div>
                        </div>
                        <span className={`font-mono-num shrink-0 max-w-[46%] truncate text-right text-[11px] font-semibold ${cls}`} title={statusText}>{statusText}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Live rectangle map from broker candles (never invented when unavailable) */}
            <section className="panel rounded-3xl p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display flex items-center gap-2 text-sm font-semibold text-white">
                  <Activity className="h-4 w-4 text-[#00F48E]" /> Live zone map
                </h2>
                <span className={`font-mono-num text-[10px] font-semibold uppercase ${mapDiag?.bias === "buy" ? "text-[#00F48E]" : mapDiag?.bias === "sell" ? "text-[#ff4d5e]" : "text-[#9ec7b1]"}`}>
                  {mapDiag ? `Bias: ${mapDiag.bias}` : "Bias: —"}
                </span>
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                {PAIRS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setMapPair(b)}
                    className={`min-h-[38px] rounded-xl border font-mono-num text-[11px] font-semibold ${mapPair === b ? "border-[#00F48E]/55 bg-[#00F48E]/10 text-white" : "border-white/10 text-[#8fb3a0] hover:text-white"}`}
                  >
                    {b}
                  </button>
                ))}
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-2">
                <div className="rounded-2xl border border-[#00F48E]/15 bg-black/50 p-2.5">
                  <p className="label-tech text-[9px]">Nearest support</p>
                  <p className="font-mono-num mt-1 truncate text-xs font-semibold text-[#00F48E]">{fmtZ(mapDiag?.support)}</p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-black/50 p-2.5">
                  <p className="label-tech text-[9px]">Next resistance</p>
                  <p className="font-mono-num mt-1 truncate text-xs font-semibold text-white">{fmtZ(mapDiag?.resistance)}</p>
                </div>
              </div>
              <p className="mt-2.5 text-[11px] leading-relaxed text-[#9ec7b1]">
                {mapDiag ? mapDiag.note : preview ? "No broker connected in this preview — live rectangles load from your MT5 server after deployment." : "Rectangle map appears on the next engine scan of closed broker candles."}
              </p>
            </section>

            {/* Live trades */}
            <section className="panel rounded-3xl p-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-white">Open positions</h2>
                <span className="rounded-full border border-[#00F48E]/25 bg-[#00F48E]/10 px-2.5 py-0.5 font-mono-num text-[11px] font-semibold text-[#00F48E]">{positions.length}</span>
              </div>
              {!positions.length ? (
                <div className="mt-3 rounded-2xl border border-dashed border-[#00F48E]/20 bg-[#00F48E]/[0.03] px-3.5 py-4 text-center text-xs leading-relaxed text-[#a8cbb8]">
                  {preview ? "Preview mode shows no broker positions. On your live desk, real MT5 positions appear here instantly." : live ? "Robot is live and waiting for a confirmed Eagle Way rectangle close." : "No open positions. Press Start robot to scan closed M5/M1 candles."}
                </div>
              ) : (
                <div className="mt-2.5 space-y-2">
                  {positions.map((p: DeskPosition) => {
                    const sell = p.side === "sell";
                    const pnlCls = p.netProfit > 0 ? "text-[#00F48E]" : p.netProfit < 0 ? "text-[#ff4d5e]" : "text-white";
                    return (
                      <div key={p.id} className="rounded-2xl border border-[#00F48E]/10 bg-black/55 px-3 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <PairIcon base={p.base || p.symbol} size="sm" />
                            <div className="min-w-0">
                              <p className="font-mono-num text-xs font-bold text-white">{p.symbol} <span className={`ml-1 ${sell ? "text-[#ff4d5e]" : "text-[#00F48E]"}`}>{sell ? "SELL" : "BUY"} {p.volume}</span></p>
                              <p className="font-mono-num text-[10px] text-[#8fb3a0]">Open {p.openPrice}</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className={`font-mono-num text-xs font-bold ${pnlCls}`}>{formatMoney(p.netProfit, true)}</span>
                            <button
                              type="button"
                              onClick={() => void closePosition(p.id)}
                              disabled={closingId !== null || preview}
                              aria-label={`Close ${p.side.toUpperCase()} ${p.symbol}`}
                              className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#00F48E]/15 bg-[#00F48E]/5 text-[#8fb3a0] transition-colors hover:border-[#ff4d5e]/40 hover:bg-[#ff4d5e]/10 hover:text-[#ff8b96] disabled:opacity-40"
                            >
                              {closingId === p.id ? <span className="spinner !border-t-[#00F48E]" /> : <X className="h-4 w-4" />}
                            </button>
                          </div>
                        </div>
                        <p className="font-mono-num mt-1.5 text-[10px] text-[#7fb395]">SL {p.stopLoss ?? "—"} · TP {p.takeProfit ?? "—"}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Broker-history backtest */}
            <section className="panel rounded-3xl p-4">
              <button type="button" onClick={() => setBtOpen((o) => !o)} aria-expanded={btOpen} className="flex min-h-[36px] w-full items-center justify-between text-left">
                <span className="font-display flex items-center gap-2 text-xs font-semibold text-white"><BarChart3 className="h-4 w-4 text-[#00F48E]" /> Backtest on broker candles</span>
                <span className="flex items-center gap-1 text-[11px] text-[#00F48E]">{btOpen ? "Hide" : "Open"} {btOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}</span>
              </button>
              {btOpen && (
                <div className="mt-3">
                  <div className="grid grid-cols-3 gap-1.5">
                    {PAIRS.map((b) => (
                      <button key={b} type="button" onClick={() => setBtSymbol(b)} className={`min-h-[40px] rounded-xl border font-mono-num text-[11px] font-semibold ${btSymbol === b ? "border-[#00F48E]/55 bg-[#00F48E]/10 text-white" : "border-white/10 text-[#8fb3a0]"}`}>{b}</button>
                    ))}
                  </div>
                  <button type="button" onClick={() => void runBacktest()} disabled={btBusy || preview} className="btn-ghost mt-2.5 min-h-[44px] w-full rounded-xl text-xs font-semibold">
                    {btBusy ? "Running on broker candles…" : preview ? "Needs linked broker" : `Run ${btSymbol} Eagle Way backtest`}
                  </button>
                  {preview && <p className="mt-2 text-[11px] text-[#8fb3a0]">Runs on real MT5 candle history once deployed with your Tickwire bridge — never synthetic results.</p>}
                  {btError && <p role="alert" className="mt-2 rounded-xl border border-[#ff4d5e]/30 bg-[#ff4d5e]/10 p-2.5 text-[11px] text-[#ffb4bc]">{btError}</p>}
                  {btResult && (
                    <div className="mt-3 rounded-2xl border border-[#00F48E]/15 bg-black/50 p-3 text-xs">
                      <div className="grid grid-cols-3 gap-2 text-center">
                        <div><p className="label-tech text-[9px]">Trades</p><p className="font-mono-num mt-1 font-bold text-white">{btResult.tradesCount}</p></div>
                        <div><p className="label-tech text-[9px]">Win rate</p><p className="font-mono-num mt-1 font-bold text-white">{btResult.winRatePct != null ? `${btResult.winRatePct}%` : "—"}</p></div>
                        <div><p className="label-tech text-[9px]">Net points</p><p className={`font-mono-num mt-1 font-bold ${btResult.netPoints >= 0 ? "text-[#00F48E]" : "text-[#ff4d5e]"}`}>{btResult.netPoints}</p></div>
                      </div>
                      <p className="mt-2.5 text-[10px] leading-relaxed text-[#8fb3a0]">{btResult.note}</p>
                      {btResult.trades.length > 0 && (
                        <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto font-mono-num text-[10px] text-[#b9d9c7]">
                          {btResult.trades.slice(-6).reverse().map((t, i) => (
                            <li key={i} className="flex justify-between rounded bg-black/60 px-2 py-1">
                              <span>{t.side.toUpperCase()} · {t.exitReason}</span>
                              <span className={t.netPoints >= 0 ? "text-[#00F48E]" : "text-[#ff4d5e]"}>{t.netPoints >= 0 ? "+" : ""}{t.netPoints.toFixed(1)} pts</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Activity log */}
            <section className="panel rounded-3xl p-4">
              <button type="button" onClick={() => setLogsOpen((o) => !o)} aria-expanded={logsOpen} className="flex min-h-[32px] w-full items-center justify-between text-left">
                <span className="label-tech text-[11px] text-[#8fb3a0]">Bot activity ({logs.length})</span>
                <span className="flex items-center gap-1 text-[11px] text-[#00F48E]">{logsOpen ? "Show less" : "Show all"} {logsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}</span>
              </button>
              {shownLogs.length === 0 ? (
                <p className="mt-2 text-xs text-[#6fa88b]">Engine decisions, rectangle reactions and skip reasons appear here.</p>
              ) : (
                <ul className="mt-2.5 max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
                  {shownLogs.map((l, i) => (
                    <li key={`${l.at}-${i}`} className="flex gap-2.5 rounded-lg bg-black/40 px-2.5 py-2 text-[11px] leading-snug">
                      <span className="font-mono-num shrink-0 text-[10px] text-[#6fa88b]">{new Date(l.at).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
                      <span className={l.kind === "error" ? "text-[#ff9aa4]" : l.kind === "trade" ? "text-[#00F48E]" : l.kind === "skip" ? "text-[#b9d9c7]" : "text-[#9ec7b1]"}>{l.text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {(actionErr || dataError) && (
              <div role="status" className="flex items-start justify-between gap-3 rounded-2xl border border-[#00F48E]/25 bg-[#00F48E]/[0.08] px-3.5 py-3 text-xs leading-relaxed text-[#b9d9c7]">
                <span>{actionErr || `Live sync paused: ${dataError}`}</span>
                {actionErr && <button type="button" onClick={() => setActionErr(null)} className="text-[#00F48E] underline">Dismiss</button>}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Fixed bottom dock */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#00F48E]/20 bg-[#020b05]/95 backdrop-blur lg:static lg:mt-6 lg:bg-transparent lg:backdrop-blur-none">
        <div className="mx-auto max-w-[430px] px-4 pt-2.5 lg:flex lg:max-w-6xl lg:items-center lg:justify-between lg:gap-8 lg:px-6 lg:pt-3 lg:pb-3" style={{ paddingBottom: "max(0.65rem, env(safe-area-inset-bottom))" }}>
          <p className="truncate font-mono-num text-[10px] text-[#8fb3a0]">
            {preview ? "Preview session · no broker linked" : `${broker?.login ? `MT5 #${broker.login}` : "MT5 account"} · ${broker?.server || "Linked server"}${broker?.isDemo ? " · Demo" : ""}`}
          </p>
          <div className="mt-1.5 grid grid-cols-[1fr_1fr_auto] items-center gap-3 lg:mt-0 lg:min-w-[460px]">
            <div>
              <p className="label-tech text-[9px]">Account balance</p>
              <p className="font-mono-num mt-0.5 text-sm font-bold text-white">{formatMoney(figures?.balance)}</p>
            </div>
            <div>
              <p className="label-tech text-[9px]">Equity</p>
              <p className="font-mono-num mt-0.5 text-sm font-bold text-[#00F48E]">{formatMoney(figures?.equity)}</p>
            </div>
            <button type="button" onClick={() => setConfirmDisconnect(true)} className="btn-danger flex min-h-[44px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold">
              <LogOut className="h-3.5 w-3.5" /> {preview ? "Exit" : "Disconnect"}
            </button>
          </div>
        </div>
      </div>

      {confirmDisconnect && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !disconnecting) setConfirmDisconnect(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Disconnect this device" className="panel panel-green w-full max-w-sm rounded-3xl p-5">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#00F48E]/25 bg-[#00F48E]/10 text-[#00F48E]"><Lock className="h-5 w-5" /></span>
            <h3 className="font-display mt-4 text-lg font-semibold text-white">{preview ? "Exit preview desk?" : "Disconnect this device?"}</h3>
            <p className="mt-2 text-xs leading-relaxed text-[#8fb3a0]">
              {preview ? "Returns to the access-code screen. No trades exist in preview." : "The robot stops opening new trades and this device locks back to the access-code screen. Open trades keep their MT5 stop losses and trailing protection."}
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <button ref={cancelRef} type="button" disabled={disconnecting} onClick={() => setConfirmDisconnect(false)} className="btn-ghost min-h-[48px] rounded-xl text-sm font-semibold">Stay</button>
              <button type="button" disabled={disconnecting} onClick={() => void disconnect()} className="btn-danger min-h-[48px] rounded-xl text-sm font-semibold">{disconnecting ? "Locking…" : preview ? "Exit" : "Disconnect"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
