import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Bot, LogOut, Play, ShieldCheck, Square } from "lucide-react";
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
interface BotState { running: boolean; symbols: string[]; useAi: boolean; startedAt: string | null; lastTickAt: string | null; status: Record<string, string>; log: { at: string; symbol?: string; text: string; kind: string }[] }

const key = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function useTickwireHealth() {
  const [h, setH] = useState<TickwireHealth | null>(null);
  const load = useCallback(() => apiFetch<TickwireHealth>("/api/tickwire/health").then(setH).catch(() => setH(null)), []);
  useEffect(() => { void load(); }, [load]);
  return { health: h, reload: load };
}

function modelName(id?: string | null) {
  if (!id) return "Not set";
  if (/grok/i.test(id)) return "Grok";
  if (/claude/i.test(id)) return "Claude";
  if (/gemini/i.test(id)) return "Gemini";
  if (/gpt|openai|chatgpt/i.test(id)) return "ChatGPT";
  return id.split("/").pop()?.replace(/:free$/, "") || "Model";
}

function mark(symbol: string) {
  const u = symbol.toUpperCase();
  if (u.includes("BTC")) return { label: "\u20bf", ring: "border-[#f7931a]/50 bg-[#f7931a]/15 text-[#ffb15a]" };
  if (u.includes("XAU") || u.includes("GOLD")) return { label: "Au", ring: "border-amber-200/40 bg-amber-300/10 text-amber-100" };
  if (u.includes("ETH")) return { label: "\u039e", ring: "border-white/15 bg-white/5 text-white" };
  return { label: u.replace(/[^A-Z]/g, "").slice(0, 3) || "FX", ring: "border-[#1E7BFF]/40 bg-[#1E7BFF]/10 text-[#8ec2ff]" };
}

