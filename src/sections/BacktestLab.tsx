import { useState } from "react";
import { apiFetch } from "@/lib/api";

type Year = { year: number; trades: number; net: number; equity: number };
type Row = { id: string; name: string; trades: number; winRate: number; net: number; ending: number; maxDrawdown: number; yearly: Year[]; equity: number[] };
type Result = {
  bars: number; source: string; pair: string; period: string; startEquity: number; note: string;
  best: { name: string; winRate: number; net: number; ending: number; trades: number };
  results: Row[];
};

const PERIODS = [
  { id: "7d", label: "7 days" },
  { id: "60d", label: "60 days" },
  { id: "2y", label: "2 years" },
  { id: "full", label: "2018–today" },
];

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const w = 280;
  const h = 64;
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = h - ((v - min) / span) * (h - 4) - 2;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const up = values[values.length - 1] >= values[0];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="mt-2 h-16 w-full">
      <polyline fill="none" stroke={up ? "#00F48E" : "#f87171"} strokeWidth="2" points={pts} />
    </svg>
  );
}

export default function BacktestLab() {
  const [pair, setPair] = useState("XAUUSD");
  const [period, setPeriod] = useState("60d");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const out = await apiFetch<Result>("/api/desk/backtest", { method: "POST", body: JSON.stringify({ pair, period }) });
      setResult(out);
      setOpen(out.results[0]?.id || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backtest failed");
    } finally {
      setBusy(false);
    }
  }

  const best = result?.results.find((r) => r.name === result.best.name) || result?.results[0];

  return (
    <div className="space-y-3">
      <div className="rounded-3xl border border-white/10 bg-gradient-to-b from-white/5 to-black/40 p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-white">Strategy lab</h2>
          <span className="rounded-full border border-[#00F48E]/30 px-2 py-0.5 text-[10px] font-semibold text-[#00F48E]">$100 start</span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-[#8fb3a0]">
          Real prices only. 7 days uses 1-minute bars, 60 days uses 5-minute, 2 years uses hourly, 2018–today uses daily. Daily cannot make hundreds of thousands of trades — there are only about 2,000 trading days.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setPair("XAUUSD")} className={`rounded-xl py-2 text-sm font-semibold ${pair === "XAUUSD" ? "bg-amber-300/20 text-amber-100" : "border border-white/10 text-[#8fb3a0]"}`}>Gold</button>
          <button type="button" onClick={() => setPair("BTCUSD")} className={`rounded-xl py-2 text-sm font-semibold ${pair === "BTCUSD" ? "bg-[#1E7BFF]/20 text-[#8ec2ff]" : "border border-white/10 text-[#8fb3a0]"}`}>Bitcoin</button>
        </div>
        <div className="mt-2 grid grid-cols-4 gap-1">
          {PERIODS.map((p) => (
            <button key={p.id} type="button" onClick={() => setPeriod(p.id)} className={`rounded-lg py-2 text-[11px] font-semibold ${period === p.id ? "bg-[#00F48E] text-black" : "border border-white/10 text-[#8fb3a0]"}`}>{p.label}</button>
          ))}
        </div>
        <button type="button" onClick={run} disabled={busy} className="mt-3 w-full rounded-xl bg-[#00F48E] py-3 text-sm font-bold text-black disabled:opacity-50">
          {busy ? "Running on real bars…" : "Run backtest"}
        </button>
        {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
      </div>

      {result && best && (
        <>
          <div className="rounded-3xl border border-white/10 bg-black/40 p-4">
            <p className="text-[11px] uppercase tracking-wide text-[#8fb3a0]">{result.pair} · {result.source} · {result.bars.toLocaleString()} bars</p>
            <p className="mt-2 font-display text-2xl font-semibold text-white">{best.name}</p>
            <p className={`mt-1 text-3xl font-bold ${best.net >= 0 ? "text-[#00F48E]" : "text-red-400"}`}>
              {best.net >= 0 ? "+" : ""}${best.net.toFixed(2)}
            </p>
            <p className="text-xs text-[#8fb3a0]">from ${result.startEquity} to ${best.ending.toFixed(2)}</p>
            <Spark values={best.equity} />
            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="rounded-2xl border border-white/10 p-2 text-center">
                <p className="text-[10px] text-[#8fb3a0]">Trades</p>
                <p className="font-mono-num text-sm text-white">{best.trades.toLocaleString()}</p>
              </div>
              <div className="rounded-2xl border border-white/10 p-2 text-center">
                <p className="text-[10px] text-[#8fb3a0]">Win rate</p>
                <p className="font-mono-num text-sm text-white">{(best.winRate * 100).toFixed(0)}%</p>
              </div>
              <div className="rounded-2xl border border-white/10 p-2 text-center">
                <p className="text-[10px] text-[#8fb3a0]">Max drawdown</p>
                <p className="font-mono-num text-sm text-red-300">{best.maxDrawdown}%</p>
              </div>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-[#8fb3a0]">{result.note}</p>
          </div>

          <div className="space-y-2">
            {result.results.map((r, i) => (
              <div key={r.id} className="rounded-2xl border border-white/10 bg-black/30 p-3">
                <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} className="flex w-full items-center justify-between text-left">
                  <div>
                    <p className="text-sm font-semibold text-white">{i + 1}. {r.name}</p>
                    <p className="text-[11px] text-[#8fb3a0]">{r.trades.toLocaleString()} trades · {(r.winRate * 100).toFixed(0)}% win · DD {r.maxDrawdown}%</p>
                  </div>
                  <div className="text-right">
                    <p className={`text-sm font-bold ${r.net >= 0 ? "text-[#00F48E]" : "text-red-400"}`}>{r.net >= 0 ? "+" : ""}${r.net.toFixed(2)}</p>
                    <p className="text-[11px] text-[#8fb3a0]">ends ${r.ending.toFixed(2)}</p>
                  </div>
                </button>
                {open === r.id && (
                  <div className="mt-2 space-y-1 border-t border-white/10 pt-2">
                    <Spark values={r.equity} />
                    {r.yearly.map((y) => (
                      <div key={y.year} className="flex items-center justify-between text-[11px]">
                        <span className="text-white">{y.year}</span>
                        <span className="text-[#8fb3a0]">{y.trades.toLocaleString()} trades</span>
                        <span className={y.net >= 0 ? "text-[#00F48E]" : "text-red-400"}>{y.net >= 0 ? "+" : ""}${y.net.toFixed(2)}</span>
                        <span className="text-[#8fb3a0]">${y.equity.toFixed(2)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
