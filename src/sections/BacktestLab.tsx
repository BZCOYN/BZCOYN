import { useState } from "react";
import { apiFetch } from "@/lib/api";

type Year = { year: number; trades: number; net: number; equity: number };
type Row = { id: string; name: string; trades: number; winRate: number; net: number; ending: number; yearly: Year[] };
type Result = {
  bars: number; source: string; pair: string; period: string; from: string; to: string; startEquity: number;
  best: { name: string; winRate: number; net: number; ending: number } | null;
  results: Row[];
};

const PERIODS = [
  { id: "today", label: "Today" },
  { id: "week", label: "This week" },
  { id: "month", label: "This month" },
  { id: "full", label: "2018–today" },
];

export default function BacktestLab() {
  const [pair, setPair] = useState("XAUUSD");
  const [period, setPeriod] = useState("full");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const out = await apiFetch<Result>("/api/desk/backtest", {
        method: "POST",
        body: JSON.stringify({ pair, period }),
      });
      setResult(out);
      setOpen(out.results[0]?.id || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backtest failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-white/10 bg-black/30 p-4">
        <h2 className="font-display text-lg font-semibold text-white">Backtest</h2>
        <p className="mt-1 text-xs text-[#8fb3a0]">
          Today, this week, and this month use your connected broker. 2018–today uses public daily prices because your broker does not keep that far back.
        </p>
        <div className="mt-3 grid gap-2">
          <select value={pair} onChange={(e) => setPair(e.target.value)} className="rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm text-white">
            <option value="XAUUSD">Gold (XAUUSD)</option>
            <option value="BTCUSD">Bitcoin (BTCUSD)</option>
          </select>
          <div className="grid grid-cols-4 gap-1">
            {PERIODS.map((p) => (
              <button key={p.id} type="button" onClick={() => setPeriod(p.id)}
                className={`rounded-lg py-2 text-[11px] font-semibold ${period === p.id ? "bg-[#00F48E] text-black" : "border border-white/10 text-[#8fb3a0]"}`}>
                {p.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={run} disabled={busy} className="rounded-xl bg-[#00F48E] py-2 text-sm font-semibold text-black disabled:opacity-50">
            {busy ? "Running…" : "Run backtest"}
          </button>
          {error && <p className="text-xs text-red-400">{error}</p>}
        </div>
      </div>

      {result && (
        <div className="rounded-2xl border border-white/10 bg-black/30 p-4">
          <p className="text-xs text-[#8fb3a0]">{result.pair} · {result.bars} bars · {result.source}</p>
          <p className="mt-1 text-xs text-[#8fb3a0]">{result.from} → {result.to} · start ${result.startEquity.toLocaleString()}</p>
          {result.best && (
            <p className="mt-2 text-sm text-white">
              Best: <span className="text-[#00F48E]">{result.best.name}</span> · {(result.best.winRate * 100).toFixed(0)}% win · ${result.best.net.toFixed(0)} · ends ${result.best.ending.toFixed(0)}
            </p>
          )}
          <div className="mt-3 space-y-2">
            {result.results.map((r) => (
              <div key={r.id} className="rounded-xl border border-white/10 px-3 py-2 text-xs">
                <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} className="flex w-full items-center justify-between">
                  <span className="font-semibold text-white">{r.name}</span>
                  <span className={r.net >= 0 ? "text-[#00F48E]" : "text-red-400"}>{r.net >= 0 ? "+" : ""}{r.net.toFixed(0)}</span>
                </button>
                <p className="mt-1 text-[#8fb3a0]">
                  {(r.winRate * 100).toFixed(0)}% win · {r.trades} trades · ends ${r.ending.toFixed(0)}
                </p>
                {open === r.id && r.yearly.length > 0 && (
                  <div className="mt-2 space-y-1 border-t border-white/10 pt-2">
                    {r.yearly.map((y) => (
                      <div key={y.year} className="flex justify-between text-[#8fb3a0]">
                        <span>{y.year}</span>
                        <span>{y.trades} trades</span>
                        <span className={y.net >= 0 ? "text-[#00F48E]" : "text-red-400"}>{y.net >= 0 ? "+" : ""}{y.net.toFixed(0)}</span>
                        <span>eq ${y.equity.toFixed(0)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
