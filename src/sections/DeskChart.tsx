import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";

type Candle = { timeMs: number; open: number; high: number; low: number; close: number };
type Overlay = {
  swings: Array<{ i: number; price: number; kind: "high" | "low" }>;
  trendline: { aIndex: number; bIndex: number; aPrice: number; bPrice: number; brokenAt: number | null; touches: Array<{ i: number; price: number; meaningful: boolean }> } | null;
  zones: Array<{ lo: number; hi: number; label: string }>;
  marks: Array<{ kind: string; i: number; price: number; label: string }>;
  summary?: string;
};
type TradeMark = {
  id: string;
  side: "buy" | "sell";
  openPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  tp1: number | null;
  tp2: number | null;
};
type ChartPayload = {
  pair: string;
  label: string;
  timeframe: string;
  available: boolean;
  reason: string | null;
  candles: Candle[];
  overlays: Overlay | null;
  quote: { bid: number; ask: number } | null;
  trades: TradeMark[];
  summary?: string | null;
  live?: boolean;
  mode?: string;
  spanMs?: number;
  updatedAt?: string;
};
type QuotePayload = {
  live: boolean;
  quote: { bid: number; ask: number } | null;
  forming: Candle | null;
  reason: string | null;
  spanMs?: number;
};

const PAIRS = [
  { id: "FXVOL20", label: "FX Vol 20" },
  { id: "FXVOL60", label: "FX Vol 60" },
  { id: "FLIPX4", label: "FlipX 4" },
  { id: "FLIPX5", label: "FlipX 5" },
] as const;
const TFS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;

function lineAt(i1: number, p1: number, i2: number, p2: number, i: number) {
  if (i2 === i1) return p2;
  return p1 + ((p2 - p1) * (i - i1)) / (i2 - i1);
}