export default function TickwirePanel({ health, onUseFxapis }: { health: TickwireHealth; onUseFxapis: () => void }) {
  const a = health.account;
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [code, setCode] = useState(""), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const [quotes, setQuotes] = useState<Quote[]>([]), [positions, setPositions] = useState<Position[]>([]), [fig, setFig] = useState<Figures | null>(null);
  const [botS, setBotS] = useState<BotState | null>(null), [pick, setPick] = useState<string[]>(["XAUUSD", "BTCUSD"]), [useAi, setUseAi] = useState(false), [botBusy, setBotBusy] = useState(false);

  useEffect(() => { apiFetch<{ authenticated: boolean }>("/api/admin/session").then((s) => setAdmin(s.authenticated)).catch(() => setAdmin(false)); }, []);
  const refresh = useCallback(async () => {
    try {
      const [q, p, s, b] = await Promise.all([apiFetch<{ data: Quote[] }>("/api/tickwire/market"), apiFetch<{ data: Position[] }>("/api/tickwire/positions"), apiFetch<{ figures: Figures | null }>("/api/tickwire/status"), apiFetch<BotState>("/api/tickwire/bot")]);
      setQuotes(q.data); setPositions(p.data); setFig(s.figures); setBotS((prev) => { if (!prev && b.running) { setPick(b.symbols); setUseAi(b.useAi); } return b; });
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not load desk data."); }
  }, []);
  useEffect(() => { if (!admin) return; void refresh(); const t = setInterval(() => void refresh(), 5000); return () => clearInterval(t); }, [admin, refresh]);

  async function unlock(e: React.FormEvent) { e.preventDefault(); setErr(null); setBusy(true); try { await apiFetch("/api/admin/unlock", { method: "POST", body: JSON.stringify({ code }) }); setAdmin(true); } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Sign-in failed."); } finally { setCode(""); setBusy(false); } }
  async function toggleBot() {
    setErr(null); setBotBusy(true);
    try { const r = botS?.running ? await apiFetch<BotState>("/api/tickwire/bot/stop", { method: "POST", body: "{}" }) : await apiFetch<BotState>("/api/tickwire/bot/start", { method: "POST", body: JSON.stringify({ symbols: pick, useAi }) }); setBotS(r); }
    catch (e2) { setErr(e2 instanceof Error ? e2.message : "Robot request failed."); } finally { setBotBusy(false); }
  }
  async function close(id: string) { setErr(null); try { await apiFetch("/api/tickwire/positions/close", { method: "POST", body: JSON.stringify({ positionId: id, idempotencyKey: key() }) }); void refresh(); } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Close failed."); } }
  async function disconnect() {
    if (botS?.running) { try { await apiFetch("/api/tickwire/bot/stop", { method: "POST", body: "{}" }); } catch { /* still leave the desk */ } }
    onUseFxapis();
  }

  const floating = positions.reduce((sum, p) => sum + Number(p.profit || 0), 0);
  const wins = positions.filter((p) => Number(p.profit) > 0).length;
  const winRate = positions.length ? Math.round((wins / positions.length) * 100) : null;
  const scan = useMemo(() => [...quotes].sort((x, y) => (x.base.includes("BTC") ? -1 : 1) - (y.base.includes("BTC") ? -1 : 1))[0], [quotes]);
  const models = [health.ai?.primary, health.ai?.reviewer].filter(Boolean);
  const lead = modelName(health.ai?.primary?.modelId);
  const engine = botS?.running ? "Running" : "Stopped";
  const cur = fig?.currency || "ZAR";
  const money = (n: number | null | undefined) => n == null ? "\u2014" : cur === "ZAR" ? `R${fmtNum(n)}` : `${fmtNum(n)} ${cur}`;

  if (admin === false) {
    return (
      <div className="mx-auto flex min-h-100dvh w-full max-w-[430px] flex-col bg-black px-4 py-6">
        <BrandLogo showTag />
        <form onSubmit={unlock} className="panel panel-blue mt-8 rounded-3xl p-5">
          <p className="text-[11px] uppercase tracking-[0.16em] text-[#6fb1ff]">Owner desk</p>
          <h1 className="font-display mt-1 text-2xl font-semibold">Unlock the desk</h1>
          <p className="mt-2 text-xs text-[#9aa4b2]">The demo account is already connected. Enter the owner code to open the live desk.</p>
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
        <div className="panel panel-blue rounded-2xl p-3">
          <p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">AI agents</p>
          <p className="font-display mt-2 text-sm font-semibold text-[#7eb6ff]">{models.length || 0} selected</p>
          <p className="mt-1 flex items-center gap-1 text-[10px] text-[#8c96a5]"><Bot className="h-3.5 w-3.5 text-[#1E7BFF]" /> {lead}</p>
        </div>
        <div className="panel rounded-2xl p-3">
          <p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">HF engine</p>
          <p className={`font-display mt-2 text-sm font-semibold ${botS?.running ? "text-[#4ade80]" : "text-white"}`}>{engine}</p>
          <p className="mt-1 flex items-center gap-1 text-[10px] text-[#8c96a5]"><Activity className="h-3.5 w-3.5 text-[#4ade80]" /> {a?.connected ? "Connected" : "Waiting"}</p>
        </div>
        <div className="panel rounded-2xl p-3">
          <p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Access</p>
          <p className="font-display mt-2 text-sm font-semibold text-[#7eb6ff]">{a?.verified ? "Active" : "Check"}</p>
          <p className="mt-1 flex items-center gap-1 text-[10px] text-[#8c96a5]"><ShieldCheck className="h-3.5 w-3.5 text-[#1E7BFF]" /> {a?.isDemo ? "Demo" : "MT5"}</p>
        </div>
      </section>

      <section className="mt-4">
        <p className="text-[10px] uppercase tracking-[0.16em] text-[#8c96a5]">Models</p>
        <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {(models.length ? models : [{ provider: "openrouter", modelId: "not-set", label: "No model" }]).map((m) => (
            <span key={m!.modelId} className="model-chip flex shrink-0 items-center gap-2 rounded-full border border-[#1E7BFF]/50 bg-black px-3 py-1.5 text-[11px] font-semibold">
              {modelName(m!.modelId)}
            </span>
          ))}
        </div>
        <div className="mt-2 flex gap-2">
          {["XAUUSD", "BTCUSD"].map((s) => {
            const on = pick.includes(s);
            return <button key={s} type="button" disabled={botS?.running} onClick={() => setPick(on ? pick.filter((x) => x !== s) : [...pick, s])} className={`flex-1 rounded-xl border px-2 py-2 text-xs ${on ? "border-[#1E7BFF] bg-[#1E7BFF]/15" : "border-white/10 text-[#8c96a5]"}`}>{on ? "\u2713 " : ""}{health.brokerSymbols?.[s] || s}</button>;
          })}
        </div>
        <label className="mt-2 flex items-center gap-2 text-[11px] text-[#9aa4b2]"><input type="checkbox" checked={useAi} disabled={botS?.running} onChange={(e) => setUseAi(e.target.checked)} /> Use AI as a filter. The rules still decide the setup.</label>
        <button type="button" onClick={() => void toggleBot()} disabled={botBusy || (!botS?.running && pick.length === 0)} className={`mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold ${botS?.running ? "border border-[#ff4d5e] bg-[#ff4d5e]/15 text-[#ff8b96]" : "btn-primary"}`}>{botS?.running ? <><Square className="h-4 w-4" />Stop robot</> : <><Play className="h-4 w-4" />Start robot</>}</button>
      </section>

      <section className="mt-4 grid grid-cols-3 gap-2">
        <div className="panel panel-blue rounded-2xl p-3">
          <p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Profit</p>
          <p className={`font-mono-num mt-2 text-lg font-semibold ${pnlColor(floating)}`}>{fmtSigned(floating)}</p>
          <p className="mt-1 text-[10px] text-[#8c96a5]">Open now</p>
        </div>
        <div className="panel rounded-2xl p-3">
          <p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Trades</p>
          <p className="font-mono-num mt-2 text-lg font-semibold">{positions.length}</p>
          <p className="mt-1 text-[10px] text-[#8c96a5]">Open</p>
        </div>
        <div className="panel rounded-2xl p-3">
          <p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Win rate</p>
          <p className={`font-mono-num mt-2 text-lg font-semibold ${winRate == null ? "text-white" : winRate >= 50 ? "text-[#7eb6ff]" : "text-[#ff5d6d]"}`}>{winRate == null ? "\u2014" : `${winRate}%`}</p>
          <p className="mt-1 text-[10px] text-[#8c96a5]">Open trades</p>
        </div>
      </section>

      <section className="panel panel-blue mt-4 rounded-3xl p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-semibold">Market scan</h2>
          <span className={`text-xs font-semibold ${botS?.running ? "text-[#7eb6ff]" : "text-[#8c96a5]"}`}>{botS?.running ? "Analysing\u2026" : "Stopped"}</span>
        </div>
        {scan ? (
          <div className="mt-3 flex items-center gap-3">
            <span className={`flex h-11 w-11 items-center justify-center rounded-full border text-sm font-bold ${mark(scan.symbol || scan.base).ring}`}>{mark(scan.symbol || scan.base).label}</span>
            <div className="min-w-0">
              <p className="font-display text-base font-semibold">{scan.symbol || scan.base}</p>
              <p className="font-mono-num text-[11px] text-[#8c96a5]">{scan.quote ? `${scan.quote.bid} / ${scan.quote.ask}` : scan.error || "Waiting for quote"}</p>
            </div>
          </div>
        ) : <p className="mt-3 text-xs text-[#8c96a5]">Waiting for quotes.</p>}
      </section>

      <section className="panel mt-4 rounded-3xl p-4">
        <h2 className="font-display text-base font-semibold">Live trades</h2>
        {!positions.length && <p className="mt-3 rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-[#8c96a5]">No open trades. The robot waits for a real setup.</p>}
        <div className="mt-2 space-y-2">
          {positions.map((p) => {
            const sell = p.type.endsWith("SELL");
            return (
              <div key={p.id} className="grid grid-cols-[1.2fr_.6fr_.5fr_1fr] items-center gap-2 rounded-xl border border-white/10 bg-black/50 px-3 py-2.5 text-xs">
                <strong className="font-mono-num">{p.symbol}</strong>
                <span className={`w-fit rounded-full px-2 py-0.5 text-[10px] font-bold ${sell ? "bg-[#ff4d5e]" : "bg-[#1E7BFF]"}`}>{sell ? "SELL" : "BUY"}</span>
                <span className="font-mono-num">{p.volume}</span>
                <span className="flex items-center justify-between gap-2">
                  <span className={`font-mono-num ${pnlColor(p.profit)}`}>{fmtSigned(p.profit)}</span>
                  <button type="button" onClick={() => void close(p.id)} className="text-[11px] text-red-300 underline">Close</button>
                </span>
              </div>
            );
          })}
        </div>
        {botS && botS.log.length > 0 && <ul className="mt-3 max-h-28 space-y-1 overflow-auto border-t border-white/5 pt-2 text-[11px] text-[#8c96a5]">{botS.log.slice(0, 4).map((l, i) => <li key={i}>{l.text}</li>)}</ul>}
      </section>

      {err && <p className="mt-3 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">{err}</p>}

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-black/95 px-4 py-3">
        <div className="mx-auto flex max-w-[430px] items-center justify-between gap-3">
          <div>
            <p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Account balance</p>
            <p className="font-mono-num text-sm font-semibold">{money(fig?.balance)}</p>
          </div>
          <div>
            <p className="text-[9px] uppercase tracking-[0.14em] text-[#8c96a5]">Equity</p>
            <p className="font-mono-num text-sm font-semibold text-[#7eb6ff]">{money(fig?.equity)}</p>
          </div>
          <button type="button" onClick={() => void disconnect()} className="btn-danger flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold"><LogOut className="h-3.5 w-3.5" />Disconnect</button>
        </div>
      </div>
    </div>
  );
}
