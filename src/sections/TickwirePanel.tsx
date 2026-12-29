import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Bot, LogOut, Play, ShieldCheck, Square, Target } from "lucide-react";
import { apiFetch, fmtNum, fmtSigned, pnlColor } from "@/lib/api";
import { BrandLogo } from "@/components/BrandBits";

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
interface BotState { running: boolean; symbols: string[]; useAi: boolean; startedAt: string | null; lastTickAt: string | null; status: Record<string, string>; log: { at: string; symbol?: string; text: string; kind: string }[]; target?: number; targetHit?: boolean }

const key = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function useTickwireHealth() {
  const [h, setH] = useState<TickwireHealth | null>(null);
  const load = useCallback(() => apiFetch<TickwireHealth>("/api/tickwire/health").then(setH).catch(() => setH(null)), []);
  useEffect(() => { void load(); }, [load]);
  return { health: h, reload: load };
}

function modelChip(id?: string | null) {
  const raw = id || "";
  if (/grok/i.test(raw)) return { name: "Grok", mark: "X", ring: "border-white/40 text-white" };
  if (/claude/i.test(raw)) return { name: "Claude", mark: "*", ring: "border-orange-300/50 text-orange-200" };
  if (/gemini/i.test(raw)) return { name: "Gemini", mark: "\u2726", ring: "border-sky-300/50 text-sky-200" };
  if (/gpt|openai|chatgpt/i.test(raw)) return { name: "ChatGPT", mark: "\u25c9", ring: "border-emerald-300/50 text-emerald-200" };
  if (/glm/i.test(raw)) return { name: "GLM", mark: "G", ring: "border-[#1E7BFF]/50 text-[#8ec2ff]" };
  if (/nemotron/i.test(raw)) return { name: "Nemotron", mark: "N", ring: "border-violet-300/50 text-violet-200" };
  return { name: "Model", mark: "AI", ring: "border-white/20 text-white" };
}

function symbolMark(symbol: string) {
  const u = symbol.toUpperCase();
  if (u.includes("BTC")) return { label: "\u20bf", ring: "bg-[#f7931a] text-white" };
  if (u.includes("XAU") || u.includes("GOLD")) return { label: "Au", ring: "bg-[#d4a017] text-black" };
  if (u.includes("ETH")) return { label: "\u039e", ring: "bg-[#627eea] text-white" };
  return { label: u.replace(/[^A-Z]/g, "").slice(0, 3) || "FX", ring: "bg-[#1E7BFF] text-white" };
}

