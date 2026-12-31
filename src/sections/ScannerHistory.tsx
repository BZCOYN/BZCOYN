import { useEffect, useState } from "react";
import { Copy, ArrowLeft } from "lucide-react";

interface HistoryItem {
  id: string;
  at: string;
  mode: string;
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

export default function ScannerHistory({ onBack }: { onBack: () => void }) {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      if (raw) setItems(JSON.parse(raw));
    } catch { /* ignore */ }
  }, []);

  function copyItem(item: HistoryItem) {
    const text = `Pair: ${item.pair}\nAction: ${item.action}\nEntry: ${item.entry}\nSL: ${item.sl}\nTP: ${item.tp}\nStrategies: ${item.strategies}`;
    navigator.clipboard.writeText(text);
  }

  function formatWhen(iso: string) {
    try {
      const d = new Date(iso);
      return d.toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" });
    } catch {
      return iso;
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onBack} className="btn-ghost flex items-center gap-1 rounded-xl px-3 py-2 text-sm">
          <ArrowLeft className="h-4 w-4" /> Back
        </button>
        <h2 className="font-display text-lg font-semibold text-white">Scanner History</h2>
      </div>

      {items.length === 0 && (
        <div className="panel rounded-3xl p-6 text-center text-sm text-[#8fb3a0]">
          No scans saved yet. Run a scan and it will appear here.
        </div>
      )}

      <div className="space-y-2">
        {items.map((item) => (
          <div key={item.id} className="panel rounded-2xl p-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-semibold text-white">{item.pair || "Unknown"} · {item.action}</p>
                <p className="text-[11px] text-[#8fb3a0]">{formatWhen(item.at)} · {item.mode}</p>
              </div>
              <div className="flex gap-1">
                <button type="button" onClick={() => copyItem(item)} className="btn-ghost rounded-lg px-2 py-1 text-xs"><Copy className="h-3 w-3" /></button>
                <button type="button" onClick={() => setOpenId(openId === item.id ? null : item.id)} className="btn-ghost rounded-lg px-2 py-1 text-xs">
                  {openId === item.id ? "Hide" : "View"}
                </button>
              </div>
            </div>
            {openId === item.id && (
              <div className="mt-3 space-y-1 text-xs text-[#c7d7ea]">
                <p>Entry: {item.entry}</p>
                <p>SL: {item.sl}</p>
                <p>TP: {item.tp}</p>
                <p className="mt-2 text-[#8fb3a0]">{item.strategies}</p>
                {item.note && <p className="text-[#8fb3a0]">{item.note}</p>}
                {item.followUp && <p className="text-[#7dffc2]">{item.followUp}</p>}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
