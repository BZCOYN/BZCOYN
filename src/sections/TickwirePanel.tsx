import { useCallback, useEffect, useState } from "react";
import { KeyRound, Play, RefreshCw, ShieldCheck, Square, X } from "lucide-react";
import { apiFetch, fmtNum, fmtSigned, pnlColor } from "@/lib/api";

/** Public, secret-free health returned by GET /api/tickwire/health. */
export interface TickwireHealth {
  api: { ok: boolean; error?: string };
  account?: { state: string | null; connectionStatus: string | null; health: string | null; connected: boolean | null; isDemo: boolean | null; loginMatches: boolean | null; serverMatches: boolean | null; tradeAllowed: boolean | null; verified: boolean; problems: string[] };
  brokerSymbols?: Record<string, string | null>;
  symbolsAllowed: string[];
  ai?: { primary: { provider: string; modelId: string; label: string } | null; reviewer: { provider: string; modelId: string; label: string } | null; source: string; openRouterKeySet: boolean } | null;
}
interface Quote { base: string; symbol: string | null; quote: { bid: string; ask: string; spread: number | null; digits: number | null; stale: boolean } | null; error?: string }
interface Position { id: string; type: string; symbol: string; openPrice: number; currentPrice?: number | null; volume: number; profit: number; stopLoss?: number | null; takeProfit?: number | null }
interface Figures { currency: string; balance: number; equity: number; freeMargin: number; leverage: number }
interface BotState { running: boolean; symbols: string[]; useAi: boolean; startedAt: string | null; lastTickAt: string | null; status: Record<string, string>; log: { at: string; symbol?: string; text: string; kind: string }[] }

const key = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function useTickwireHealth() {
  const [h, setH] = useState<TickwireHealth | null>(null);
  const load = useCallback(() => apiFetch<TickwireHealth>("/api/tickwire/health").then(setH).catch(() => setH(null)), []);
  useEffect(() => { void load(); }, [load]);
  return { health: h, reload: load };
}

function Row({ k, v, ok }: { k: string; v: string; ok?: boolean | null }) {
  return <div className="flex items-center justify-between py-1.5 text-xs"><span className="text-[#9aa4b2]">{k}</span><span className={`font-mono-num ${ok === false ? "text-[#ff8b96]" : ok ? "text-[#6fb1ff]" : "text-white"}`}>{v}</span></div>;
}