export default function TickwirePanel({ health, onUseFxapis }: { health: TickwireHealth; onUseFxapis: () => void }) {
  const a = health.account;
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [code, setCode] = useState(""), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const [quotes, setQuotes] = useState<Quote[]>([]), [positions, setPositions] = useState<Position[]>([]), [fig, setFig] = useState<Figures | null>(null);
  const [botS, setBotS] = useState<BotState | null>(null), [pick, setPick] = useState<string[]>(["XAUUSD", "BTCUSD"]), [useAi, setUseAi] = useState(false), [botBusy, setBotBusy] = useState(false);
  const [target, setTarget] = useState(() => { try { return localStorage.getItem("bzcoyn_target") || "100"; } catch { return "100"; } });

  useEffect(() => { apiFetch<{ authenticated: boolean }>("/api/admin/session").then((s) => setAdmin(s.authenticated)).catch(() => setAdmin(false)); }, []);
  const refresh = useCallback(async () => {
    try {
      const [q, p, s, b] = await Promise.all([apiFetch<{ data: Quote[] }>("/api/tickwire/market"), apiFetch<{ data: Position[] }>("/api/tickwire/positions"), apiFetch<{ figures: Figures | null }>("/api/tickwire/status"), apiFetch<BotState>("/api/tickwire/bot")]);
      setQuotes(q.data); setPositions(p.data); setFig(s.figures); setBotS((prev) => { if (!prev && b.running) { setPick(b.symbols); setUseAi(b.useAi); } return b; }); setErr(null);
    } catch (e) { setErr(e instanceof Error ? e.message : "Desk data was slow. Retrying."); }
  }, []);
  useEffect(() => { if (!admin) return; void refresh(); const t = setInterval(() => void refresh(), 5000); return () => clearInterval(t); }, [admin, refresh]);

  async function unlock(e: React.FormEvent) { e.preventDefault(); setErr(null); setBusy(true); try { await apiFetch("/api/admin/unlock", { method: "POST", body: JSON.stringify({ code }) }); setAdmin(true); } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Sign-in failed."); } finally { setCode(""); setBusy(false); } }
  async function toggleBot() {
    setErr(null); setBotBusy(true);
    try {
      const body = botS?.running ? {} : { symbols: pick, useAi, target: Number(target) || 0 };
      const r = await apiFetch<BotState>(botS?.running ? "/api/tickwire/bot/stop" : "/api/tickwire/bot/start", { method: "POST", body: JSON.stringify(body) });
      setBotS(r);
      try { localStorage.setItem("bzcoyn_target", target); } catch { /* ignore */ }
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Start was slow. The desk will retry."); }
    finally { setBotBusy(false); }
  }
  async function close(id: string) { setErr(null); try { await apiFetch("/api/tickwire/positions/close", { method: "POST", body: JSON.stringify({ positionId: id, idempotencyKey: key() }) }); void refresh(); } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Close failed."); } }
  async function disconnect() {
    if (botS?.running) { try { await apiFetch("/api/tickwire/bot/stop", { method: "POST", body: "{}" }); } catch { /* leave the desk */ } }
    onUseFxapis();
  }

  const floating = positions.reduce((sum, p) => sum + Number(p.profit || 0), 0);
  const wins = positions.filter((p) => Number(p.profit) > 0).length;
  const winRate = positions.length ? Math.round((wins / positions.length) * 100) : null;
  const scan = useMemo(() => [...quotes].sort((x, y) => (x.base.includes("BTC") ? -1 : 1) - (y.base.includes("BTC") ? -1 : 1)), [quotes]);
  const models = [health.ai?.primary, health.ai?.reviewer].filter(Boolean);
  const lead = modelChip(health.ai?.primary?.modelId).name;
  const cur = fig?.currency || "ZAR";
  const money = (n: number | null | undefined) => n == null ? "\u2014" : cur === "ZAR" ? `R${fmtNum(n)}` : `${fmtNum(n)} ${cur}`;
  const targetNum = Number(target) || 0;
  const pct = targetNum > 0 ? Math.max(0, Math.min(100, (floating / targetNum) * 100)) : 0;

  if (admin === false) {
    return (
      <div className="mx-auto flex min-h-100dvh w-full max-w-[430px] flex-col bg-black px-4 py-6">
        <BrandLogo showTag />
        <form onSubmit={unlock} className="panel panel-blue mt-8 rounded-3xl p-5">
          <p className="text-[11px] uppercase tracking-[0.16em] text-[#6fb1ff]">Owner desk</p>
          <h1 className="font-display mt-1 text-2xl font-semibold">Unlock the desk</h1>
          <input type="password" className="input-dark mt-4" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Owner access code" />
          <button disabled={busy || !code} className="btn-primary mt-3 min-h-12 w-full rounded-2xl text-sm">Unlock</button>
          {err && <p className="mt-3 text-xs text-red-200">{err}</p>}
        </form>
      </div>
    );
  }

  return (
    <div className="mx-auto min-h-100dvh w-full max-w-[430px] bg-black px-4 pb-28 pt-5">
      <header className="flex items-center justify-between">
        <BrandLogo showTag />
        <span className="rounded-full border border-[#1E7BFF]/40 px-2.5 py-1 text-[10px] uppercase tracking-wider text-[#9ec8ff]">{a?.isDemo ? "Demo" : "MT5"}</span>
      </header>

      <section className="mt-4 grid grid-cols-3 gap-2">
        <div className="panel panel-blue rounded-2xl p-3"><p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">AI agents</p><p className="font-display mt-2 text-sm font-semibold text-[#7eb6ff]">{models.length} selected</p><p className="mt-1 flex items-center gap-1 text-[10px] text-[#8c96a5]"><Bot className="h-3.5 w-3.5 text-[#1E7BFF]" /> {lead}</p></div>
        <div className="panel rounded-2xl p-3"><p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">HF engine</p><p className={`font-display mt-2 text-sm font-semibold ${botS?.running ? "text-[#4ade80]" : "text-white"}`}>{botS?.running ? "Running" : "Stopped"}</p><p className="mt-1 flex items-center gap-1 text-[10px] text-[#8c96a5]"><Activity className="h-3.5 w-3.5 text-[#4ade80]" /> {a?.connected ? "Connected" : "Waiting"}</p></div>
        <div className="panel rounded-2xl p-3"><p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Access</p><p className="font-display mt-2 text-sm font-semibold text-[#7eb6ff]">{a?.verified ? "Active" : "Check"}</p><p className="mt-1 flex items-center gap-1 text-[10px] text-[#8c96a5]"><ShieldCheck className="h-3.5 w-3.5 text-[#1E7BFF]" /> {a?.isDemo ? "Demo" : "MT5"}</p></div>
      </section>

      <section className="mt-4">
        <p className="text-[10px] uppercase tracking-[0.16em] text-[#8c96a5]">Models</p>
        <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {(models.length ? models : [{ modelId: "none" }]).map((m) => {
            const chip = modelChip(m!.modelId);
            return <span key={m!.modelId} className={`model-chip flex shrink-0 items-center gap-2 rounded-full border bg-black px-2.5 py-1.5 text-[11px] font-semibold ${chip.ring}`}><span className="flex h-5 w-5 items-center justify-center rounded-full border border-current text-[10px]">{chip.mark}</span>{chip.name}</span>;
          })}
        </div>
      </section>

      <section className="panel mt-4 rounded-3xl p-4">
        <div className="flex items-center justify-between"><h2 className="font-display flex items-center gap-2 text-base font-semibold"><Target className="h-4 w-4 text-[#1E7BFF]" /> Daily target</h2><span className="font-mono-num text-xs text-[#8c96a5]">{fmtSigned(floating)} / {targetNum || "\u2014"}</span></div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-[#1E7BFF]" style={{ width: `${pct}%` }} /></div>
        <input className="input-dark mt-3 font-mono-num" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="Target, e.g. 100" disabled={botS?.running} />
        <p className="mt-2 text-[11px] text-[#8c96a5]">{botS?.targetHit ? "Target hit. Set a new target and start again." : "When floating profit hits this, the robot stops. Set a new target to start again."}</p>
      </section>

      <section className="mt-4">
        <div className="flex gap-2">
          {["XAUUSD", "BTCUSD"].map((s) => {
            const on = pick.includes(s), mark = symbolMark(s);
            return <button key={s} type="button" disabled={botS?.running} onClick={() => setPick(on ? pick.filter((x) => x !== s) : [...pick, s])} className={`flex flex-1 items-center justify-center gap-2 rounded-xl border px-2 py-2 text-xs ${on ? "border-[#1E7BFF] bg-[#1E7BFF]/15" : "border-white/10 text-[#8c96a5]"}`}><span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ${mark.ring}`}>{mark.label}</span>{health.brokerSymbols?.[s] || s}</button>;
          })}
        </div>
        <label className="mt-2 flex items-center gap-2 text-[11px] text-[#9aa4b2]"><input type="checkbox" checked={useAi} disabled={botS?.running} onChange={(e) => setUseAi(e.target.checked)} /> Use AI as a filter. A slow AI call will not block a trade.</label>
        <button type="button" onClick={() => void toggleBot()} disabled={botBusy || (!botS?.running && pick.length === 0)} className={`mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold ${botS?.running ? "border border-[#ff4d5e] bg-[#ff4d5e]/15 text-[#ff8b96]" : "btn-primary"}`}>{botS?.running ? <><Square className="h-4 w-4" />Stop robot</> : <><Play className="h-4 w-4" />Start robot</>}</button>
      </section>

      <section className="mt-4 grid grid-cols-3 gap-2">
        <div className="panel panel-blue rounded-2xl p-3"><p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Profit</p><p className={`font-mono-num mt-2 text-lg font-semibold ${pnlColor(floating)}`}>{fmtSigned(floating)}</p></div>
        <div className="panel rounded-2xl p-3"><p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Trades</p><p className="font-mono-num mt-2 text-lg font-semibold">{positions.length}</p></div>
        <div className="panel rounded-2xl p-3"><p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Win rate</p><p className={`font-mono-num mt-2 text-lg font-semibold ${winRate == null ? "text-white" : winRate >= 50 ? "text-[#7eb6ff]" : "text-[#ff5d6d]"}`}>{winRate == null ? "\u2014" : `${winRate}%`}</p></div>
      </section>

      <section className="panel panel-blue mt-4 rounded-3xl p-4">
        <div className="flex items-center justify-between"><h2 className="font-display text-base font-semibold">Market scan</h2><span className={`text-xs font-semibold ${botS?.running ? "text-[#7eb6ff]" : "text-[#8c96a5]"}`}>{botS?.running ? "Analysing\u2026" : "Stopped"}</span></div>
        <div className="mt-3 space-y-2">
          {(scan.length ? scan : [{ base: "BTCUSD", symbol: "BTCUSD", quote: null }]).map((q) => {
            const mark = symbolMark(q.symbol || q.base);
            return <div key={q.base} className="flex items-center gap-3"><span className={`flex h-11 w-11 items-center justify-center rounded-full text-sm font-bold ${mark.ring}`}>{mark.label}</span><div><p className="font-display text-base font-semibold">{q.symbol || q.base}</p><p className="font-mono-num text-[11px] text-[#8c96a5]">{q.quote ? `${q.quote.bid} / ${q.quote.ask}` : "Waiting for quote"}</p></div></div>;
          })}
        </div>
      </section>

      <section className="panel mt-4 rounded-3xl p-4">
        <h2 className="font-display text-base font-semibold">Live trades</h2>
        {!positions.length && <p className="mt-3 rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-[#8c96a5]">No open trades. The robot takes the next closed 1-minute candle.</p>}
        <div className="mt-2 space-y-2">
          {positions.map((p) => {
            const sell = p.type.endsWith("SELL"), mark = symbolMark(p.symbol);
            return <div key={p.id} className="grid grid-cols-[auto_1fr_.6fr_auto] items-center gap-2 rounded-xl border border-white/10 bg-black/50 px-3 py-2.5 text-xs"><span className={`flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-bold ${mark.ring}`}>{mark.label}</span><strong className="font-mono-num">{p.symbol}</strong><span className={`w-fit rounded-full px-2 py-0.5 text-[10px] font-bold ${sell ? "bg-[#ff4d5e]" : "bg-[#1E7BFF]"}`}>{sell ? "SELL" : "BUY"}</span><span className="flex items-center gap-2"><span className={`font-mono-num ${pnlColor(p.profit)}`}>{fmtSigned(p.profit)}</span><button type="button" onClick={() => void close(p.id)} className="text-[11px] text-red-300 underline">Close</button></span></div>;
          })}
        </div>
      </section>

      {err && <p className="mt-3 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">{err}</p>}

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-black/95 px-4 py-3">
        <div className="mx-auto flex max-w-[430px] items-center justify-between gap-3">
          <div><p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Account balance</p><p className="font-mono-num text-sm font-semibold">{money(fig?.balance)}</p></div>
          <div><p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Equity</p><p className="font-mono-num text-sm font-semibold text-[#7eb6ff]">{money(fig?.equity)}</p></div>
          <button type="button" onClick={() => void disconnect()} className="btn-danger flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold"><LogOut className="h-3.5 w-3.5" />Disconnect</button>
        </div>
      </div>
    </div>
  );
}
