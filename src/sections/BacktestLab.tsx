import { useState } from "react";
import { apiFetch } from "@/lib/api";

type Row = {
  id: string;
  name: string;
  buildNet: number;
  testNet: number;
  baselineAvg: number;
  passed: boolean;
  trades: number;
  winRate: number;
};

type Result = {
  bars: number;
  from: string;
  to: string;
  best: { name: string; winRate: number; testNet: number; passed: boolean } | null;
  results: Row[];
};

const STRATEGIES = [
  { id: "all", label: "All strategies" },
  { id: "smc", label: "SMC (bias + sweep + FVG)" },
  { id: "breakout", label: "20-bar breakout" },
  { id: "mean", label: "Mean revert" },
  { id: "ema", label: "9/21 EMA cross" },
];

export default function BacktestLab() {
  const [strategy, setStrategy] = useState("all");
  const [from, setFrom] = useState("2018-01-01");
  const [to, setTo] = useState("2026-12-31");
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  async function onFile(file: File) {
    const text = await file.text();
    setCsv(text);
    setFileName(file.name);
    setError(null);
  }

  async function run() {
    if (!csv) {
      setError("Upload a CSV first. Columns: time,open,high,low,close");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const out = await apiFetch<Result>("/api/desk/backtest", {
        method: "POST",
        body: JSON.stringify({ csv, from, to, strategy }),
      });
      setResult(out);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backtest failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-white/10 bg-black/30 p-4">
        <h2 className="font-display text-lg font-semibold text-white">Backtest Lab</h2>
        <p className="mt-1 text-xs text-[#8fb3a0]">
          Test each strategy on its own from 2018 to 2026. Upload bars, pick one or all, and see which one has the best win rate.
        </p>
        <div className="mt-3 grid gap-2">
          <label className="text-xs text-[#8fb3a0]">Strategy</label>
          <select
            value={strategy}
            onChange={(e) => setStrategy(e.target.value)}
            className="rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
          >
            {STRATEGIES.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs text-[#8fb3a0]">From</label>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm text-white" />
            </div>
            <div>
              <label className="text-xs text-[#8fb3a0]">To</label>
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm text-white" />
            </div>
          </div>
          <label className="mt-1 cursor-pointer rounded-xl border border-dashed border-white/20 px-3 py-3 text-center text-xs text-[#8fb3a0]">
            {fileName ? `Loaded ${fileName}` : "Upload CSV (time, open, high, low, close)"}
            <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
          </label>
          <button
            type="button"
            onClick={run}
            disabled={busy}
            className="rounded-xl bg-[#00F48E] py-2 text-sm font-semibold text-black disabled:opacity-50"
          >
            {busy ? "Testing…" : "Run backtest"}
          </button>
          {error && <p className="text-xs text-red-400">{error}</p>}
        </div>
      </div>

      {result && (
        <div className="rounded-2xl border border-white/10 bg-black/30 p-4">
          <p className="text-xs text-[#8fb3a0]">{result.bars} bars · {result.from} to {result.to}</p>
          {result.best && (
            <p className="mt-2 text-sm text-white">
              Best: <span className="text-[#00F48E]">{result.best.name}</span> · win rate {(result.best.winRate * 100).toFixed(0)}% · test net {result.best.testNet.toFixed(2)}
              {result.best.passed ? " · passed coin-flip" : " · did not beat coin-flip"}
            </p>
          )}
          <div className="mt-3 space-y-2">
            {result.results.map((r) => (
              <div key={r.id} className="rounded-xl border border-white/10 px-3 py-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-white">{r.name}</span>
                  <span className={r.passed ? "text-[#00F48E]" : "text-red-400"}>{r.passed ? "PASS" : "FAIL"}</span>
                </div>
                <p className="mt-1 text-[#8fb3a0]">
                  Win rate {(r.winRate * 100).toFixed(0)}% · trades {r.trades} · test net {r.testNet.toFixed(2)} · build net {r.buildNet.toFixed(2)}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
