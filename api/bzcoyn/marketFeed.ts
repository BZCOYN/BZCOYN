/**
 * Market-data adapter. The desk chart and quotes go through this layer so the
 * website is not hard-wired to one vendor name. Tickwire is the current live
 * feed. BROKER_PROVIDER can name any later API. If that provider is not
 * connected yet, the adapter says so and does not invent data.
 */
import { cachedLoad } from "./cache";
import { parseTickwireCandleTime } from "./scanHealth";
import { resolveBrokerSymbol, tickwireConfig, tickwireConfigured, tw } from "./tickwire";
import type { Bar } from "./syntxStrategies";

export type FeedTf = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d" | "1w";

export function brokerProvider(): string {
  return (process.env.BROKER_PROVIDER || "tickwire").trim().toLowerCase() || "tickwire";
}

export function feedConfigured(): boolean {
  if (brokerProvider() !== "tickwire") return false;
  return tickwireConfigured();
}

export function feedMissingReason(): string {
  if (brokerProvider() !== "tickwire") {
    return `${brokerProvider()} is selected, but that broker adapter is not connected yet. Tickwire remains the current live feed.`;
  }
  return "Market feed is not configured. Set the broker API keys in environment secrets.";
}

function toBar(c: { time: string; open: number; high: number; low: number; close: number }): Bar {
  return { timeMs: parseTickwireCandleTime(c.time), open: c.open, high: c.high, low: c.low, close: c.close };
}

export async function resolveFeedSymbol(base: string): Promise<string | null> {
  if (brokerProvider() !== "tickwire") return base;
  const id = tickwireConfig().accountId;
  const list = await cachedLoad(`tw:symbols:${id}`, 5 * 60_000, () => tw.symbols(id, 8_000), { timeoutMs: 9_000, staleForMs: 30 * 60_000 }).catch(() => [] as string[]);
  return resolveBrokerSymbol(base, list);
}

export async function loadFeedBars(symbol: string, tf: FeedTf, limit: number): Promise<Bar[]> {
  if (brokerProvider() !== "tickwire") {
    throw new Error(feedMissingReason());
  }
  const id = tickwireConfig().accountId;
  const native = tf === "1m" || tf === "5m" || tf === "15m" || tf === "30m" || tf === "1h" || tf === "4h" || tf === "1d" || tf === "1w";
  const source = native ? tf : "1h";
  const rows = await cachedLoad(
    `tw:candles:${id}:${symbol}:${source}:${limit}`,
    8_000,
    () => tw.candles(id, symbol, source, limit, 8_000).then((r) => r.map(toBar)),
    { timeoutMs: 9_000, staleForMs: 30_000 },
  );
  return rows.filter((b) => Number.isFinite(b.timeMs)).sort((a, b) => a.timeMs - b.timeMs).slice(-limit);
}

export async function loadFeedQuote(symbol: string): Promise<{ bid: number; ask: number } | null> {
  if (brokerProvider() !== "tickwire") return null;
  try {
    const q = await tw.price(tickwireConfig().accountId, symbol, 4_000);
    return { bid: q.bid, ask: q.ask };
  } catch {
    return null;
  }
}

export async function loadFormingCandle(symbol: string, tf: FeedTf): Promise<Bar | null> {
  if (brokerProvider() !== "tickwire") return null;
  if (tf !== "1m" && tf !== "5m") return null;
  try {
    const c = await tw.currentCandle(tickwireConfig().accountId, symbol, tf, 4_000);
    const bar = toBar(c);
    return Number.isFinite(bar.timeMs) ? bar : null;
  } catch {
    return null;
  }
}

export function mergeLiveCandle(bars: Bar[], forming: Bar | null, quote: { bid: number; ask: number } | null, spanMs: number): Bar[] {
  if (!bars.length) return bars;
  const out = bars.map((b) => ({ ...b }));
  const last = out[out.length - 1];
  if (forming && forming.timeMs >= last.timeMs) {
    if (forming.timeMs === last.timeMs) out[out.length - 1] = forming;
    else out.push(forming);
  }
  const live = out[out.length - 1];
  const px = quote?.bid;
  if (px != null && Number.isFinite(px) && Date.now() - live.timeMs < spanMs * 2) {
    live.close = px;
    live.high = Math.max(live.high, px);
    live.low = Math.min(live.low, px);
  }
  return out;
}
