import { useCallback, useEffect, useMemo, useState } from "react";
import { LogOut, OctagonX, Play, Square } from "lucide-react";
import type { BacktestResult, HistoryDTO, LiveStateDTO, QuoteDTO } from "@contracts/bzcoyn";
import { apiFetch, fmtNum, fmtSigned, pnlColor } from "@/lib/api";
import { BrandLogo, ModelLogos, StatusBadge } from "@/components/BrandBits";

function money(v: string | number | null | undefined, currency: string) {
  const raw = fmtSigned(v);
  if (raw === "—") return "—";
  if (currency.toUpperCase() === "ZAR") {
    const sign = raw.startsWith("-") ? "-" : raw.startsWith("+") ? "+" : "";
    return `${sign}R${raw.replace(/^[+-]/, "")}`;
  }
  return currency ? `${raw} ${currency}` : raw;
}

function plainMoney(v: string | number | null | undefined, currency: string) {
  const raw = fmtNum(v);
  if (raw === "—") return "—";
  return currency.toUpperCase() === "ZAR" ? `R${raw}` : `${raw}${currency ? ` ${currency}` : ""}`;
}

function rankSymbol(symbol: string) {
  const u = symbol.toUpperCase();
  if (u.includes("BTC")) return 0;
  if (u.includes("XAU") || u.includes("GOLD")) return 1;
  if (u.includes("ETH")) return 2;
  return 3;
}

