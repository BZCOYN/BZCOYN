import { useState, useRef } from "react";
import { Upload, Copy, Play, Loader2, Radio, Zap } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface ScanResult {
  pair: string;
  action: string;
  entry: string;
  sl: string;
  tp: string;
  strategies: string;
  note: string;
  followUp?: string;
}

const HISTORY_KEY = "bzcoyn_scanner_history_v1";

function saveToHistory(result: ScanResult, mode: string, style: string) {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const entry = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      at: new Date().toISOString(),
      mode,
      style,
      ...result,
    };
    list.unshift(entry);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 100)));
  } catch { /* ignore */ }
}

function copyText(text: string) {
  navigator.clipboard.writeText(text).catch(() => undefined);
}

function canExecute(action: string) {
  const a = action.toLowerCase();
  return a.includes("buy now") || a.includes("sell now") || a.includes("buy limit") || a.includes("sell limit");
}

export default function AiChartScanner() {
  const [mode, setMode] = useState<"screenshot" | "live">("screenshot");
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [lot, setLot] = useState("0.01");
  const [orders, setOrders] = useState("1");
  const [pair, setPair] = useState("");
  const [style, setStyle] = useState<"scalping" | "day" | "swing">("scalping");
  const [scanning, setScanning] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [execMsg, setExecMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  function onFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files || []).slice(0, 10);
    setFiles(list);
    setPreviews(list.map((f) => URL.createObjectURL(f)));
    setResult(null);
    setError(null);
    setExecMsg(null);
  }

  async function scan() {
    if (mode === "screenshot" && !files.length) return;
    setScanning(true);
    setError(null);
    setResult(null);
    setExecMsg(null);
    try {
      const body: any = { lot, orders, mode, pair: pair.trim() || undefined, style };
      if (files.length) {
        const images = await Promise.all(files.map(async (f) => {
          const b64 = await new Promise<string>((res) => {
            const r = new FileReader();
            r.onload = () => res(String(r.result).split(",")[1] || "");
            r.readAsDataURL(f);
          });
          return { name: f.name, data: b64 };
        }));
        body.images = images;
      }
      const r = await apiFetch<ScanResult>("/api/desk/ai/scan", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setResult(r);
      saveToHistory(r, mode, style);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Scan failed");
    } finally {
      setScanning(false);
    }
  }

  async function execute() {
    if (!result || !canExecute(result.action)) return;
    setExecuting(true);
    setExecMsg(null);
    try {
      const r = await apiFetch<{ ok: boolean; message: string; placed?: number }>("/api/desk/ai/execute", {
        method: "POST",
        body: JSON.stringify({
          pair: result.pair,
          action: result.action,
          entry: result.entry,
          sl: result.sl,
          tp: result.tp,
          lot,
          orders,
        }),
      });
      setExecMsg(r.message || (r.ok ? "Order placed." : "Order not placed."));
    } catch (e) {
      setExecMsg(e instanceof Error ? e.message : "Execute failed");
    } finally {
      setExecuting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="panel rounded-3xl p-4">
        <h2 className="font-display text-lg font-semibold text-white">AI Chart Scanner</h2>
        <p className="mt-1 text-xs text-[#8fb3a0]">Works on any pair (forex, gold, crypto, synthetics, volatility). Upload multi-timeframe charts or use live quotes. Images stay available in both modes.</p>

        <div className="mt-3 flex rounded-xl border border-white/10 bg-black/30 p-1">
          <button type="button" onClick={() => setMode("screenshot")} className={`flex-1 rounded-lg py-1.5 text-xs font-semibold ${mode === "screenshot" ? "bg-[#00F48E] text-black" : "text-[#8fb3a0]"}`}>Screenshot</button>
          <button type="button" onClick={() => setMode("live")} className={`flex-1 rounded-lg py-1.5 text-xs font-semibold ${mode === "live" ? "bg-[#00F48E] text-black" : "text-[#8fb3a0]"}`}>
            <Radio className="mr-1 inline h-3 w-3" /> Live
          </button>
        </div>

        <div className="mt-3 flex rounded-xl border border-white/10 bg-black/30 p-1">
          <button type="button" onClick={() => setStyle("scalping")} className={`flex-1 rounded-lg py-1.5 text-xs font-semibold ${style === "scalping" ? "bg-[#00F48E] text-black" : "text-[#8fb3a0]"}`}>Scalping</button>
          <button type="button" onClick={() => setStyle("day")} className={`flex-1 rounded-lg py-1.5 text-xs font-semibold ${style === "day" ? "bg-[#00F48E] text-black" : "text-[#8fb3a0]"}`}>Day Trading</button>
          <button type="button" onClick={() => setStyle("swing")} className={`flex-1 rounded-lg py-1.5 text-xs font-semibold ${style === "swing" ? "bg-[#00F48E] text-black" : "text-[#8fb3a0]"}`}>Swing</button>
        </div>

        <div className="mt-3">
          <label className="text-[11px] text-[#8fb3a0]">Pair (optional — auto-detect if empty)</label>
          <input
            className="input-dark mt-1 min-h-11 w-full font-mono-num"
            value={pair}
            onChange={(e) => setPair(e.target.value)}
            placeholder="e.g. XAUUSD, BTCUSD, Volatility 75, EURUSD, Boom 500"
          />
        </div>

        <div className="mt-4">
          <input ref={inputRef} type="file" accept="image/*" multiple className="hidden" onChange={onFiles} />
          <button type="button" onClick={() => inputRef.current?.click()} className="btn-ghost flex min-h-11 w-full items-center justify-center gap-2 rounded-xl text-sm">
            <Upload className="h-4 w-4" /> Choose images (max 10) — Daily, H1, M15, M5, M1 etc.
          </button>
          {previews.length > 0 && (
            <div className={`relative mx-auto mt-6 flex h-64 w-64 items-center justify-center ${scanning ? "animate-spin" : ""}`} style={{ animationDuration: scanning ? "8s" : undefined }}>
              {previews.map((src, i) => {
                const angle = (i / previews.length) * 360;
                const radius = 90;
                const x = Math.cos((angle * Math.PI) / 180) * radius;
                const y = Math.sin((angle * Math.PI) / 180) * radius;
                return (
                  <img key={i} src={src} alt="" className="absolute h-20 w-20 rounded-xl object-cover border-2 border-[#00F48E]/40 shadow-lg" style={{ transform: `translate(${x}px, ${y}px)` }} />
                );
              })}
              <div className="absolute inset-0 flex items-center justify-center">
                <div className={`h-3 w-3 rounded-full ${scanning ? "bg-[#00F48E] animate-pulse" : "bg-white/20"}`} />
              </div>
            </div>
          )}
        </div>

        {mode === "live" && (
          <p className="mt-2 text-[11px] text-[#8fb3a0]">Live mode uses connected quotes when available and also any screenshots you uploaded. You can execute the signal on XAUUSD / BTCUSD.</p>
        )}

        <div className="mt-4 grid grid-cols-2 gap-2">
          <div>
            <label className="text-[11px] text-[#8fb3a0]">Lot size</label>
            <input className="input-dark mt-1 min-h-11 w-full font-mono-num" value={lot} onChange={(e) => setLot(e.target.value)} />
          </div>
          <div>
            <label className="text-[11px] text-[#8fb3a0]">Orders</label>
            <input className="input-dark mt-1 min-h-11 w-full font-mono-num" value={orders} onChange={(e) => setOrders(e.target.value)} />
          </div>
        </div>

        <button type="button" onClick={scan} disabled={scanning} className="btn-primary mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold">
          {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
          {scanning ? "Scanning…" : mode === "live" ? "Analyze Live" : "Scan charts"}
        </button>
      </div>

      {error && <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">{error}</div>}

      {result && (
        <div className="panel rounded-3xl p-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-white">{result.pair || "Detected"}</h3>
            <button type="button" onClick={() => copyText(`Pair: ${result.pair}\nAction: ${result.action}\nEntry: ${result.entry}\nSL: ${result.sl}\nTP: ${result.tp}\nStrategies: ${result.strategies}`)} className="btn-ghost flex items-center gap-1 rounded-lg px-2 py-1 text-xs"><Copy className="h-3 w-3" /> Copy all</button>
          </div>
          <p className="mt-2 text-sm font-semibold text-[#00F48E]">{result.action}</p>

          <div className="mt-3 space-y-2 text-xs text-[#c7d7ea]">
            <div className="flex items-center justify-between">
              <span>Entry: {result.entry}</span>
              <button type="button" onClick={() => copyText(result.entry)} className="btn-ghost flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"><Copy className="h-3 w-3" /> Copy</button>
            </div>
            <div className="flex items-center justify-between">
              <span>SL: {result.sl}</span>
              <button type="button" onClick={() => copyText(result.sl)} className="btn-ghost flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"><Copy className="h-3 w-3" /> Copy</button>
            </div>
            <div className="flex items-center justify-between">
              <span>TP: {result.tp}</span>
              <button type="button" onClick={() => copyText(result.tp)} className="btn-ghost flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"><Copy className="h-3 w-3" /> Copy</button>
            </div>
          </div>

          <p className="mt-3 text-[11px] leading-relaxed text-[#8fb3a0]">{result.strategies}</p>
          {result.note && <p className="mt-1 text-[11px] text-[#8fb3a0]">{result.note}</p>}
          {result.followUp && <p className="mt-2 text-[11px] font-medium text-[#7dffc2]">{result.followUp}</p>}

          {canExecute(result.action) && (
            <button
              type="button"
              onClick={execute}
              disabled={executing}
              className="btn-primary mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold"
            >
              {executing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
              {executing ? "Placing…" : result.action}
            </button>
          )}
          {execMsg && <p className="mt-2 text-[11px] text-[#8fb3a0]">{execMsg}</p>}
        </div>
      )}
    </div>
  );
}
