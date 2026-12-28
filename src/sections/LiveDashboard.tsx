import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, FlaskConical, LogOut, OctagonX, Play, Plus, RefreshCw, Square, TrendingUp } from "lucide-react";
import type {
  BacktestResult, ClosedResultDTO, HistoryDTO, LiveStateDTO, PositionDTO,
} from "@contracts/bzcoyn";
import { apiFetch, fmtNum, fmtSigned, pnlColor } from "@/lib/api";
import { BrandLogo, Modal, ModelLogos, StatusBadge } from "@/components/BrandBits";

type Notice = { kind: "info" | "error" | "ok"; text: string } | null;

export default function LiveDashboard({
  isDemoView, initialAccountId, initialNotice, onExitDemo, onBackToConnect,
}: {
  isDemoView: boolean;
  initialAccountId: string | null;
  initialNotice?: string;
  onExitDemo: () => void;
  onBackToConnect: () => void;
}) {
  const [live, setLive] = useState<LiveStateDTO | null>(null);
  const [activeId, setActiveId] = useState<string | null>(initialAccountId);
  const [history, setHistory] = useState<HistoryDTO | null>(null);
  const [notice, setNotice] = useState<Notice>(initialNotice ? { kind: "info", text: initialNotice } : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [lowerTab, setLowerTab] = useState<"results" | "backtest">("results");

  // Ticket state
  const [symbol, setSymbol] = useState("XAUUSD");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [volume, setVolume] = useState("0.01");
  const [stopLoss, setStopLoss] = useState("");
  const [takeProfit, setTakeProfit] = useState("");
  const ticketKeyRef = useRef(crypto.randomUUID());

  const [modal, setModal] = useState<
    | { kind: "closeAll" }
    | { kind: "disconnect" }
    | { kind: "order" }
    | { kind: "closeOne"; pos: PositionDTO }
    | null
  >(null);
  const [confirmLiveBox, setConfirmLiveBox] = useState(false);

  // Backtest state
  const [btSymbol, setBtSymbol] = useState("XAUUSD");
  const [btCount, setBtCount] = useState(800);
  const [btComm, setBtComm] = useState("0");
  const [btBusy, setBtBusy] = useState(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);
  const [btError, setBtError] = useState<string | null>(null);

  const pollingRef = useRef(false);
  const activeRef = useRef(activeId);
  activeRef.current = activeId;

  const loadLive = useCallback(async () => {
    if (pollingRef.current || isDemoView) return;
    pollingRef.current = true;
    try {
      const id = activeRef.current;
      const q = id ? `?accountId=${encodeURIComponent(id)}` : "";
      const r = await apiFetch<LiveStateDTO>(`/api/broker/live${q}`);
      setLive(r);
      if (!activeRef.current && r.account?.id) setActiveId(r.account.id);
    } catch (e) {
      setNotice({ kind: "error", text: e instanceof Error ? e.message : "Could not read live broker state." });
    } finally {
      pollingRef.current = false;
    }
  }, [isDemoView]);

  const loadHistory = useCallback(async () => {
    const id = activeRef.current;
    if (!id || isDemoView) return;
    try {
      const h = await apiFetch<HistoryDTO>(`/api/broker/history?accountId=${encodeURIComponent(id)}`);
      setHistory(h);
    } catch { /* non-fatal */ }
  }, [isDemoView]);

  useEffect(() => {
    if (isDemoView) {
      apiFetch<LiveStateDTO>("/api/broker/session").then((s) => {
        setLive({
          ...s, isDemoView: true, status: "Disconnected", statusDetail: "Demo tour — not connected to a broker",
          account: null, summary: null, positions: [], quotes: [],
          engine: { ...s.engine, running: false, lastError: null },
        });
        setVolume(s.settings.lotSize);
        setBtComm(s.settings.commissionPerLot);
      }).catch(() => undefined);
      return;
    }
    loadLive();
    loadHistory();
    const t1 = setInterval(loadLive, 4000);
    const t2 = setInterval(loadHistory, 20_000);
    return () => { clearInterval(t1); clearInterval(t2); };
  }, [isDemoView, loadLive, loadHistory]);

  useEffect(() => {
    if (!live || stopLoss || takeProfit) return;
    const sug = live.suggestedStops[symbol];
    if (sug) { setStopLoss(sug[side].sl); setTakeProfit(sug[side].tp); }
  }, [live, symbol, side, stopLoss, takeProfit]);

  const status = live?.status || "Connecting";
  const settings = live?.settings;
  const positions = live?.positions || [];
  const currency = live?.summary?.currency || null;

  function applySuggested() {
    const sug = live?.suggestedStops[symbol];
    if (!sug) {
      setNotice({ kind: "info", text: "Live ATR/quote data for this symbol is not ready yet — enter SL and TP manually." });
      return;
    }
    setStopLoss(sug[side].sl);
    setTakeProfit(sug[side].tp);
  }

  async function runAction(label: string, fn: () => Promise<string>) {
    if (busy) return;
    setBusy(label);
    try {
      const msg = await fn();
      if (msg) setNotice({ kind: "ok", text: msg });
    } catch (e) {
      setNotice({ kind: "error", text: e instanceof Error ? e.message : "Action failed." });
    } finally {
      setBusy(null);
      setModal(null);
      await loadLive();
      await loadHistory();
    }
  }

  function onStart() {
    if (!activeId) return;
    runAction("start", async () => (await apiFetch<{ message: string }>("/api/broker/engine", {
      method: "POST", body: JSON.stringify({ accountId: activeId, action: "start" }),
    })).message);
  }
  function onStop() {
    if (!activeId) return;
    runAction("stop", async () => (await apiFetch<{ message: string }>("/api/broker/engine", {
      method: "POST", body: JSON.stringify({ accountId: activeId, action: "stop" }),
    })).message);
  }

  function confirmAction() {
    if (!modal || !activeId) return;
    const m = modal;
    if (m.kind === "closeAll") {
      runAction("closeAll", async () => {
        const r = await apiFetch<{ closedCount: number; failedCount: number; results: { ok: boolean; message: string; symbol: string }[] }>("/api/broker/positions/close-all", {
          method: "POST", body: JSON.stringify({ accountId: activeId, confirm: true }),
        });
        const failed = r.results.filter((x) => !x.ok).map((x) => `${x.symbol}: ${x.message}`).join(" | ");
        if (r.failedCount > 0) {
          setNotice({ kind: "error", text: `Close all finished: ${r.closedCount} closed, ${r.failedCount} failed. ${failed}` });
          return "";
        }
        return `Close all finished: ${r.closedCount} position(s) closed at broker.`;
      });
    } else if (m.kind === "disconnect") {
      runAction("disconnect", async () => {
        const r = await apiFetch<{ message: string }>("/api/broker/disconnect", {
          method: "POST", body: JSON.stringify({ accountId: activeId }),
        });
        setTimeout(() => onBackToConnect(), 600);
        return r.message;
      });
    } else if (m.kind === "closeOne") {
      runAction("closeOne", async () => {
        const r = await apiFetch<{ ok: boolean; state: string; message: string }>("/api/broker/positions/close", {
          method: "POST", body: JSON.stringify({ accountId: activeId, positionId: m.pos.brokerPositionId, idempotencyKey: crypto.randomUUID() }),
        });
        if (!r.ok) { setNotice({ kind: "error", text: `Position close (${r.state}): ${r.message}` }); return ""; }
        return `Position ${m.pos.symbol} close order: ${r.state}.`;
      });
    } else if (m.kind === "order") {
      if (!stopLoss) { setNotice({ kind: "error", text: "Stop loss is required before sending an order." }); setModal(null); return; }
      runAction("order", async () => {
        const r = await apiFetch<{ ok: boolean; state: string; message: string; reasons?: string[]; order?: { filledPrice: string | null; id: string } }>("/api/broker/orders/market", {
          method: "POST",
          body: JSON.stringify({
            accountId: activeId, symbol: symbol.trim(), side, volume, stopLoss,
            takeProfit: takeProfit || undefined, idempotencyKey: ticketKeyRef.current,
            confirmLive: confirmLiveBox,
          }),
        });
        setConfirmLiveBox(false);
        ticketKeyRef.current = crypto.randomUUID();
        if (!r.ok) {
          setNotice({ kind: "error", text: `Order not opened (${r.state}): ${[r.message, ...(r.reasons || []).filter((x) => !r.message.includes(x))].join(" ")}` });
          return "";
        }
        return `Broker order ${r.state}${r.order?.filledPrice ? ` at ${r.order.filledPrice}` : ""}. ${r.message}`;
      });
    }
  }

  async function runBacktest(e: React.FormEvent) {
    e.preventDefault();
    if (btBusy || !activeId || isDemoView) return;
    setBtBusy(true); setBtError(null);
    try {
      const r = await apiFetch<BacktestResult>("/api/broker/backtest", {
        method: "POST",
        body: JSON.stringify({ accountId: activeId, symbol: btSymbol.trim(), count: btCount, commissionPerLot: btComm || "0", lotSize: volume || "0.01" }),
      });
      setBtResult(r);
    } catch (e) {
      setBtError(e instanceof Error ? e.message : "Backtest failed.");
      setBtResult(null);
    } finally { setBtBusy(false); }
  }

  const symbolOptions = useMemo(() => {
    const set = new Set<string>([...(settings?.symbols || []), ...(live?.quotes || []).map((q) => q.symbol), symbol]);
    return [...set];
  }, [settings?.symbols, live?.quotes, symbol]);

  const env = live?.account?.environment ?? null;
  const isLiveLike = env !== "demo";

  return (
    <div className="shell-grid min-h-100dvh pb-12">
      <div className="mx-auto w-full max-w-6xl px-4 pt-5 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <BrandLogo showTag />
            {live && live.accounts.length > 1 && !isDemoView && (
              <select
                aria-label="Select connected account"
                value={activeId || ""}
                onChange={(e) => { setActiveId(e.target.value); setHistory(null); setBtResult(null); }}
                className="rounded-xl border border-white/15 bg-black px-3 py-2 font-mono-num text-xs text-white"
              >
                {live.accounts.map((a) => <option key={a.id} value={a.id}>{a.login} · {a.server}</option>)}
              </select>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <ModelLogos models={live?.models || { primary: null, reviewer: null }} />
            <StatusBadge status={status} />
          </div>
        </header>

        {isDemoView && (
          <div className="panel-blue panel mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[#1E7BFF]/45 p-4">
            <div>
              <p className="font-display text-sm font-semibold tracking-wide text-[#7db6ff]">DEMO VIEW · LOOK AROUND · NO ORDERS</p>
              <p className="mt-1 text-xs text-[#9aa4b2]">Layout preview only. No broker is connected, all figures are shown as —, and every order control is disabled.</p>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={onExitDemo} className="btn-primary min-h-11 rounded-xl px-4 text-xs">Connect broker</button>
              <button type="button" onClick={onExitDemo} className="btn-ghost min-h-11 rounded-xl px-4 text-xs">Back</button>
            </div>
          </div>
        )}

        {live?.statusDetail && status !== "Disconnected" && (
          <div className="mt-4 flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.025] px-4 py-3 text-xs text-[#b7c0cc]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#1E7BFF]" /> {live.statusDetail}
          </div>
        )}
        {env !== "demo" && !isDemoView && (
          <div className="mt-3 rounded-xl border border-[#ff4d5e]/30 bg-[#ff4d5e]/[0.06] px-4 py-3 text-xs text-[#ffb3ba]">
            {env === "live" ? "LIVE BROKER ACCOUNT" : "ACCOUNT ENVIRONMENT UNVERIFIED"} — orders are blocked unless live trading is switched on and confirmed in Admin. {settings?.liveTradingEnabled ? "Admin switch is ON." : "Admin switch is OFF."}
          </div>
        )}
        {(live?.engine.lastError || settings?.emergencyStop || live?.engine.dailyHalted || live?.engine.pauseReason) && (
          <div className={`mt-3 rounded-xl border px-4 py-3 text-xs leading-relaxed ${
            live?.engine.lastError || settings?.emergencyStop || live?.engine.dailyHalted
              ? "border-[#ff4d5e]/30 bg-[#ff4d5e]/[0.06] text-[#ffb3ba]"
              : "border-white/10 bg-white/[0.025] text-[#9ec8ff]"
          }`}>
            {settings?.emergencyStop && <strong>Emergency stop active. </strong>}
            {live?.engine.dailyHalted && <strong>Daily loss limit reached — stopped for today. </strong>}
            {live?.engine.lastError || live?.engine.pauseReason}
          </div>
        )}
        {notice && (
          <div role="status" className={`mt-4 flex items-start justify-between gap-4 rounded-xl border px-4 py-3 text-xs leading-relaxed ${
            notice.kind === "error" ? "border-[#ff4d5e]/40 bg-[#ff4d5e]/10 text-[#ffc2c7]" :
            notice.kind === "ok" ? "border-[#1E7BFF]/40 bg-[#1E7BFF]/10 text-[#cfe3ff]" : "border-white/15 bg-white/[0.04] text-white"
          }`}>
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="shrink-0 text-white/60 hover:text-white" aria-label="Dismiss message">✕</button>
          </div>
        )}

        {/* Summary */}
        <section className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <SummaryTile label="Equity" value={live?.summary?.equity != null ? `${fmtNum(live.summary.equity)} ${currency || ""}` : "—"} />
          <SummaryTile label="Floating P/L" value={fmtSigned(live?.summary?.floatingProfit)} valueClass={pnlColor(live?.summary?.floatingProfit)} />
          <SummaryTile label="Today's net (after costs)" value={history?.todayNet != null ? fmtSigned(history.todayNet) : "—"} valueClass={pnlColor(history?.todayNet)} />
          <SummaryTile label="Open positions" value={`${positions.length} / ${settings?.maxPositions ?? "—"}`} />
        </section>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-black/60 px-4 py-3 text-xs text-[#9aa4b2]">
          <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono-num">
            <span>Balance: <strong className="text-white">{fmtNum(live?.summary?.balance)} {currency || ""}</strong></span>
            <span>Free margin: <strong className="text-white">{fmtNum(live?.summary?.freeMargin)}</strong></span>
            <span>Today new: <strong className="text-white">{live?.engine.dailyNewTrades ?? "—"} / {settings?.maxDailyTrades ?? "—"}</strong></span>
            <span>Engine: <strong className={live?.engine.running ? "text-[#4f9dff]" : "text-white"}>{live?.engine.running ? "Running" : "Stopped"}</strong></span>
          </div>
          <span className="text-[10px]">— means broker has not reported a value</span>
        </div>

        {/* Controls */}
        <section aria-label="Robot controls" className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
          <button type="button" onClick={onStart} disabled={isDemoView || status !== "Connected" || Boolean(busy) || live?.engine.running} className="btn-primary flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-sm">
            <Play className="h-4 w-4" /> {busy === "start" ? "Starting…" : "Start"}
          </button>
          <button type="button" onClick={onStop} disabled={isDemoView || Boolean(busy) || !live?.engine.running} className="btn-ghost flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-sm">
            <Square className="h-4 w-4" /> Stop
          </button>
          <button type="button" onClick={() => setModal({ kind: "closeAll" })} disabled={isDemoView || positions.length === 0 || Boolean(busy)} className="btn-danger flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-sm">
            <OctagonX className="h-4 w-4" /> Close all
          </button>
          <button type="button" onClick={() => setModal({ kind: "disconnect" })} disabled={isDemoView || !live?.account || Boolean(busy)} className="btn-ghost flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-sm text-[#ff9aa4]">
            <LogOut className="h-4 w-4" /> Disconnect
          </button>
        </section>

        <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_350px]">
          <div className="space-y-5">
            {/* Market scan */}
            <section className="panel rounded-3xl p-5">
              <div className="flex items-center justify-between">
                <h2 className="font-display flex items-center gap-2 text-base font-semibold"><TrendingUp className="h-4 w-4 text-[#1E7BFF]" /> Market scan</h2>
                <span className="font-mono-num text-[11px] text-[#8c96a5]">
                  {isDemoView ? "Demo view" : live?.engine.running ? "Robot active" : "Monitoring"}
                </span>
              </div>
              {live && live.quotes.length > 0 && !isDemoView ? (
                <div className="mt-4 divide-y divide-white/8">
                  {live.quotes.map((q) => (
                    <div key={q.symbol} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="flex items-center gap-3">
                        <span className="font-mono-num font-semibold">{q.symbol}</span>
                        <span className={`rounded-md px-2 py-0.5 text-[10px] ${q.stale ? "bg-[#ff4d5e]/15 text-[#ff9aa4]" : q.marketOpen === false ? "bg-white/10 text-white/65" : "bg-[#1E7BFF]/15 text-[#7db6ff]"}`}>
                          {q.stale ? "Stale quote" : q.marketOpen === false ? "Closed" : "Quotes live"}
                        </span>
                      </div>
                      <div className="font-mono-num flex items-center gap-4 text-xs text-[#b7c0cc]">
                        <span>Bid <strong className="text-white">{q.bid || "—"}</strong></span>
                        <span>Ask <strong className="text-white">{q.ask || "—"}</strong></span>
                        <span>Spread <strong className="text-white">{q.spread ?? "—"}</strong></span>
                        <span className="min-w-[78px] text-right text-[#6fb1ff]">{live.engine.running && !q.stale ? "Analysing…" : "Paused"}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="mt-4 rounded-xl border border-dashed border-white/10 py-7 text-center text-xs text-[#8c96a5]">
                  {isDemoView ? "No broker quotes in demo view — real bid, ask and spread appear here after connection." : "Waiting for broker quotes…"}
                </div>
              )}
            </section>

            {/* Positions */}
            <section className="panel rounded-3xl p-5">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-semibold">Live trades <span className="font-mono-num ml-1 text-xs text-[#8c96a5]">({positions.length})</span></h2>
                <button type="button" onClick={() => { loadLive(); loadHistory(); }} className="btn-ghost flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs">
                  <RefreshCw className="h-3.5 w-3.5" /> Refresh
                </button>
              </div>
              {positions.length === 0 ? (
                <div className="mt-4 rounded-xl border border-dashed border-white/10 py-10 text-center">
                  <p className="text-sm text-white/80">No open positions reported by MT5</p>
                  <p className="mt-1 text-xs text-[#7f8a99]">Positions appear here only when the broker reports them. Check MT5 mobile/desktop to compare.</p>
                </div>
              ) : (
                <div className="mt-4 divide-y divide-white/8">
                  {positions.map((p) => (
                    <div key={p.brokerPositionId} className="py-3.5 first:pt-1 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono-num font-semibold">{p.symbol}</span>
                          <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${p.side === "buy" ? "bg-[#1E7BFF]/20 text-[#7db6ff]" : "bg-[#ff4d5e]/15 text-[#ff8b96]"}`}>
                            {p.side}
                          </span>
                          <span className="font-mono-num text-xs text-[#9aa4b2]">{p.volume ?? "—"} lots</span>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className={`font-mono-num text-sm font-semibold ${pnlColor(p.profit)}`}>{fmtSigned(p.profit)} {currency || ""}</span>
                          <button
                            type="button" disabled={isDemoView || Boolean(busy)}
                            onClick={() => setModal({ kind: "closeOne", pos: p })}
                            className="btn-ghost min-h-10 rounded-lg px-3 text-xs"
                          >Close</button>
                        </div>
                      </div>
                      <div className="font-mono-num mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-[#8c96a5]">
                        <span>Open {p.openPrice || "—"} → Now {p.currentPrice || "—"}</span>
                        <span>SL <strong className={p.stopLoss ? "text-white/85" : "text-[#ff8b96]"}>{p.stopLoss || "None"}</strong></span>
                        <span>TP {p.takeProfit || "—"}</span>
                        {p.ageMinutes != null && <span>Age {p.ageMinutes}m</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Order ticket */}
          <aside className="panel rounded-3xl p-5 lg:self-start">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold">Order ticket</h2>
              <span className="label-tech">{env ? `${env} · manual` : "Manual"}</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[#8c96a5]">Send a real test order through fxapis to verify MT5 execution and SL/TP.</p>

            <form
              onSubmit={(e) => { e.preventDefault(); if (!isDemoView) { setConfirmLiveBox(false); setModal({ kind: "order" }); } }}
              className="mt-4 space-y-3"
            >
              <div>
                <label htmlFor="order-symbol" className="label-tech mb-1.5 block">Symbol</label>
                <input id="order-symbol" list="ticket-symbols" className="input-dark font-mono-num" value={symbol} disabled={isDemoView} onChange={(e) => { setSymbol(e.target.value.toUpperCase()); setStopLoss(""); setTakeProfit(""); }} />
                <datalist id="ticket-symbols">{symbolOptions.map((s) => <option key={s} value={s} />)}</datalist>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" disabled={isDemoView} onClick={() => { setSide("buy"); setStopLoss(""); setTakeProfit(""); }} className={`min-h-11 rounded-xl border text-sm font-semibold transition-colors ${side === "buy" ? "border-[#1E7BFF] bg-[#1E7BFF] text-white" : "border-white/15 bg-black/60 text-white/70"}`}>BUY</button>
                <button type="button" disabled={isDemoView} onClick={() => { setSide("sell"); setStopLoss(""); setTakeProfit(""); }} className={`min-h-11 rounded-xl border text-sm font-semibold transition-colors ${side === "sell" ? "border-[#ff4d5e] bg-[#ff4d5e]/85 text-white" : "border-white/15 bg-black/60 text-white/70"}`}>SELL</button>
              </div>
              <div>
                <label htmlFor="order-lot" className="label-tech mb-1.5 block">Lot size (max {settings?.maxLotSize || "0.01"})</label>
                <input id="order-lot" inputMode="decimal" className="input-dark font-mono-num" value={volume} disabled={isDemoView} onChange={(e) => setVolume(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="order-sl" className="label-tech mb-1.5 block">Stop loss *</label>
                  <input id="order-sl" inputMode="decimal" placeholder="Required" className="input-dark font-mono-num px-2.5 text-sm" value={stopLoss} disabled={isDemoView} onChange={(e) => setStopLoss(e.target.value)} />
                </div>
                <div>
                  <label htmlFor="order-tp" className="label-tech mb-1.5 block">Take profit</label>
                  <input id="order-tp" inputMode="decimal" placeholder="Optional" className="input-dark font-mono-num px-2.5 text-sm" value={takeProfit} disabled={isDemoView} onChange={(e) => setTakeProfit(e.target.value)} />
                </div>
              </div>
              <button type="button" onClick={applySuggested} disabled={isDemoView} className="btn-ghost min-h-10 w-full rounded-xl text-xs">Suggest SL / TP from live ATR</button>
              <button
                type="submit"
                disabled={isDemoView || status !== "Connected" || Boolean(busy)}
                className="btn-primary flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm"
              >
                <Plus className="h-4 w-4" /> {isDemoView ? "Disabled in demo view" : status !== "Connected" ? "Connect broker first" : side === "buy" ? "Place BUY order" : "Place SELL order"}
              </button>
            </form>
          </aside>
        </div>

        {/* Results & Backtest */}
        <section className="panel mt-5 rounded-3xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
            <div className="flex gap-2">
              <button type="button" onClick={() => setLowerTab("results")} className={`min-h-11 rounded-xl px-4 text-xs font-semibold ${lowerTab === "results" ? "bg-[#1E7BFF] text-white" : "bg-white/[0.04] text-[#9aa4b2]"}`}>Closed results</button>
              <button type="button" onClick={() => setLowerTab("backtest")} className={`flex min-h-11 items-center gap-2 rounded-xl px-4 text-xs font-semibold ${lowerTab === "backtest" ? "bg-[#1E7BFF] text-white" : "bg-white/[0.04] text-[#9aa4b2]"}`}><FlaskConical className="h-3.5 w-3.5" /> Backtest</button>
            </div>
            {lowerTab === "results" && <span className="font-mono-num text-xs text-[#8c96a5]">Today net: <strong className={pnlColor(history?.todayNet)}>{fmtSigned(history?.todayNet)} {history?.currency || currency || ""}</strong></span>}
          </div>

          {lowerTab === "results" ? (
            <ResultsPanel results={history?.results || []} note={history?.note || null} currency={history?.currency || currency} isDemo={isDemoView} />
          ) : (
            <div className="mt-5">
              <form onSubmit={runBacktest} className="grid items-end gap-3 sm:grid-cols-4">
                <div>
                  <label htmlFor="bt-symbol" className="label-tech mb-1.5 block">Symbol</label>
                  <input id="bt-symbol" className="input-dark font-mono-num" value={btSymbol} onChange={(e) => setBtSymbol(e.target.value.toUpperCase())} disabled={isDemoView} />
                </div>
                <div>
                  <label htmlFor="bt-count" className="label-tech mb-1.5 block">M1 candles ({btCount})</label>
                  <input id="bt-count" type="range" min={200} max={1000} step={100} value={btCount} onChange={(e) => setBtCount(Number(e.target.value))} className="h-12 w-full accent-[#1E7BFF]" />
                </div>
                <div>
                  <label htmlFor="bt-comm" className="label-tech mb-1.5 block">Commission / lot</label>
                  <input id="bt-comm" inputMode="decimal" className="input-dark font-mono-num" value={btComm} onChange={(e) => setBtComm(e.target.value)} disabled={isDemoView} />
                </div>
                <button type="submit" disabled={btBusy || isDemoView} className="btn-primary flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-sm">
                  {btBusy ? <><span className="spinner" /> Running…</> : <><FlaskConical className="h-4 w-4" /> Run on broker data</>}
                </button>
              </form>
              {isDemoView && <p className="mt-3 text-xs text-[#8c96a5]">Connect a broker to download its real historical candles for a backtest.</p>}
              {btError && <p role="alert" className="mt-4 rounded-xl border border-[#ff4d5e]/35 bg-[#ff4d5e]/10 p-3 text-xs text-[#ffb3ba]">{btError}</p>}
              {btResult && (
                <div className="mt-5 space-y-4">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <SummaryTile label="Net points (spread + comm.)" value={fmtSigned(btResult.netPoints, 1)} valueClass={pnlColor(btResult.netPoints)} />
                    <SummaryTile label="Simulated trades" value={String(btResult.tradesCount)} />
                    <SummaryTile label="Backtest win rate (sim.)" value={btResult.winRatePct != null ? `${btResult.winRatePct}%` : "—"} />
                    <SummaryTile label="Candles / spread used" value={`${btResult.candleCount} / ${btResult.spreadPointsUsed}pt`} />
                  </div>
                  <p className="text-[11px] leading-relaxed text-[#8c96a5]">{btResult.disclaimer} Period: {new Date(btResult.from).toLocaleString()} → {new Date(btResult.to).toLocaleString()}</p>
                  {btResult.trades.length > 0 && (
                    <div className="divide-y divide-white/8 border-t border-white/10">
                      {btResult.trades.map((t, i) => (
                        <div key={i} className="flex flex-wrap items-center justify-between gap-2 py-2.5 font-mono-num text-xs">
                          <span><strong className={t.side === "buy" ? "text-[#6fb1ff]" : "text-[#ff8b96]"}>{t.side.toUpperCase()}</strong> {t.entryPrice} → {t.exitPrice}</span>
                          <span className="text-[#8c96a5]">{t.exitReason} · {new Date(t.exitTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                          <span className={pnlColor(t.netPoints)}>{fmtSigned(t.netPoints, 1)} pt</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        <footer className="mt-6 flex flex-wrap items-center justify-between gap-3 text-xs text-[#7f8a99]">
          <div className="font-mono-num">
            {live?.account ? (
              <span>
                MT5 {live.account.login} · {live.account.server} ·{" "}
                <strong className={env === "live" ? "text-[#ff8b96]" : env === "demo" ? "text-[#6fb1ff]" : "text-white"}>{env ? env.toUpperCase() : "ENV UNKNOWN"}</strong>
              </span>
            ) : <span>MT5 account not connected</span>}
          </div>
          {!isDemoView && (
            <div className="flex items-center gap-4">
              <button type="button" onClick={onBackToConnect} className="inline-flex min-h-10 items-center gap-1 text-[#6fb1ff] hover:text-white"><Plus className="h-3.5 w-3.5" /> Add another account</button>
              <span className="font-mono-num">Checked {live ? new Date(live.checkedAt).toLocaleTimeString() : "—"}</span>
            </div>
          )}
        </footer>
      </div>

      <Modal
        open={Boolean(modal)}
        busy={Boolean(busy)}
        onClose={() => { setModal(null); setConfirmLiveBox(false); }}
        title={
          modal?.kind === "closeAll" ? "Close all open positions?"
          : modal?.kind === "disconnect" ? "Disconnect broker account?"
          : modal?.kind === "closeOne" ? "Close this position?"
          : "Confirm order to MT5"
        }
      >
        {modal?.kind === "closeAll" && (
          <div className="space-y-4 text-sm text-[#b7c0cc]">
            <p>This stops the robot and sends close orders for <strong className="text-white">{positions.length}</strong> open position(s) to the broker. Stop losses remain active on positions until a close is confirmed.</p>
            <ConfirmButtons label={`Close ${positions.length} position(s)`} busy={busy === "closeAll"} danger onCancel={() => setModal(null)} onConfirm={confirmAction} />
          </div>
        )}
        {modal?.kind === "disconnect" && (
          <div className="space-y-4 text-sm text-[#b7c0cc]">
            <p>Disconnecting takes the account offline and erases its password at fxapis immediately.</p>
            {positions.length > 0 && (
              <p className="rounded-xl border border-[#ff4d5e]/35 bg-[#ff4d5e]/10 p-3 text-[#ffb3ba]">
                Warning: {positions.length} position(s) are still open. They stay open at MT5 with their SL/TP. Close them first if you do not want them running.
              </p>
            )}
            <ConfirmButtons label="Disconnect & erase password" busy={busy === "disconnect"} danger onCancel={() => setModal(null)} onConfirm={confirmAction} />
          </div>
        )}
        {modal?.kind === "closeOne" && (
          <div className="space-y-4 text-sm text-[#b7c0cc]">
            <p>Send a market close for <strong className="text-white font-mono-num">{modal.pos.symbol} {modal.pos.side.toUpperCase()} {modal.pos.volume}</strong> at the current broker price?</p>
            <ConfirmButtons label="Close position now" busy={busy === "closeOne"} danger onCancel={() => setModal(null)} onConfirm={confirmAction} />
          </div>
        )}
        {modal?.kind === "order" && (
          <div className="space-y-4 text-sm text-[#b7c0cc]">
            <div className="rounded-2xl border border-white/10 bg-black/60 p-4 font-mono-num text-xs leading-7">
              <div className="flex justify-between"><span>Symbol</span><strong className="text-white">{symbol}</strong></div>
              <div className="flex justify-between"><span>Side</span><strong className={side === "buy" ? "text-[#6fb1ff]" : "text-[#ff8b96]"}>{side.toUpperCase()}</strong></div>
              <div className="flex justify-between"><span>Lots</span><strong className="text-white">{volume}</strong></div>
              <div className="flex justify-between"><span>Stop loss</span><strong className="text-white">{stopLoss}</strong></div>
              <div className="flex justify-between"><span>Take profit</span><strong className="text-white">{takeProfit || "—"}</strong></div>
              <div className="flex justify-between"><span>Account</span><strong className="text-white">{live?.account?.login} ({env || "unknown"})</strong></div>
            </div>
            {isLiveLike && (
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#ff4d5e]/35 bg-[#ff4d5e]/10 p-3 text-xs leading-relaxed text-[#ffc2c7]">
                <input type="checkbox" checked={confirmLiveBox} onChange={(e) => setConfirmLiveBox(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#ff4d5e]" />
                <span>This is a {env === "live" ? "LIVE" : "non-demo/unverified"} account. Live trading must also be ON in Admin. I confirm this order explicitly.</span>
              </label>
            )}
            <ConfirmButtons
              label={busy === "order" ? "Sending to broker…" : "Send order to MT5"}
              busy={busy === "order"}
              disabled={!stopLoss || (isLiveLike && !confirmLiveBox)}
              onCancel={() => { setModal(null); ticketKeyRef.current = crypto.randomUUID(); }}
              onConfirm={confirmAction}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}

function SummaryTile({ label, value, valueClass = "text-white" }: { label: string; value: string; valueClass?: string }) {
  return (
    <div className="panel rounded-2xl p-4">
      <div className="label-tech text-[10px]">{label}</div>
      <div className={`font-mono-num mt-2 text-lg font-semibold tracking-tight sm:text-xl ${valueClass}`}>{value}</div>
    </div>
  );
}

function ResultsPanel({ results, note, currency, isDemo }: { results: ClosedResultDTO[]; note: string | null; currency: string | null; isDemo: boolean }) {
  return (
    <div className="mt-4">
      {results.length === 0 ? (
        <p className="rounded-xl border border-dashed border-white/10 py-8 text-center text-xs text-[#8c96a5]">
          {isDemo ? "No broker deal history in demo view." : "No closed trades reported in today's broker deal history yet."}
        </p>
      ) : (
        <div className="divide-y divide-white/8">
          {results.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
              <div>
                <span className="font-mono-num font-semibold">{r.symbol}</span>
                <span className="font-mono-num ml-2 text-[#8c96a5]">{r.volume || "—"} lots</span>
                <span className="ml-2 text-[#667080]">{new Date(r.closedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
              </div>
              <div className="font-mono-num text-right">
                <div className={`font-semibold ${pnlColor(r.net)}`}>{fmtSigned(r.net)} {currency || r.currency || ""}</div>
                <div className="text-[10px] text-[#8c96a5]">gross {r.grossProfit} · comm {r.commission} · swap {r.swap}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      {note && <p className="mt-4 text-[11px] leading-relaxed text-[#7f8a99]">{note}</p>}
    </div>
  );
}

function ConfirmButtons({ label, onCancel, onConfirm, busy, danger, disabled }: {
  label: string; onCancel: () => void; onConfirm: () => void; busy?: boolean; danger?: boolean; disabled?: boolean;
}) {
  return (
    <div className="flex gap-2 pt-2">
      <button type="button" onClick={onCancel} disabled={busy} className="btn-ghost min-h-11 flex-1 rounded-xl px-4 text-xs">Cancel</button>
      <button type="button" onClick={onConfirm} disabled={busy || disabled} className={`${danger ? "btn-danger" : "btn-primary"} min-h-11 flex-1 rounded-xl px-4 text-xs font-semibold`}>
        {label} <ArrowRight className="ml-1 inline h-3.5 w-3.5" />
      </button>
    </div>
  );
}
