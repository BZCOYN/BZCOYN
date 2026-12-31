import { useState, useRef } from "react";
import { Upload, Copy, Play, Loader2 } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface ScanResult {
  pair: string;
  action: string;
  entry: string;
  sl: string;
  tp: string;
  strategies: string;
  note: string;
}

export default function AiChartScanner() {
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [lot, setLot] = useState("0.01");
  const [orders, setOrders] = useState("1");
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  function onFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files || []).slice(0, 10);
    setFiles(list);
    setPreviews(list.map((f) => URL.createObjectURL(f)));
    setResult(null);
    setError(null);
  }

  async function scan() {
    if (!files.length) return;
    setScanning(true);
    setError(null);
    setResult(null);
    try {
      const images = await Promise.all(files.map(async (f) => {
        const b64 = await new Promise<string>((res) => {
          const r = new FileReader();
          r.onload = () => res(String(r.result).split(",")[1] || "");
          r.readAsDataURL(f);
        });
        return { name: f.name, data: b64 };
      }));
      const r = await apiFetch<ScanResult>("/api/desk/ai/scan", {
        method: "POST",
        body: JSON.stringify({ images, lot, orders }),
      });
      setResult(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Scan failed");
    } finally {
      setScanning(false);
    }
  }

  function copyLevels() {
    if (!result) return;
    const text = `Pair: ${result.pair}\nAction: ${result.action}\nEntry: ${result.entry}\nSL: ${result.sl}\nTP: ${result.tp}\nStrategies: ${result.strategies}`;
    navigator.clipboard.writeText(text);
  }

  return (
    <div className="space-y-4">
      <div className="panel rounded-3xl p-4">
        <h2 className="font-display text-lg font-semibold text-white">AI Chart Scanner</h2>
        <p className="mt-1 text-xs text-[#8fb3a0]">Upload up to 10 chart screenshots. Uses all strategy PDFs in one combined read.</p>

        <div className="mt-4">
          <input ref={inputRef} type="file" accept="image/*" multiple className="hidden" onChange={onFiles} />
          <button type="button" onClick={() => inputRef.current?.click()} className="btn-ghost flex min-h-11 w-full items-center justify-center gap-2 rounded-xl text-sm">
            <Upload className="h-4 w-4" /> Choose images (max 10)
          </button>
          {previews.length > 0 && (
            <div className="mt-3 grid grid-cols-5 gap-2">
              {previews.map((src, i) => (
                <img key={i} src={src} alt="" className="h-16 w-full rounded-lg object-cover border border-white/10" />
              ))}
            </div>
          )}
        </div>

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

        <button type="button" onClick={scan} disabled={!files.length || scanning} className="btn-primary mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold">
          {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
          {scanning ? "Scanning…" : "Scan charts"}
        </button>
      </div>

      {error && <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">{error}</div>}

      {result && (
        <div className="panel rounded-3xl p-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-white">{result.pair || "Detected"}</h3>
            <button type="button" onClick={copyLevels} className="btn-ghost flex items-center gap-1 rounded-lg px-2 py-1 text-xs"><Copy className="h-3 w-3" /> Copy</button>
          </div>
          <p className="mt-2 text-sm font-semibold text-[#00F48E]">{result.action}</p>
          <div className="mt-3 space-y-1 text-xs text-[#c7d7ea]">
            <p>Entry: {result.entry}</p>
            <p>SL: {result.sl}</p>
            <p>TP: {result.tp}</p>
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-[#8fb3a0]">{result.strategies}</p>
          {result.note && <p className="mt-1 text-[11px] text-[#8fb3a0]">{result.note}</p>}
        </div>
      )}
    </div>
  );
}
