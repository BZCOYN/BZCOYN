import { useEffect, useRef, useState } from "react";
import { apiFetch, fmtNum } from "@/lib/api";
import type { DeskBot, DeskPairAnalysis, DeskSnapshot, DeskTfBias, DeskTfName } from "@/lib/deskTypes";

export const DEFAULT_PAIRS = ["FXVOL20", "FXVOL60", "FLIPX4", "FLIPX5"] as const;
const TF_ORDER: DeskTfName[] = ["D", "H4", "H1", "M30", "M15", "M5"];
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

function alignment(row: DeskPairAnalysis) {
  const known = TF_ORDER.map((tf) => row.frames?.[tf]).filter((v): v is DeskTfBias => v === "bull" || v === "bear");
  if (!known.length) return "Waiting on closed candles.";
  const bulls = known.filter((v) => v === "bull").length;
  const bears = known.length - bulls;
  const htf = (["D", "H4", "H1"] as DeskTfName[]).map((tf) => row.frames?.[tf]).filter((v): v is DeskTfBias => v === "bull" || v === "bear");
  const ltf = (["M15", "M5"] as DeskTfName[]).map((tf) => row.frames?.[tf]).filter((v): v is DeskTfBias => v === "bull" || v === "bear");
  const htfSide = htf.length && htf.every((v) => v === htf[0]) ? htf[0] : null;
  const ltfSide = ltf.length && ltf.every((v) => v === ltf[0]) ? ltf[0] : null;
  if (htfSide && ltfSide && htfSide === ltfSide) {
    return `Higher frames and the scalp frames are ${htfSide === "bull" ? "bullish" : "bearish"} together.`;
  }
  if (htfSide && ltfSide && htfSide !== ltfSide) {
    return `Higher frames ${htfSide === "bull" ? "bullish" : "bearish"}, scalp frames ${ltfSide === "bull" ? "bullish" : "bearish"}.`;
  }
  if (bulls && bears) return `${bulls} bullish · ${bears} bearish across the board.`;
  return bulls ? "The readable frames are bullish." : "The readable frames are bearish.";
}

function PriceCell({ value }: { value: string | null }) {
  const prev = useRef<string | null>(null);
  const [flash, setFlash] = useState<"up" | "down" | null>(null);
  useEffect(() => {
    if (value == null || prev.current == null || value === prev.current) {
      prev.current = value;
      return;
    }
    const up = Number(value) > Number(prev.current);
    prev.current = value;
    setFlash(up ? "up" : "down");
    const t = window.setTimeout(() => setFlash(null), 700);
    return () => window.clearTimeout(t);
  }, [value]);
  return (
    <span className={`font-mono text-[13px] tabular-nums ${flash === "up" ? "desk-flash-up" : flash === "down" ? "desk-flash-down" : "text-white"}`}>
      {value ?? "—"}
    </span>
  );
}

function MoneyLimit({ label, saved, editing, draft, onDraft, onEdit, onSave }: {
  label: string;
  saved: number;
  editing: boolean;
  draft: string;
  onDraft: (v: string) => void;
  onEdit: () => void;
  onSave: (value: string) => void;
}) {
  if (!editing && saved > 0) {
    return (
      <div className="flex items-center justify-between text-[11px] text-white/55">
        <span>{label}</span>
        <span className="flex items-center gap-2">
          <span className="font-mono text-white">{saved}</span>
          <button type="button" onClick={onEdit} className="border border-white/15 px-2 py-1 text-white/70">Edit</button>
        </span>
      </div>
    );
  }
  return (
    <label className="flex items-center justify-between gap-2 text-[11px] text-white/55">
      <span>{label}</span>
      <input
        value={draft}
        onChange={(e) => onDraft(e.target.value.replace(/[^0-9.]/g, ""))}
        onBlur={(e) => onSave(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.currentTarget.blur(); } }}
        className="w-20 border border-white/15 bg-black px-2 py-1.5 text-right font-mono text-white"
      />
    </label>
  );
}