function timeLabel(ms: number) {
  return new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Johannesburg", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function countdown(spanMs: number, openMs: number) {
  const left = Math.max(0, openMs + spanMs - Date.now());
  const s = Math.floor(left / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}:${String(m % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

function applyLive(candles: Candle[], quote: { bid: number; ask: number } | null, forming: Candle | null, spanMs: number): Candle[] {
  if (!candles.length) return candles;
  const next = candles.map((c) => ({ ...c }));
  if (forming) {
    const last = next[next.length - 1];
    if (forming.timeMs === last.timeMs) next[next.length - 1] = { ...forming };
    else if (forming.timeMs > last.timeMs) next.push({ ...forming });
  }
  const last = next[next.length - 1];
  if (quote && Date.now() - last.timeMs < spanMs * 2) {
    last.close = quote.bid;
    last.high = Math.max(last.high, quote.bid);
    last.low = Math.min(last.low, quote.bid);
  }
  return next;
}

export default function DeskChart() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pair, setPair] = useState<(typeof PAIRS)[number]["id"]>("FXVOL20");
  const [tf, setTf] = useState<(typeof TFS)[number]>("5m");
  const [data, setData] = useState<ChartPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const next = await apiFetch<ChartPayload>(`/api/desk/chart?pair=${pair}&tf=${tf}`, { timeoutMs: 10_000 });
        if (!stopped) {
          setData(next);
          setError(null);
        }
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : "Chart data unavailable.");
      }
    };
    void load();
    const t = window.setInterval(() => { void load(); }, 8_000);
    return () => { stopped = true; window.clearInterval(t); };
  }, [pair, tf]);

  useEffect(() => {
    let stopped = false;
    const loadQuote = async () => {
      try {
        const q = await apiFetch<QuotePayload>(`/api/desk/chart/quote?pair=${pair}&tf=${tf}`, { timeoutMs: 6_000 });
        if (stopped) return;
        setData((prev) => {
          if (!prev?.available) return prev;
          const span = q.spanMs || prev.spanMs || 300_000;
          return {
            ...prev,
            quote: q.quote,
            live: q.live,
            mode: q.live ? "live" : "historical",
            candles: applyLive(prev.candles, q.quote, q.forming, span),
            reason: q.live ? null : (q.reason || prev.reason),
          };
        });
      } catch { /* keep last real candles */ }
    };
    void loadQuote();
    const t = window.setInterval(() => { void loadQuote(); setTick((n) => n + 1); }, 1_000);
    return () => { stopped = true; window.clearInterval(t); };
  }, [pair, tf]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const candles = data?.candles ?? [];
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 320;
    const height = canvas.clientHeight || 280;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    if (!candles.length) {
      ctx.fillStyle = "#ffffff";
      ctx.font = "12px sans-serif";
      ctx.fillText("Chart disconnected.", 12, 28);
      ctx.fillStyle = "rgba(255,255,255,0.7)";
      ctx.fillText("Waiting for broker candles.", 12, 46);
      return;
    }
    const padL = 6;
    const padR = 62;
    const padT = 16;
    const padB = 22;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    let lo = Math.min(...candles.map((c) => c.low));
    let hi = Math.max(...candles.map((c) => c.high));
    for (const t of data?.trades ?? []) {
      for (const px of [t.openPrice, t.stopLoss, t.takeProfit, t.tp1, t.tp2]) {
        if (px != null && Number.isFinite(px)) {
          lo = Math.min(lo, px);
          hi = Math.max(hi, px);
        }
      }
    }
    if (!(hi > lo)) hi = lo + 1;
    const xOf = (i: number) => padL + ((i + 0.5) / candles.length) * plotW;
    const yOf = (price: number) => padT + ((hi - price) / (hi - lo)) * plotH;
    const overlays = data?.overlays;
    if (overlays?.zones) {
      for (const z of overlays.zones.slice(-4)) {
        ctx.fillStyle = z.label === "Supply" || z.label === "Premium" ? "rgba(239,68,68,0.10)" : "rgba(59,130,246,0.10)";
        const y1 = yOf(z.hi);
        const y2 = yOf(z.lo);
        ctx.fillRect(padL, Math.min(y1, y2), plotW, Math.max(2, Math.abs(y2 - y1)));
      }
    }
    const cw = Math.max(2, plotW / candles.length - 1);
    candles.forEach((c, i) => {
      const up = c.close >= c.open;
      ctx.strokeStyle = up ? "#3b82f6" : "#ef4444";
      ctx.fillStyle = up ? "#3b82f6" : "#ef4444";
      const x = xOf(i);
      ctx.beginPath();
      ctx.moveTo(x, yOf(c.high));
      ctx.lineTo(x, yOf(c.low));
      ctx.stroke();
      ctx.fillRect(x - cw / 2, yOf(Math.max(c.open, c.close)), cw, Math.max(1, yOf(Math.min(c.open, c.close)) - yOf(Math.max(c.open, c.close))));
    });
    const line = overlays?.trendline;
    if (line) {
      ctx.strokeStyle = line.brokenAt != null ? "#ef4444" : "#ffffff";
      ctx.beginPath();
      const start = Math.max(0, line.aIndex);
      for (let i = start; i < candles.length; i++) {
        const px = lineAt(line.aIndex, line.aPrice, line.bIndex, line.bPrice, i);
        if (i === start) ctx.moveTo(xOf(i), yOf(px));
        else ctx.lineTo(xOf(i), yOf(px));
      }
      ctx.stroke();
    }
    const recent = (overlays?.marks ?? []).filter((m) => m.i >= candles.length - 80).slice(-14);
    ctx.font = "9px sans-serif";
    ctx.fillStyle = "#ffffff";
    for (const mark of recent) {
      if (mark.i < 0 || mark.i >= candles.length) continue;
      const x = xOf(mark.i);
      const y = yOf(mark.price);
      const above = mark.kind === "swing-high" || mark.kind === "hs" || mark.label === "HH" || mark.label === "LH" || mark.label === "Head" || mark.label.includes("shoulder") || mark.label === "Liq high";
      ctx.fillText(mark.label, Math.min(width - padR - 4, Math.max(2, x - 10)), above ? y - 4 : y + 11);
    }
    for (const trade of data?.trades ?? []) {
      const color = trade.side === "buy" ? "#3b82f6" : "#ef4444";
      drawLevel(ctx, yOf(trade.openPrice), padL, padL + plotW, color, trade.side.toUpperCase());
      if (trade.stopLoss != null) drawLevel(ctx, yOf(trade.stopLoss), padL, padL + plotW, "#ef4444", "SL");
      if (trade.tp1 != null) drawLevel(ctx, yOf(trade.tp1), padL, padL + plotW, "#93c5fd", "TP1");
      if ((trade.tp2 ?? trade.takeProfit) != null) drawLevel(ctx, yOf((trade.tp2 ?? trade.takeProfit)!), padL, padL + plotW, "#3b82f6", "TP2");
    }
    ctx.fillStyle = "#ffffff";
    ctx.font = "10px monospace";
    ctx.fillText(hi.toFixed(2), width - 58, padT + 8);
    ctx.fillText(lo.toFixed(2), width - 58, height - padB + 4);
    if (data?.quote?.bid != null) {
      const y = yOf(data.quote.bid);
      ctx.fillStyle = "#3b82f6";
      ctx.fillRect(width - 60, y - 7, 58, 14);
      ctx.fillStyle = "#000000";
      ctx.fillText(data.quote.bid.toFixed(2), width - 58, y + 4);
    }
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.font = "9px sans-serif";
    ctx.fillText(timeLabel(candles[0].timeMs), padL, height - 6);
    ctx.fillText(timeLabel(candles[candles.length - 1].timeMs), Math.max(padL, width - padR - 86), height - 6);
  }, [data, error, tick]);

  const last = data?.candles?.[data.candles.length - 1];
  const span = data?.spanMs || 300_000;
  const status = !data?.available
    ? (data?.reason || error || "Chart disconnected.")
    : data.live
      ? `${data.label} · ${data.timeframe} · bid ${data.quote?.bid ?? "—"} · ask ${data.quote?.ask ?? "—"} · close in ${last ? countdown(span, last.timeMs) : "—"}`
      : `${data.label} · ${data.timeframe} · historical candles · live quote unavailable`;

  return (
    <section className="rounded-2xl border border-white/10 bg-[#0b0b0b] p-2.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Live chart</h2>
        <span className="text-[10px] uppercase tracking-wider text-white/45">{data?.live ? "Live" : "Historical"}</span>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1">
        {PAIRS.map((p) => (
          <button key={p.id} type="button" onClick={() => setPair(p.id)} className={`rounded-lg border px-2 py-1 text-[11px] ${pair === p.id ? "border-blue-500 text-blue-400" : "border-white/15 text-white/55"}`}>{p.label}</button>
        ))}
        {TFS.map((name) => (
          <button key={name} type="button" onClick={() => setTf(name)} className={`rounded-lg border px-2 py-1 text-[11px] ${tf === name ? "border-white/40 text-white" : "border-white/15 text-white/45"}`}>{name}</button>
        ))}
      </div>
      <canvas ref={canvasRef} className="mt-2 h-[280px] w-full rounded-xl bg-black lg:h-[420px]" />
      <p className="mt-1 text-[10px] text-white">{status}</p>
      {data?.summary && <p className="text-[10px] text-white">{data.pair} · {data.timeframe} · {data.summary}</p>}
    </section>
  );
}

function drawLevel(ctx: CanvasRenderingContext2D, y: number, x1: number, x2: number, color: string, label: string) {
  ctx.strokeStyle = color;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#ffffff";
  ctx.font = "9px monospace";
  ctx.fillText(label, x2 + 3, y + 3);
}