export default function TickwirePanel({ health, onUseFxapis }: { health: TickwireHealth; onUseFxapis: () => void }) {
  const a = health.account;
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [code, setCode] = useState(""), [err, setErr] = useState<string | null>(null), [msg, setMsg] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const [quotes, setQuotes] = useState<Quote[]>([]), [positions, setPositions] = useState<Position[]>([]), [fig, setFig] = useState<Figures | null>(null);
  const [botS, setBotS] = useState<BotState | null>(null), [pick, setPick] = useState<string[]>(["XAUUSD", "BTCUSD"]), [useAi, setUseAi] = useState(false), [botBusy, setBotBusy] = useState(false), [botErr, setBotErr] = useState<string | null>(null);

  useEffect(() => { apiFetch<{ authenticated: boolean }>("/api/admin/session").then((s) => setAdmin(s.authenticated)).catch(() => setAdmin(false)); }, []);
  const refresh = useCallback(async () => {
    try {
      const [q, p, s, b] = await Promise.all([apiFetch<{ data: Quote[] }>("/api/tickwire/market"), apiFetch<{ data: Position[] }>("/api/tickwire/positions"), apiFetch<{ figures: Figures | null }>("/api/tickwire/status"), apiFetch<BotState>("/api/tickwire/bot")]);
      setQuotes(q.data); setPositions(p.data); setFig(s.figures); setBotS((prev) => { if (!prev && b.running) { setPick(b.symbols); setUseAi(b.useAi); } return b; });
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not load Tickwire data."); }
  }, []);
  useEffect(() => { if (!admin) return; void refresh(); const t = setInterval(() => void refresh(), 5000); return () => clearInterval(t); }, [admin, refresh]);

  async function unlock(e: React.FormEvent) { e.preventDefault(); setErr(null); setBusy(true); try { await apiFetch("/api/admin/unlock", { method: "POST", body: JSON.stringify({ code }) }); setAdmin(true); } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Sign-in failed."); } finally { setCode(""); setBusy(false); } }
  async function toggleBot() {
    setBotErr(null); setBotBusy(true);
    try { const r = botS?.running ? await apiFetch<BotState>("/api/tickwire/bot/stop", { method: "POST", body: "{}" }) : await apiFetch<BotState>("/api/tickwire/bot/start", { method: "POST", body: JSON.stringify({ symbols: pick, useAi }) }); setBotS(r); }
    catch (e2) { setBotErr(e2 instanceof Error ? e2.message : "Robot request failed."); } finally { setBotBusy(false); }
  }
  async function close(id: string) { setErr(null); try { await apiFetch("/api/tickwire/positions/close", { method: "POST", body: JSON.stringify({ positionId: id, idempotencyKey: key() }) }); setMsg("Position closed."); void refresh(); } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Close failed."); } }

  return <div className="space-y-4">
    <div className="rounded-2xl border border-[#1E7BFF]/40 bg-[#1E7BFF]/10 p-3">
      <div className="mb-1 flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="h-4 w-4 text-[#6fb1ff]" />{a?.verified ? "Demo account connected via Tickwire" : "Tickwire account needs attention"}</div>
      <Row k="Terminal" v={`${a?.connectionStatus || "—"} · ${a?.health || "—"}`} ok={a?.connected} />
      <Row k="Account type" v={a?.isDemo ? "Demo (no real money)" : a?.isDemo === false ? "Not demo — blocked" : "—"} ok={a?.isDemo} />
      <Row k="Login & server match" v={a?.loginMatches && a?.serverMatches ? "Yes" : "No"} ok={Boolean(a?.loginMatches && a?.serverMatches)} />
      <Row k="Symbols" v={Object.values(health.brokerSymbols || {}).filter(Boolean).join(" · ") || "—"} />
      {a && a.problems.length > 0 && <ul className="mt-2 list-disc pl-4 text-xs text-[#ff8b96]">{a.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
    </div>

    {admin === false && <form onSubmit={unlock} className="space-y-2"><label htmlFor="tw-code" className="label-tech block">Owner access code (to trade and see balance)</label><div className="relative"><KeyRound className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" /><input id="tw-code" type="password" autoComplete="off" className="input-dark pl-11" value={code} onChange={(e) => setCode(e.target.value)} placeholder="ADMIN_ACCESS_CODE" /></div><button type="submit" disabled={busy || !code} className="btn-primary min-h-12 w-full rounded-2xl text-sm">{busy ? "Checking…" : "Unlock owner controls"}</button></form>}

    {admin && <>
      {fig && <div className="grid grid-cols-3 gap-2 text-center">{[["Balance", fig.balance], ["Equity", fig.equity], ["Free margin", fig.freeMargin]].map(([k, v]) => <div key={k as string} className="rounded-xl border border-white/10 p-2"><div className="text-[10px] text-[#9aa4b2]">{k} ({fig.currency})</div><div className="font-mono-num text-sm">{fmtNum(v as number)}</div></div>)}</div>}
      <div className="rounded-2xl border border-[#1E7BFF]/40 p-3">
        <div className="mb-2 flex items-center justify-between"><span className="label-tech">Automatic robot (demo)</span><span className={`text-[11px] font-semibold ${botS?.running ? "text-[#4ade80]" : "text-[#8c96a5]"}`}>{botS?.running ? "● RUNNING" : "○ STOPPED"}</span></div>
        <div className="mb-2 flex gap-2">{["XAUUSD", "BTCUSD"].map((s) => { const on = pick.includes(s); return <button key={s} type="button" disabled={botS?.running} onClick={() => setPick(on ? pick.filter((x) => x !== s) : [...pick, s])} className={`flex-1 rounded-xl border px-2 py-2 text-xs ${on ? "border-[#1E7BFF] bg-[#1E7BFF]/15" : "border-white/10 text-[#8c96a5]"} disabled:opacity-70`}>{on ? "✓ " : ""}{health.brokerSymbols?.[s] || s}</button>; })}</div>
        <label className="mb-2 flex items-center gap-2 text-xs text-[#9aa4b2]"><input type="checkbox" checked={useAi} disabled={botS?.running} onChange={(e) => setUseAi(e.target.checked)} />Optional: use AI to filter trades (only if an AI key is set — the robot works without it)</label>
        <button type="button" onClick={() => void toggleBot()} disabled={botBusy || (!botS?.running && pick.length === 0)} className={`flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl text-sm font-semibold ${botS?.running ? "border border-[#ff4d5e] bg-[#ff4d5e]/15 text-[#ff8b96]" : "btn-primary"}`}>{botS?.running ? <><Square className="h-4 w-4" />Stop robot</> : <><Play className="h-4 w-4" />Start robot</>}</button>
        <p className="mt-2 text-[11px] text-[#8c96a5]">Lot size, stop loss and take profit are set automatically from your risk limits. Fully automatic scalping on 1-minute candles, checked every 15 seconds. It can open several trades on the same pair and adds a stop loss to any trade missing one. Demo account only.</p>
        {quotes.length > 0 && <div className="mt-2 font-mono-num text-[11px] text-[#9aa4b2]">{quotes.map((x) => <div key={x.base}>{x.symbol || x.base}: {x.quote ? `${x.quote.bid} / ${x.quote.ask}` : x.error || "—"}</div>)}</div>}
        {botErr && <p className="mt-2 text-xs text-[#ff8b96]">{botErr}</p>}
        {botS && Object.keys(botS.status).length > 0 && <div className="mt-2 space-y-0.5 text-xs">{Object.entries(botS.status).map(([k, v]) => <div key={k}><span className="text-[#9aa4b2]">{health.brokerSymbols?.[k] || k}:</span> {v}</div>)}</div>}
        {botS && botS.log.length > 0 && <ul className="mt-2 max-h-40 space-y-1 overflow-auto border-t border-white/5 pt-2 text-[11px]">{botS.log.map((l, i) => <li key={i} className={l.kind === "trade" ? "text-[#6fb1ff]" : l.kind === "error" ? "text-[#ff8b96]" : "text-[#9aa4b2]"}><span className="text-[#667080]">{new Date(l.at).toLocaleTimeString()}</span> {l.text}</li>)}</ul>}
      </div>
      <div className="rounded-2xl border border-white/10 p-3">
        <div className="mb-2 flex items-center justify-between"><span className="label-tech">Open positions</span><button type="button" aria-label="Refresh" onClick={() => void refresh()} className="btn-ghost rounded-lg p-1.5"><RefreshCw className="h-3.5 w-3.5" /></button></div>
        {positions.length === 0 ? <p className="text-xs text-[#8c96a5]">No open XAUUSD/BTCUSD positions.</p> : <div className="max-h-72 overflow-y-auto pr-1">{positions.map((p) => <div key={p.id} className="flex items-center justify-between gap-2 border-t border-white/5 py-2 text-xs"><div><div className="font-mono-num">{p.type.endsWith("SELL") ? "SELL" : "BUY"} {p.volume} {p.symbol} @ {p.openPrice}</div><div className="text-[#8c96a5]">SL {p.stopLoss ?? "—"} · TP {p.takeProfit ?? "—"}</div></div><span className={`font-mono-num ${pnlColor(p.profit)}`}>{fmtSigned(p.profit)}</span><button type="button" aria-label="Close position" onClick={() => void close(p.id)} className="btn-ghost rounded-lg p-1.5"><X className="h-3.5 w-3.5" /></button></div>)}</div>}
      </div>
    </>}
    {msg && <div className="rounded-xl border border-[#1E7BFF]/40 bg-[#1E7BFF]/10 p-3 text-sm">{msg}</div>}
    {err && <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{err}</div>}
    <button type="button" onClick={onUseFxapis} className="w-full text-center text-[11px] text-[#8c96a5] underline">Use the old fxapis login form instead</button>
  </div>;
}