export default function TickwirePanel({ snapshot, fresh, syncing, dataError, onRefresh, onBotChange }: TickwirePanelProps) {
  const bot = snapshot?.bot ?? null;
  const live = Boolean(bot?.running);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [lot, setLot] = useState("0.01");
  const [autoLot, setAutoLot] = useState(false);
  const [dailyLoss, setDailyLoss] = useState("0");
  const [profitTarget, setProfitTarget] = useState("0");
  const [lossEdit, setLossEdit] = useState(false);
  const [targetEdit, setTargetEdit] = useState(false);
  const [logsOpen, setLogsOpen] = useState(true);
  const [beNote, setBeNote] = useState<string | null>(null);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [safetyConfirm, setSafetyConfirm] = useState("");
  const [clock, setClock] = useState(joburgClock);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const shownLot = live && bot?.lotSize ? String(bot.lotSize) : lot;
  const savedLoss = bot?.dailyLossAmount ?? 0;
  const savedTarget = bot?.target ?? 0;

  useEffect(() => {
    const t = window.setInterval(() => setClock(joburgClock()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const figures = snapshot?.figures ?? null;
  const stats = snapshot?.stats ?? null;
  const positions = (snapshot?.positions ?? []).filter((p) => !hiddenIds.includes(p.id));
  const analysis = snapshot?.analysis?.pairs?.length ? snapshot.analysis.pairs : DEFAULT_PAIRS.map((pair) => ({
    pair, label: PAIR_LABEL[pair], bid: null, ask: null, frames: { D: null, H4: null, H1: null, M30: null, M15: null, M5: null },
  }));
  const floating = stats?.floatingProfit ?? null;
  const shownPnl = figures ? floating : null;
  const pnlTone = shownPnl == null || shownPnl === 0 ? "text-white" : shownPnl > 0 ? "text-[#00F48E]" : "text-[#ff4d5e]";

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
        const symbols = [...DEFAULT_PAIRS];
        const updated = await apiFetch<DeskBot>("/api/desk/bot/start", {
          method: "POST",
          body: JSON.stringify({ symbols, useAi: true, target: savedTarget || 0, mode: "hft", lotSize: shownLot || "0.01", autoLot, orders: 1, basket: 0, overall: 0, maxOpenLots: 0, maxMarginUsagePct: 0, maxDailyLossPct: 0, liveEnabled: false, multiOrder: false }),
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

  async function saveLimits(nextLoss = dailyLoss, nextTarget = profitTarget) {
    if (nextLoss === "" || nextTarget === "") return;
    const dailyLossAmount = Number(nextLoss) || 0;
    const target = Number(nextTarget) || 0;
    try {
      const updated = await apiFetch<DeskBot>("/api/desk/bot/limits", {
        method: "POST",
        body: JSON.stringify({ dailyLossAmount, profitTarget: target, equity: figures?.equity ?? 0 }),
      });
      onBotChange(updated);
      setLossEdit(false);
      setTargetEdit(false);
      setDailyLoss(String(dailyLossAmount));
      setProfitTarget(String(target));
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
    if (safetyConfirm !== "EMERGENCY") {
      setErr("Type EMERGENCY to confirm shutdown.");
      return;
    }
    try {
      await apiFetch("/api/desk/bot/emergency", {
        method: "POST",
        body: JSON.stringify({ confirm: "EMERGENCY" }),
        timeoutMs: 20_000,
      });
      setSafetyConfirm("");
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

  return (
    <div className="min-h-100dvh bg-black text-[#f3f3f3]">
      <div className="mx-auto w-full max-w-[430px] px-4 pb-12 pt-5">
        <header className="flex items-end justify-between border-b border-[#00F48E]/25 pb-3">
          <div className="flex items-center gap-3">
            <img src="/brand/coyn-logo.png" alt="COYN POWER" className="h-11 w-11 object-contain" />
            <div>
              <p className="text-[15px] font-semibold tracking-[0.04em]">COYN POWER</p>
              <p className="mt-0.5 text-[10px] uppercase tracking-[0.22em] text-[#00F48E]">M5 scalping desk</p>
            </div>
          </div>
          <div className="text-right">
            <p className="font-mono text-[12px] text-white/80">{clock}</p>
            <p className="mt-0.5 flex items-center justify-end gap-1.5 text-[10px] uppercase tracking-[0.16em] text-white/45">
              <span className={`h-1.5 w-1.5 rounded-full ${fresh ? "bg-[#00F48E] desk-live-dot" : "bg-white/30"}`} />
              {fresh ? (syncing ? "Updating" : live ? "Scanning" : "Live") : "Connecting"}
            </p>
          </div>
        </header>

        <section className="mt-4 grid grid-cols-3 gap-px bg-[#00F48E]/20">
          <div className="bg-black px-2.5 py-2.5">
            <p className="text-[10px] uppercase tracking-[0.16em] text-white/40">Balance</p>
            <p className="mt-1 font-mono text-[13px] font-medium">{money(figures?.balance, figures?.currency)}</p>
          </div>
          <div className="bg-black px-2.5 py-2.5">
            <p className="text-[10px] uppercase tracking-[0.16em] text-white/40">Equity</p>
            <p className="mt-1 font-mono text-[13px] font-medium text-[#00F48E]">{money(figures?.equity, figures?.currency)}</p>
          </div>
          <div className="bg-black px-2.5 py-2.5">
            <p className="text-[10px] uppercase tracking-[0.16em] text-white/40">Open P&L</p>
            <p className={`mt-1 font-mono text-[13px] font-medium ${pnlTone}`}>{money(shownPnl, figures?.currency)}</p>
          </div>
        </section>

        <p className="mt-2 text-[11px] text-white/40">
          {snapshot?.broker?.login ? `#${snapshot.broker.login}` : "Account waiting"} · {snapshot?.broker?.server || "broker not linked"} · {snapshot?.broker?.connected ? "connected" : "checking"}
          {snapshot?.broker?.isDemo === false ? " · live orders stay off" : snapshot?.broker?.isDemo ? " · demo" : ""}
        </p>

        <section className="mt-5 border border-white/10 px-3 py-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[13px] font-semibold">{live ? "Robot scanning" : "Robot idle"}</p>
              <p className="mt-1 text-[11px] leading-relaxed text-white/45">Closed M5 entries with CP Structure. Stop and lot stay as set.</p>
            </div>
            <span className={`shrink-0 border px-2 py-1 text-[10px] uppercase tracking-[0.14em] ${live ? "border-[#00F48E]/50 text-[#00F48E]" : "border-white/15 text-white/40"}`}>
              {live ? "On" : "Off"}
            </span>
          </div>
          <button type="button" onClick={() => void toggle()} disabled={busy} className={`mt-4 flex min-h-12 w-full items-center justify-center text-[13px] font-semibold tracking-wide ${live ? "bg-[#ff4d5e] text-white" : "bg-[#00F48E] text-black"} disabled:opacity-50`}>
            {busy ? "Working…" : live ? "Stop" : "Start"}
          </button>
          <div className="mt-3 flex items-center gap-2 text-[11px] text-white/50">
            <label className="flex items-center gap-2">
              Lot
              <input value={shownLot} onChange={(e) => setLot(e.target.value.replace(/[^0-9.]/g, ""))} disabled={live} className="w-16 border border-white/15 bg-black px-2 py-1.5 font-mono text-white" />
            </label>
            <button
              type="button"
              disabled={live}
              onClick={() => setAutoLot((v) => !v)}
              className={`border px-2 py-1.5 ${autoLot ? "border-[#00F48E] text-[#00F48E]" : "border-white/15 text-white/50"}`}
              title="Raise the lot as the balance grows"
            >
              Auto
            </button>
          </div>
          <div className="mt-3 space-y-2">
            <MoneyLimit label="Daily loss ($)" saved={savedLoss} editing={lossEdit || !(savedLoss > 0)} draft={lossEdit || !(savedLoss > 0) ? dailyLoss : String(savedLoss)} onDraft={setDailyLoss} onEdit={() => { setDailyLoss(String(savedLoss)); setLossEdit(true); }} onSave={(value) => void saveLimits(value, targetEdit || !(savedTarget > 0) ? profitTarget : String(savedTarget))} />
            <MoneyLimit label="Profit target ($)" saved={savedTarget} editing={targetEdit || !(savedTarget > 0)} draft={targetEdit || !(savedTarget > 0) ? profitTarget : String(savedTarget)} onDraft={setProfitTarget} onEdit={() => { setProfitTarget(String(savedTarget)); setTargetEdit(true); }} onSave={(value) => void saveLimits(lossEdit || !(savedLoss > 0) ? dailyLoss : String(savedLoss), value)} />
            <p className="text-[10px] text-white/35">0 means off. A new amount starts counting from now.</p>
          </div>
          {bot?.phase && (bot.phase.includes("Daily loss reached") || bot.phase.includes("Profit target reached")) && (
            <p className="mt-2 text-[11px] text-[#ff4d5e]">{bot.phase}</p>
          )}
          {(err || dataError) && <p className="mt-2 text-xs text-[#ff4d5e]">{err || dataError}</p>}
        </section>

        <section className="mt-5">
          <div className="flex items-center justify-between gap-2">
            <button type="button" onClick={() => void breakEven()} className="border border-white/15 px-2.5 py-1.5 text-[11px] text-white/80" title="Moves the stop to entry plus the spread on every open trade that is in profit beyond the broker minimum stop distance. This is not a trailing stop. The robot also does this automatically at +1R.">
              Break even
            </button>
            <h2 className="text-[13px] font-semibold tracking-wide">Live trades</h2>
            <button type="button" onClick={() => void closeAll()} className="border border-[#ff4d5e]/45 px-2.5 py-1.5 text-[11px] text-[#ff4d5e]">
              Close all
            </button>
          </div>
          <p className="mt-1 text-right font-mono text-[12px] text-white/70">Floating {money(shownPnl, figures?.currency)}</p>
          <p className="mt-1 text-[10px] leading-snug text-white/35">Break even moves SL to entry plus spread on each open trade that is past the broker minimum stop distance. Auto break-even still waits for +1R. It does not trail.</p>
          {beNote && <p className="mt-1 text-[11px] text-white/50">{beNote}</p>}
          <div className="mt-2 space-y-px bg-white/10">
            {positions.length === 0 && <p className="bg-black px-1 py-4 text-xs text-white/40">No open trades.</p>}
            {positions.map((p) => (
              <div key={p.id} className="flex items-center justify-between bg-black py-3">
                <div>
                  <p className="text-[13px] font-medium">{pairName(p.symbol, p.base)}</p>
                  <p className={`mt-0.5 text-[11px] uppercase tracking-[0.14em] ${p.side === "buy" ? "text-[#00F48E]" : "text-[#ff4d5e]"}`}>
                    {p.side}{p.grade ? ` · ${p.grade}` : ""}
                  </p>
                  <p className="mt-0.5 text-[10px] text-white/40">{p.comment || "—"}</p>
                </div>
                <div className="text-right">
                  <p className={`font-mono text-[14px] ${p.netProfit >= 0 ? "text-[#00F48E]" : "text-[#ff4d5e]"}`}>{money(p.netProfit, figures?.currency)}</p>
                  <button type="button" onClick={() => void closeOne(p.id)} className="mt-1 text-[11px] text-[#ff4d5e]">Close</button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-5">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="text-[13px] font-semibold tracking-wide">Scanning</h2>
            <span className="text-[10px] uppercase tracking-[0.16em] text-white/35">Bid</span>
          </div>
          <div className="divide-y divide-white/10 border-y border-white/10">
            {analysis.map((row) => {
              const pending = bot?.pending?.find((s) => s.base === row.pair);
              return (
                <div key={row.pair} className="py-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[13px] text-white/80">{row.label}</span>
                    <PriceCell value={row.bid} />
                  </div>
                  <p className="mt-1 text-[11px] text-white/45">{live ? (bot?.status?.[row.pair] || "Waiting for first scan") : "Start the robot to scan this pair."}</p>
                  {pending && (
                    <div className="mt-1.5 flex items-center gap-2">
                      <span className="text-[11px] text-white/70">{pending.grade} {pending.side.toUpperCase()}</span>
                      <button type="button" onClick={() => void decide(row.pair, "allow")} className="border border-[#00F48E]/50 px-2 py-1 text-[11px] text-[#00F48E]">Allow</button>
                      <button type="button" onClick={() => void decide(row.pair, "deny")} className="border border-white/20 px-2 py-1 text-[11px] text-white/70">Deny</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {live && <p className="mt-2 text-[11px] text-white/55">{bot?.phase || "Scanning the four pairs."}</p>}
          {bot?.lastTickAt && live && <p className="mt-1 text-[10px] text-white/30">Last check {new Date(bot.lastTickAt).toLocaleTimeString("en-GB", { timeZone: "Africa/Johannesburg" })}</p>}
        </section>

        <section className="mt-5">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="text-[13px] font-semibold tracking-wide">Multi-timeframe</h2>
            <span className="text-[10px] uppercase tracking-[0.16em] text-white/35">Closed bars</span>
          </div>
          <div className="overflow-hidden border border-white/10">
            <div className="grid grid-cols-6 bg-white/[0.03] px-2 py-1.5 text-center text-[9px] uppercase tracking-[0.12em] text-white/40">
              {TF_ORDER.map((tf) => <span key={tf}>{tf}</span>)}
            </div>
            {analysis.map((row) => (
              <div key={row.pair} className="border-t border-white/10 px-2 py-2">
                <p className="mb-1 text-[11px] text-white/70">{row.label}</p>
                <div className="grid grid-cols-6 items-center text-center">
                  {TF_ORDER.map((tf) => {
                    const bias = row.frames?.[tf] ?? null;
                    const tone = bias === "bull" ? "text-[#00F48E]" : bias === "bear" ? "text-[#ff4d5e]" : "text-white/25";
                    return <span key={tf} className={`font-mono text-[10px] font-medium ${tone}`}>{biasWord(bias)}</span>;
                  })}
                </div>
                <p className="mt-1 text-[10px] leading-snug text-white/40">{alignment(row)}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-5">
          <button type="button" onClick={() => setSafetyOpen((v) => !v)} className="flex w-full items-center justify-between text-[13px] font-semibold">
            <span>Safety</span>
            <span className="text-[11px] font-normal text-white/40">{safetyOpen ? "Close" : "Open"}</span>
          </button>
          {safetyOpen && (
            <div className="mt-2 space-y-2 border border-white/10 p-3 text-[11px] text-white/60">
              <p>Emergency shutdown stops the robot and cancels pending signals. It does not close open trades. Use Close all for that.</p>
              <input value={safetyConfirm} onChange={(e) => setSafetyConfirm(e.target.value)} placeholder="Type EMERGENCY" className="w-full border border-white/15 bg-black px-2 py-1.5 font-mono text-white" />
              <button type="button" onClick={() => void emergency()} className="min-h-10 w-full border border-[#ff4d5e]/45 text-[12px] text-[#ff4d5e]">Emergency shutdown</button>
            </div>
          )}
        </section>

        <section className="mt-5">
          <button type="button" onClick={() => setLogsOpen((v) => !v)} className="flex w-full items-center justify-between text-[13px] font-semibold">
            <span>Tape log</span>
            <span className="text-[11px] font-normal text-white/40">{logsOpen ? "Close" : "Open"}</span>
          </button>
          {logsOpen && (
            <div className="mt-2 max-h-64 space-y-1 overflow-auto border border-white/10 p-3">
              {logs.length === 0 && <p className="text-xs text-white/40">No logs yet.</p>}
              {logs.map((l, i) => (
                <p key={`${l.at}-${i}`} className={`text-[11px] leading-relaxed ${l.kind === "error" ? "text-[#ff4d5e]" : l.kind === "trade" ? "text-[#00F48E]" : "text-white/60"}`}>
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
