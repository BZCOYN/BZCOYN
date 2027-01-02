import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";

type Candle = { timeMs: number; open: number; high: number; low: number; close: number };
type Overlay = {
  swings: Array<{ i: number; price: number; kind: "high" | "low" }>;
  trendline: { aIndex: number; bIndex: number; aPrice: number; bPrice: number; brokenAt: number | null; touches: Array<{ i: number; price: number; meaningful: boolean }> } | null;
  zones: Array<{ lo: number; hi: number; label: string }>;
  marks: Array<{ kind: string; i: number; price: number; label: string }>;
  lines?: Array<{ kind: string; price: number; from: number; label: string }>;
  summary?: string;
};
type Level = {
  price: number;
  timeframe: "H4" | "D1" | "W1";
  touches: number;
  wickTouches: number;
  bodyCloses: number;
  kind: "support" | "resistance";
  label: string;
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
  levels?: Level[];
  dailyBias?: "bull" | "bear" | "neutral";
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
const TFS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"] as const;

function lineAt(i1: number, p1: number, i2: number, p2: number, i: number) {
  if (i2 === i1) return p2;
  return p1 + ((p2 - p1) * (i - i1)) / (i2 - i1);
}

function timeLabel(ms: number, tf: string) {
  if (tf === "1d" || tf === "1w") {
    return new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Johannesburg", day: "2-digit", month: "short" });
  }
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

function priceDigits(price: number) {
  const abs = Math.abs(price);
  if (abs >= 1000) return 2;
  if (abs >= 100) return 2;
  if (abs >= 10) return 3;
  return 5;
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

function biasWord(bias: ChartPayload["dailyBias"]) {
  if (bias === "bull") return "bullish";
  if (bias === "bear") return "bearish";
  if (bias === "neutral") return "range";
  return "unavailable";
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
        const next = await apiFetch<ChartPayload>(`/api/desk/chart?pair=${pair}&tf=${tf}`, { timeoutMs: 12_000 });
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
    ctx.fillStyle = "#07090c";
    ctx.fillRect(0, 0, width, height);
    if (!candles.length) {
      ctx.fillStyle = "#d7dde6";
      ctx.font = "12px sans-serif";
      ctx.fillText("Chart disconnected.", 12, 28);
      ctx.fillStyle = "rgba(215,221,230,0.7)";
      ctx.fillText("Waiting for broker candles.", 12, 46);
      return;
    }
    const padL = 8;
    const padR = 68;
    const padT = 14;
    const padB = 24;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    let lo = Math.min(...candles.map((c) => c.low));
    let hi = Math.max(...candles.map((c) => c.high));
    const candleSpan = Math.max(hi - lo, 1);
    const nearChart = (price: number) => price >= lo - candleSpan * 0.35 && price <= hi + candleSpan * 0.35;
    for (const level of data?.levels ?? []) {
      if (Number.isFinite(level.price) && nearChart(level.price)) {
        lo = Math.min(lo, level.price);
        hi = Math.max(hi, level.price);
      }
    }
    for (const structure of data?.overlays?.lines ?? []) {
      if (Number.isFinite(structure.price) && nearChart(structure.price)) {
        lo = Math.min(lo, structure.price);
        hi = Math.max(hi, structure.price);
      }
    }
    for (const t of data?.trades ?? []) {
      for (const px of [t.openPrice, t.stopLoss, t.takeProfit, t.tp1, t.tp2]) {
        if (px != null && Number.isFinite(px)) {
          lo = Math.min(lo, px);
          hi = Math.max(hi, px);
        }
      }
    }
    const pad = (hi - lo) * 0.06 || 1;
    lo -= pad;
    hi += pad;
    if (!(hi > lo)) hi = lo + 1;
    const xOf = (i: number) => padL + ((i + 0.5) / candles.length) * plotW;
    const yOf = (price: number) => padT + ((hi - price) / (hi - lo)) * plotH;
    const digits = priceDigits((hi + lo) / 2);

    ctx.strokeStyle = "rgba(148,163,184,0.12)";
    ctx.lineWidth = 1;
    for (let n = 0; n <= 5; n++) {
      const y = padT + (plotH * n) / 5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      const price = hi - ((hi - lo) * n) / 5;
      ctx.fillStyle = "rgba(203,213,225,0.72)";
      ctx.font = "10px monospace";
      ctx.fillText(price.toFixed(digits), width - padR + 6, y + 3);
    }
    const timeCount = width < 520 ? 2 : 4;
    const timeStep = Math.max(1, Math.floor(candles.length / timeCount));
    ctx.fillStyle = "rgba(203,213,225,0.62)";
    ctx.font = "9px sans-serif";
    for (let i = 0; i < candles.length; i += timeStep) {
      const label = timeLabel(candles[i].timeMs, data?.timeframe || tf);
      ctx.fillText(label, Math.min(width - padR - 54, Math.max(padL, xOf(i) - 18)), height - 7);
    }

    const levelLabelY: number[] = [];
    for (const level of data?.levels ?? []) {
      const y = yOf(level.price);
      if (y < padT || y > padT + plotH) continue;
      ctx.strokeStyle = level.timeframe === "W1" ? "rgba(250,250,250,0.72)" : level.timeframe === "D1" ? "rgba(226,232,240,0.55)" : "rgba(148,163,184,0.45)";
      ctx.setLineDash(level.timeframe === "H4" ? [5, 4] : []);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (levelLabelY.every((used) => Math.abs(used - y) >= 11)) {
        ctx.fillStyle = "rgba(241,245,249,0.88)";
        ctx.font = "9px sans-serif";
        ctx.fillText(level.label, padL + 4, Math.max(padT + 10, y - 3));
        levelLabelY.push(y);
      }
    }

    const slot = plotW / candles.length;
    const cw = Math.max(1.6, Math.min(9, slot * 0.62));
    candles.forEach((c, i) => {
      const up = c.close >= c.open;
      const color = up ? "#3d8bfd" : "#e15b64";
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;
      const x = xOf(i);
      ctx.beginPath();
      ctx.moveTo(x, yOf(c.high));
      ctx.lineTo(x, yOf(c.low));
      ctx.stroke();
      const top = yOf(Math.max(c.open, c.close));
      const body = Math.max(1.2, yOf(Math.min(c.open, c.close)) - top);
      ctx.fillRect(x - cw / 2, top, cw, body);
    });

    const line = data?.overlays?.trendline;
    if (line) {
      ctx.strokeStyle = line.brokenAt != null ? "#e15b64" : "#f8fafc";
      ctx.lineWidth = 2;
      ctx.beginPath();
      const start = Math.max(0, line.aIndex);
      let started = false;
      for (let i = start; i < candles.length; i++) {
        const px = lineAt(line.aIndex, line.aPrice, line.bIndex, line.bPrice, i);
        const y = yOf(px);
        if (y < padT - 8 || y > padT + plotH + 8) continue;
        if (!started) {
          ctx.moveTo(xOf(i), y);
          started = true;
        } else ctx.lineTo(xOf(i), y);
      }
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.fillStyle = "#f8fafc";
      ctx.font = "9px sans-serif";
      ctx.fillText(line.brokenAt != null ? "Trendline broken" : "Trendline", padL + 4, padT + plotH - 6);
    }
    for (const structure of data?.overlays?.lines ?? []) {
      const y = yOf(structure.price);
      if (y < padT || y > padT + plotH) continue;
      const from = Math.max(0, Math.min(candles.length - 1, structure.from));
      ctx.strokeStyle = structure.kind === "qml" ? "#f8fafc" : structure.kind === "choch" ? "#93c5fd" : "#fca5a5";
      ctx.setLineDash(structure.kind === "qml" ? [] : [4, 3]);
      ctx.beginPath();
      ctx.moveTo(xOf(from), y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "9px sans-serif";
      ctx.fillText(structure.label, Math.min(padL + plotW - 36, xOf(from) + 4), y - 3);
    }

    const recent = (data?.overlays?.marks ?? []).filter((m) => m.i >= candles.length - 70 && m.label !== "Touch" && m.label !== "Break" && m.label !== "QML" && m.label !== "BOS" && m.label !== "CHoCH").slice(-6);
    ctx.font = "9px sans-serif";
    const used: Array<{ x: number; y: number }> = [];
    for (const mark of recent) {
      if (mark.i < 0 || mark.i >= candles.length) continue;
      const x = xOf(mark.i);
      let y = yOf(mark.price);
      if (y < padT || y > padT + plotH) continue;
      const above = mark.kind === "swing-high" || mark.kind === "hs" || mark.label === "HH" || mark.label === "LH" || mark.label === "Head" || mark.label.includes("shoulder") || mark.label === "Liq high";
      y = above ? y - 5 : y + 12;
      let guard = 0;
      while (used.some((u) => Math.abs(u.y - y) < 11 && Math.abs(u.x - x) < 46) && guard < 6) {
        y += above ? -11 : 11;
        guard += 1;
      }
      if (y < padT + 8 || y > padT + plotH - 4) continue;
      if (used.some((u) => Math.abs(u.y - y) < 11 && Math.abs(u.x - x) < 46)) continue;
      used.push({ x, y });
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(mark.label, Math.min(width - padR - 8, Math.max(2, x - 10)), y);
    }

    for (const trade of data?.trades ?? []) {
      const color = trade.side === "buy" ? "#3d8bfd" : "#e15b64";
      drawLevel(ctx, yOf(trade.openPrice), padL, padL + plotW, color, trade.side.toUpperCase());
      if (trade.stopLoss != null) drawLevel(ctx, yOf(trade.stopLoss), padL, padL + plotW, "#e15b64", "SL");
      if (trade.tp1 != null) drawLevel(ctx, yOf(trade.tp1), padL, padL + plotW, "#93c5fd", "TP1");
      if ((trade.tp2 ?? trade.takeProfit) != null) drawLevel(ctx, yOf((trade.tp2 ?? trade.takeProfit)!), padL, padL + plotW, "#3d8bfd", "TP2");
    }

    if (data?.quote?.bid != null) {
      const y = yOf(data.quote.bid);
      ctx.strokeStyle = "rgba(61,139,253,0.7)";
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#3d8bfd";
      ctx.fillRect(width - padR + 2, y - 8, padR - 4, 16);
      ctx.fillStyle = "#041018";
      ctx.font = "10px monospace";
      ctx.fillText(data.quote.bid.toFixed(digits), width - padR + 6, y + 4);
    }
  }, [data, error, tick, tf]);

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
      <canvas ref={canvasRef} className="mt-2 h-[280px] w-full rounded-xl bg-[#07090c] lg:h-[420px]" />
      <p className="mt-1 text-[10px] text-white">{status}</p>
      <p className="text-[10px] text-white">{data?.label || PAIRS.find((p) => p.id === pair)?.label || pair} · Daily bias {biasWord(data?.dailyBias)}{data?.levels?.length ? ` · ${data.levels.length} horizontal levels` : ""}</p>
      {data?.summary && <p className="text-[10px] text-white">{data.label} · {data.timeframe} · {data.summary}</p>}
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
  ctx.fillStyle = "#f8fafc";
  ctx.font = "9px monospace";
  ctx.fillText(label, x2 + 3, y + 3);
}