function SymbolMark({ symbol }: { symbol: string }) {
  const u = symbol.toUpperCase();
  const btc = u.includes("BTC");
  const gold = u.includes("XAU") || u.includes("GOLD");
  const label = btc ? "₿" : gold ? "Au" : u.replace(/[^A-Z]/g, "").slice(0, 3) || "FX";
  const ring = btc ? "border-[#1E7BFF]/55 bg-[#1E7BFF]/15 text-[#8ec2ff]" : gold ? "border-amber-200/40 bg-amber-300/10 text-amber-100" : "border-white/15 bg-white/5 text-white";
  return <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full border text-sm font-bold shadow-[0_8px_24px_rgba(0,0,0,.45)] ${ring}`}>{label}</span>;
}

function modelShort(id?: string | null) {
  if (!id) return "Not set";
  if (/grok/i.test(id)) return "Grok";
  if (/claude/i.test(id)) return "Claude";
  if (/gemini/i.test(id)) return "Gemini";
  if (/gpt|openai/i.test(id)) return "ChatGPT";
  return id.split("/").pop()?.replace(/:free$/, "") || "Model";
}

export default function LiveDashboard({ isDemoView, initialAccountId, initialNotice, onExitDemo, onBackToConnect }: { isDemoView: boolean; initialAccountId: string | null; initialNotice?: string; onExitDemo: () => void; onBackToConnect: () => void }) {
  const [live, setLive] = useState<LiveStateDTO | null>(null), [history, setHistory] = useState<HistoryDTO | null>(null), [accountId, setAccountId] = useState(initialAccountId);
  const [note, setNote] = useState(initialNotice || ""), [busy, setBusy] = useState(false), [ticketOpen, setTicketOpen] = useState(false), [bt, setBt] = useState<BacktestResult | null>(null);
  const [symbol, setSymbol] = useState("XAUUSD"), [side, setSide] = useState<"buy" | "sell">("buy"), [volume, setVolume] = useState("0.01"), [sl, setSl] = useState(""), [tp, setTp] = useState("");
  const load = useCallback(async () => {
    if (isDemoView) { const s = await apiFetch<LiveStateDTO>("/api/broker/session").catch(() => null); if (s) setLive({ ...s, isDemoView: true, status: "Disconnected", account: null, summary: null, positions: [], quotes: [] }); return; }
    try { const l = await apiFetch<LiveStateDTO>(`/api/broker/live${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`); setLive(l); if (l.account) { setAccountId(l.account.id); setHistory(await apiFetch<HistoryDTO>(`/api/broker/history?accountId=${encodeURIComponent(l.account.id)}`).catch(() => null)); } } catch (e) { setNote(e instanceof Error ? e.message : "Broker data unavailable"); }
  }, [accountId, isDemoView]);
  useEffect(() => { load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);
  const settings = live?.settings, cur = live?.summary?.currency || history?.currency || live?.dailyLock?.currency || "", positions = live?.positions || [];
  async function act(label: string, path: string, body: Record<string, unknown>) {
    setBusy(true); setNote("");
    try { const r = await apiFetch<{ message?: string; ok?: boolean }>(path, { method: "POST", body: JSON.stringify(body) }); setNote(r.message || `${label} sent`); await load(); return true; }
    catch (e) { setNote(e instanceof Error ? e.message : `${label} failed`); return false; }
    finally { setBusy(false); }
  }
  const closed = history?.results || [];
  const wins = closed.filter((r) => Number(r.net) > 0).length;
  const winRate = closed.length ? Math.round((wins / closed.length) * 100) : null;
  const target = Number(live?.dailyLock?.targetAmount || settings?.dailyTarget || 0), net = Number(history?.todayNet || 0), pct = target > 0 ? Math.max(0, Math.min(100, (net / target) * 100)) : 0;
  const scanQuotes = useMemo(() => [...(live?.quotes || [])].sort((a, b) => rankSymbol(a.symbol) - rankSymbol(b.symbol) || a.symbol.localeCompare(b.symbol)).slice(0, 3), [live?.quotes]);
  const marketClosed = scanQuotes.length > 0 && scanQuotes.every((q) => q.marketOpen === false);
  const scanning = Boolean(live?.engine.running) && !marketClosed && scanQuotes.some((q) => q.marketOpen !== false && !q.stale && q.status === "ok");
  const scanLabel = marketClosed ? "Market closed" : scanning ? "Analysing…" : live?.engine.pauseReason || (live?.engine.running ? "Watching" : "Engine stopped");
  const aiName = modelShort(live?.models.primary?.modelId);
  const engineLabel = live?.engine.running ? "Running" : live?.engine.pauseReason ? "Paused" : "Stopped";

  return (
    <div className="shell-grid min-h-100dvh px-4 pb-28 pt-5 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <BrandLogo showTag />
          <StatusBadge status={live?.status || "Connecting"} />
        </header>

        <section className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="panel panel-blue rounded-2xl p-4">
            <p className="label-tech text-[10px]">AI agents</p>
            <p className="font-display mt-2 text-lg font-semibold">{aiName}</p>
            <p className="mt-1 line-clamp-2 text-[11px] text-[#8c96a5]">{live?.analyst?.status || (live?.models.primary ? "Lead model ready" : "Set the lead model in Admin")}</p>
          </div>
          <div className="panel rounded-2xl p-4">
            <p className="label-tech text-[10px]">MT5 engine</p>
            <p className={`font-display mt-2 text-lg font-semibold ${live?.engine.running ? "text-[#7eb6ff]" : "text-white"}`}>{engineLabel}</p>
            <p className="mt-1 line-clamp-2 text-[11px] text-[#8c96a5]">{live?.engine.lastError || live?.engine.pauseReason || (live?.engine.running ? "Local rules on. AI only on a real setup." : "Press Start when the checks are done.")}</p>
          </div>
          <div className="panel rounded-2xl p-4">
            <p className="label-tech text-[10px]">Access</p>
            <p className="font-display mt-2 text-lg font-semibold">{live?.status || "Connecting"}</p>
            <p className="mt-1 truncate font-mono-num text-[11px] text-[#8c96a5]">{live?.account ? `${live.account.login} · ${live.account.server}` : isDemoView ? "Demo view · no orders" : "No MT5 session"}</p>
          </div>
        </section>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <ModelLogos active={Boolean(live?.engine.running)} models={live?.models || { primary: null, reviewer: null }} />
          {live?.account?.environment && <span className={`rounded-full border px-2.5 py-1 text-[10px] uppercase tracking-wider ${live.account.environment === "live" ? "border-red-400/40 text-red-200" : "border-[#1E7BFF]/40 text-[#9ec8ff]"}`}>{live.account.environment}</span>}
        </div>

        {isDemoView && <div className="panel panel-blue mt-4 rounded-2xl p-4"><p className="font-semibold text-[#7db6ff]">DEMO VIEW · NO ORDERS</p><p className="mt-1 text-xs text-[#9aa4b2]">Not connected. Figures stay blank and order controls are off.</p><div className="mt-3 flex gap-2"><button onClick={onExitDemo} className="btn-primary rounded-xl px-4 py-2 text-xs">Connect broker</button><button onClick={onBackToConnect} className="btn-ghost rounded-xl px-4 py-2 text-xs">Back</button></div></div>}
        {live?.dailyLock?.lockMessage && <div role="alert" className="mt-4 rounded-2xl border border-red-500/40 bg-red-500/10 p-4 text-xs font-bold text-red-200">{live.dailyLock.lockMessage}</div>}
        {settings?.emergencyStop && <div className="mt-3 rounded-xl bg-red-500/10 p-3 text-xs text-red-200">Emergency stop active.</div>}
        {note && <div role="status" className="mt-3 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs text-[#c7d7ea]">{note}</div>}

        <section className="mt-4 grid grid-cols-3 gap-3">
          {([
            ["Profit", history?.todayNet != null ? money(history.todayNet, cur) : "—", pnlColor(history?.todayNet), "Today, after costs"],
            ["Trades", String(closed.length), "text-white", `${positions.length} open now`],
            ["Win rate", winRate == null ? "—" : `${winRate}%`, winRate == null ? "text-white" : winRate >= 50 ? "text-[#7eb6ff]" : "text-[#ff5d6d]", "Closed today"],
          ] as const).map(([label, value, color, hint]) => (
            <div key={label} className="panel rounded-2xl p-3 sm:p-4">
              <p className="label-tech text-[10px]">{label}</p>
              <p className={`font-mono-num mt-2 text-xl font-semibold sm:text-2xl ${color}`}>{value}</p>
              <p className="mt-1 text-[10px] text-[#8c96a5]">{hint}</p>
            </div>
          ))}
        </section>

        <section className="mt-4 rounded-2xl border border-[#1E7BFF]/25 bg-[#1E7BFF]/[0.07] p-4">
          <div className="flex flex-wrap justify-between gap-2 text-xs"><strong>Daily net target · {cur || "account currency"}</strong><span className="font-mono-num">{history?.todayNet != null ? `${money(history.todayNet, cur)} / ${target || "—"}` : `— / ${target || "—"}`}</span></div>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-[#1E7BFF]" style={{ width: `${pct}%` }} /></div>
          <p className="mt-2 text-[10px] text-[#8c96a5]">Resets {live?.dailyLock?.timezone || "Africa/Johannesburg"}. Realised net only — floating profit is not cash.</p>
        </section>

        <section className="panel panel-blue mt-4 rounded-3xl p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-lg font-semibold">Market scan</h2>
            <span className={`inline-flex items-center gap-2 text-xs font-semibold ${scanning ? "text-[#7eb6ff]" : marketClosed ? "text-[#ff8b96]" : "text-[#9aa4b2]"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${scanning ? "bg-[#1E7BFF] dot-live" : marketClosed ? "bg-[#ff4d5e]" : "bg-white/40"}`} />
              {scanLabel}
            </span>
          </div>
          {!scanQuotes.length && <p className="mt-4 text-xs text-[#8c96a5]">{isDemoView ? "Connect MT5 to scan live prices." : "Waiting for broker quotes on your configured symbols."}</p>}
          <div className="mt-3 space-y-2">
            {scanQuotes.map((q) => <ScanRow key={q.symbol} quote={q} scanning={scanning} />)}
          </div>
        </section>

        <section className="mt-4 grid grid-cols-3 gap-2.5">
          <button disabled={isDemoView || busy || live?.status !== "Connected" || live.engine.running || Boolean(live?.dailyLock?.lockMessage)} onClick={() => void act("start", "/api/broker/engine", { accountId, action: "start" })} className="btn-primary flex min-h-12 items-center justify-center gap-2 rounded-xl text-sm"><Play className="h-4 w-4" />Start</button>
          <button disabled={isDemoView || busy || !live?.engine.running} onClick={() => void act("stop", "/api/broker/engine", { accountId, action: "stop" })} className="btn-ghost flex min-h-12 items-center justify-center gap-2 rounded-xl text-sm"><Square className="h-4 w-4" />Stop</button>
          <button disabled={isDemoView || busy || !positions.length} onClick={() => { if (window.confirm("Close ALL open positions on this account?")) void act("close all", "/api/broker/positions/close-all", { accountId, confirm: true }); }} className="btn-danger flex min-h-12 items-center justify-center gap-2 rounded-xl text-sm"><OctagonX className="h-4 w-4" />Close all</button>
        </section>

        <section className="panel mt-4 rounded-3xl p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-semibold">Live trades</h2>
            <button onClick={() => setTicketOpen(!ticketOpen)} disabled={isDemoView || !live?.account} className="btn-ghost rounded-lg px-3 py-2 text-xs">Manual order</button>
          </div>
          <div className="mt-3 hidden grid-cols-[1.3fr_.7fr_.6fr_1fr_.8fr_.7fr] gap-2 px-2 text-[10px] uppercase tracking-wider text-[#667080] sm:grid">
            <span>Pair</span><span>Side</span><span>Lots</span><span>Price</span><span>P/L</span><span>Status</span>
          </div>
          {!positions.length && <p className="mt-4 rounded-xl border border-dashed border-white/10 p-5 text-center text-xs text-[#8c96a5]">{isDemoView ? "No broker connected." : "No open trades. The robot waits for a real setup — it does not fire every tick."}</p>}
          <div className="mt-2 space-y-2">
            {positions.map((p) => (
              <div key={p.id} className="grid items-center gap-2 rounded-xl border border-white/10 bg-black/50 px-3 py-3 text-xs sm:grid-cols-[1.3fr_.7fr_.6fr_1fr_.8fr_.7fr]">
                <strong className="font-mono-num">{p.symbol}</strong>
                <span className={`w-fit rounded-full px-2 py-0.5 text-[10px] font-bold ${p.side === "buy" ? "bg-[#1E7BFF] text-white" : "bg-[#ff4d5e] text-white"}`}>{p.side.toUpperCase()}</span>
                <span className="font-mono-num text-[#c7d7ea]">{p.volume ?? "—"}</span>
                <span className="font-mono-num text-[#8c96a5]">{p.openPrice ?? "—"} → {p.currentPrice ?? "—"}</span>
                <span className={`font-mono-num font-semibold ${pnlColor(p.profit)}`}>{fmtSigned(p.profit)}</span>
                <span className="flex items-center justify-between gap-2">
                  <span className={p.side === "buy" ? "text-[#7eb6ff]" : "text-[#ff8b96]"}>Trading</span>
                  <button disabled={isDemoView} onClick={() => void act("close", "/api/broker/positions/close", { accountId, positionId: p.brokerPositionId })} className="text-[11px] text-red-300 underline">Close</button>
                </span>
              </div>
            ))}
          </div>
          {ticketOpen && (
            <form onSubmit={(e) => { e.preventDefault(); void act("Order", "/api/broker/orders/market", { accountId, symbol, side, volume, stopLoss: sl, takeProfit: tp, idempotencyKey: `manual-${crypto.randomUUID()}`, confirmLive: live?.account?.environment === "demo" ? undefined : true }).then((ok) => { if (ok) setTicketOpen(false); }); }} className="mt-4 space-y-2 border-t border-white/10 pt-4 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <select className="input-dark" value={symbol} onChange={(e) => setSymbol(e.target.value)}>{(settings?.symbols || ["XAUUSD", "BTCUSD"]).map((s) => <option key={s}>{s}</option>)}</select>
                <select className="input-dark" value={side} onChange={(e) => setSide(e.target.value as "buy" | "sell")}><option value="buy">BUY</option><option value="sell">SELL</option></select>
                <input className="input-dark font-mono-num" placeholder="Lot (0.01)" value={volume} onChange={(e) => setVolume(e.target.value)} />
                <input className="input-dark font-mono-num" placeholder="Stop loss (required)" required value={sl} onChange={(e) => setSl(e.target.value)} />
                <input className="input-dark font-mono-num col-span-2" placeholder="Take profit (optional)" value={tp} onChange={(e) => setTp(e.target.value)} />
              </div>
              <p className="text-[11px] text-[#8c96a5]">Sent to the broker with a stop loss. Live accounts still obey the Admin switch.</p>
              <button disabled={busy || !sl} className="btn-primary min-h-11 w-full rounded-xl font-semibold">Send {side.toUpperCase()} order</button>
            </form>
          )}
        </section>

        <section className="panel mt-4 rounded-3xl p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">Closed today</h2>
            <button disabled={isDemoView || !accountId} onClick={async () => { try { setBt(await apiFetch<BacktestResult>("/api/broker/backtest", { method: "POST", body: JSON.stringify({ accountId, symbol, count: 300, commissionPerLot: settings?.commissionPerLot || "0", lotSize: volume }) })); } catch (e) { setNote(e instanceof Error ? e.message : "Backtest failed"); } }} className="btn-ghost rounded-lg px-2 py-1 text-[10px]">Backtest</button>
          </div>
          {bt && <p className="mt-2 text-xs text-[#9ec8ff]">Simulation only · {bt.tradesCount} trades · net {bt.netPoints} pts · not live profit</p>}
          <p className="mt-1 text-xs text-[#8c96a5]">{history?.note || "After broker commission, fee and swap."}</p>
          <div className="mt-3 max-h-64 space-y-2 overflow-y-auto">
            {closed.length ? closed.map((r) => <div key={r.id} className="flex justify-between rounded-xl bg-white/[0.03] px-3 py-2.5 text-xs"><span className="font-mono-num">{r.symbol} · {r.volume ?? "—"}</span><span className={`font-mono-num font-semibold ${pnlColor(r.net)}`}>{money(r.net, r.currency || cur)}</span></div>) : <p className="text-xs text-[#8c96a5]">No closed trades reported today.</p>}
          </div>
        </section>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-black/92 px-4 py-3 backdrop-blur-md sm:px-6">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-[0.16em] text-[#8c96a5]">Account balance</p>
            <p className="font-mono-num text-sm font-semibold sm:text-base">{plainMoney(live?.summary?.balance, cur)}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-[0.16em] text-[#8c96a5]">Equity</p>
            <p className="font-mono-num text-sm font-semibold sm:text-base">{plainMoney(live?.summary?.equity, cur)}</p>
            <p className={`font-mono-num text-[10px] ${pnlColor(live?.summary?.floatingProfit)}`}>Float {fmtSigned(live?.summary?.floatingProfit)}</p>
          </div>
          <button disabled={busy} onClick={() => { if (isDemoView) { onBackToConnect(); return; } void act("disconnect", "/api/broker/disconnect", { accountId }).then((ok) => { if (ok) onBackToConnect(); }); }} className="btn-danger flex min-h-11 items-center gap-2 rounded-xl px-4 text-xs font-bold"><LogOut className="h-3.5 w-3.5" />Disconnect</button>
        </div>
      </div>
    </div>
  );
}

function ScanRow({ quote, scanning }: { quote: QuoteDTO; scanning: boolean }) {
  const closed = quote.marketOpen === false;
  const digits = quote.digits ?? 2;
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-black/55 px-3 py-3">
      <SymbolMark symbol={quote.symbol} />
      <div className="min-w-0">
        <p className="font-mono-num text-sm font-semibold">{quote.symbol}</p>
        <p className="text-[11px] text-[#8c96a5]">{closed ? "Market closed — paused" : quote.stale ? "Stale quote — no new orders" : scanning ? "Analysing structure" : "Live quote"} · spread {quote.spread ?? "—"}</p>
      </div>
      <div className="ml-auto text-right">
        <p className="font-mono-num text-sm">{fmtNum(quote.bid, digits)}</p>
        <p className="font-mono-num text-[10px] text-[#8c96a5]">ask {fmtNum(quote.ask, digits)}</p>
      </div>
    </div>
  );
}
