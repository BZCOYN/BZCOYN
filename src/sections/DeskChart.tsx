import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";

type Candle = { timeMs: number; open: number; high: number; low: number; close: number };
type Overlay = {
  swings: Array<{ i: number; price: number; kind: "high" | "low" }>;
  trendline: { aIndex: number; bIndex: number; aPrice: number; bPrice: number; brokenAt: number | null; touches: Array<{ i: number; price: number; meaningful: boolean }> } | null;
  zones: Array<{ lo: number; hi: number; label: string }>;
  marks: Array<{ kind: string; i: number; price: number; label: string }>;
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
};

const PAIRS = [
  { id: "FXVOL20", label: "FX Vol 20" },
  { id: "FXVOL60", label: "FX Vol 60" },
  { id: "FLIPX4", label: "FlipX 4" },
  { id: "FLIPX5", label: "FlipX 5" },
] as const;
const TFS = ["1m", "5m", "15m", "1h"] as const;

function lineAt(i1: number, p1: number, i2: number, p2: number, i: number) {
  if (i2 === i1) return p2;
  return p1 + ((p2 - p1) * (i - i1)) / (i2 - i1);
}

export default function DeskChart() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pair, setPair] = useState<(typeof PAIRS)[number]["id"]>("FXVOL20");
  const [tf, setTf] = useState<(typeof TFS)[number]>("5m");
  const [data, setData] = useState<ChartPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    const t = window.setInterval(() => { void load(); }, 4_000);
    return () => { stopped = true; window.clearInterval(t); };
  }, [pair, tf]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const candles = data?.candles ?? [];
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 320;
    const height = 240;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    if (!candles.length) {
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.font = "12px sans-serif";
      ctx.fillText(data?.reason || error || "Waiting for real Tickwire candles.", 12, 28);
      return;
    }
    const padL = 8;
    const padR = 52;
    const padT = 10;
    const padB = 16;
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
    if (!(hi > lo)) { hi = lo + 1; }
    const xOf = (i: number) => padL + ((i + 0.5) / candles.length) * plotW;
    const yOf = (price: number) => padT + ((hi - price) / (hi - lo)) * plotH;
    const overlays = data?.overlays;
    if (overlays?.zones) {
      for (const z of overlays.zones.slice(-4)) {
        ctx.fillStyle = z.label === "Supply" ? "rgba(239,68,68,0.12)" : "rgba(59,130,246,0.12)";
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
      const top = yOf(Math.max(c.open, c.close));
      const bot = yOf(Math.min(c.open, c.close));
      ctx.fillRect(x - cw / 2, top, cw, Math.max(1, bot - top));
    });
    const line = overlays?.trendline;
    if (line && tf === "5m") {
      ctx.strokeStyle = line.brokenAt != null ? "#ef4444" : "#93c5fd";
      ctx.beginPath();
      const start = Math.max(0, line.aIndex);
      for (let i = start; i < candles.length; i++) {
        const px = lineAt(line.aIndex, line.aPrice, line.bIndex, line.bPrice, i);
        const x = xOf(i);
        const y = yOf(px);
        if (i === start) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      for (const touch of line.touches.filter((t) => t.meaningful)) {
        const i = touch.i;
        if (i < 0 || i >= candles.length) continue;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(xOf(i), yOf(touch.price), 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (const trade of data?.trades ?? []) {
      const color = trade.side === "buy" ? "#3b82f6" : "#ef4444";
      drawLevel(ctx, yOf(trade.openPrice), padL, padL + plotW, color, trade.side.toUpperCase());
      if (trade.stopLoss != null) drawLevel(ctx, yOf(trade.stopLoss), padL, padL + plotW, "#ef4444", "SL");
      if (trade.tp1 != null) drawLevel(ctx, yOf(trade.tp1), padL, padL + plotW, "#93c5fd", "TP1");
      if ((trade.tp2 ?? trade.takeProfit) != null) drawLevel(ctx, yOf((trade.tp2 ?? trade.takeProfit)!), padL, padL + plotW, "#3b82f6", "TP2");
    }
    ctx.fillStyle = "rgba(255,255,255,0.45)";
    ctx.font = "10px monospace";
    ctx.fillText(hi.toFixed(2), width - 48, padT + 8);
    ctx.fillText(lo.toFixed(2), width - 48, height - 8);
  }, [data, error, tf]);

  return (
    <section className="mt-4 rounded-2xl border border-white/10 bg-[#0b0b0b] p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Chart</h2>
        <span className="text-[10px] uppercase tracking-wider text-white/35">Tickwire candles</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {PAIRS.map((p) => (
          <button key={p.id} type="button" onClick={() => setPair(p.id)} className={`rounded-lg border px-2 py-1 text-[11px] ${pair === p.id ? "border-blue-500 text-blue-400" : "border-white/15 text-white/55"}`}>{p.label}</button>
        ))}
      </div>
      <div className="mt-1.5 flex gap-1.5">
        {TFS.map((name) => (
          <button key={name} type="button" onClick={() => setTf(name)} className={`rounded-lg border px-2 py-1 text-[11px] ${tf === name ? "border-white/40 text-white" : "border-white/15 text-white/45"}`}>{name}</button>
        ))}
      </div>
      <canvas ref={canvasRef} className="mt-2 h-[240px] w-full rounded-xl bg-black" />
      <p className="mt-1 text-[10px] text-white/35">
        {data?.available ? `${data.label} · ${data.timeframe} · bid ${data.quote?.bid ?? "—"}` : (data?.reason || error || "Chart data unavailable.")}
        {" "}Blue candles are up. Red candles are down.
      </p>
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
  ctx.fillStyle = color;
  ctx.font = "10px monospace";
  ctx.fillText(label, x2 + 4, y + 3);
}
