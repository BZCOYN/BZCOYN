/**
 * Market-data adapter. The desk chart and quotes go through this layer so the
 * website is not hard-wired to one vendor name. Tickwire is the current live
 * feed. MetaAPI can be selected with BROKER_PROVIDER=metaapi once those keys
 * are set; until then the adapter reports that clearly and does not invent data.
 */
import { cachedLoad } from "./cache";
import { parseTickwireCandleTime } from "./scanHealth";
import { resolveBrokerSymbol, tickwireConfig, tickwireConfigured, tw } from "./tickwire";
import { resampleBars, type Bar } from "./syntxStrategies";

export type FeedTf = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d";

export function brokerProvider(): "tickwire" | "metaapi" {
  return (process.env.BROKER_PROVIDER || "tickwire").trim().toLowerCase() === "metaapi" ? "metaapi" : "tickwire";
}

export function feedConfigured(): boolean {
  if (brokerProvider() === "metaapi") return Boolean((process.env.METAAPI_TOKEN || "").trim() && (process.env.METAAPI_ACCOUNT_ID || "").trim());
  return tickwireConfigured();
}

export function feedMissingReason(): string {
  if (brokerProvider() === "metaapi") {
    return "MetaAPI is selected. Set METAAPI_TOKEN and METAAPI_ACCOUNT_ID in environment secrets.";
  }
  return "Market feed is not configured. Set the broker API keys in environment secrets.";
}

function toBar(c: { time: string; open: number; high: number; low: number; close: number }): Bar {
  return { timeMs: parseTickwireCandleTime(c.time), open: c.open, high: c.high, low: c.low, close: c.close };
}

export async function resolveFeedSymbol(base: string): Promise<string | null> {
  if (brokerProvider() === "metaapi") return base;
  const id = tickwireConfig().accountId;
  const list = await cachedLoad(`tw:symbols:${id}`, 5 * 60_000, () => tw.symbols(id, 8_000), { timeoutMs: 9_000, staleForMs: 30 * 60_000 }).catch(() => [] as string[]);
  return resolveBrokerSymbol(base, list);
}

export async function loadFeedBars(symbol: string, tf: FeedTf, limit: number): Promise<Bar[]> {
  if (brokerProvider() === "metaapi") {
    throw new Error(feedMissingReason());
  }
  const id = tickwireConfig().accountId;
  const source: "1m" | "5m" | "15m" | "1h" = tf === "1m" ? "1m" : tf === "5m" || tf === "30m" ? "5m" : tf === "15m" ? "15m" : "1h";
  const sourceLimit = tf === "30m" ? Math.min(1000, limit * 6) : tf === "4h" ? Math.min(1000, limit * 4) : tf === "1d" ? Math.min(1000, limit * 24) : limit;
  const rows = await cachedLoad(
    `tw:candles:${id}:${symbol}:${source}:${sourceLimit}`,
    8_000,
    () => tw.candles(id, symbol, source, sourceLimit, 8_000).then((r) => r.map(toBar)),
    { timeoutMs: 9_000, staleForMs: 30_000 },
  );
  const clean = rows.filter((b) => Number.isFinite(b.timeMs)).sort((a, b) => a.timeMs - b.timeMs);
  if (tf === "30m") return resampleBars(clean, 30 * 60_000).slice(-limit);
  if (tf === "4h") return resampleBars(clean, 4 * 3_600_000).slice(-limit);
  if (tf === "1d") return resampleBars(clean, 86_400_000).slice(-limit);
  return clean.slice(-limit);
}

export async function loadFeedQuote(symbol: string): Promise<{ bid: number; ask: number } | null> {
  if (brokerProvider() === "metaapi") return null;
  try {
    const q = await tw.price(tickwireConfig().accountId, symbol, 4_000);
    return { bid: q.bid, ask: q.ask };
  } catch {
    return null;
  }
}

export async function loadFormingCandle(symbol: string, tf: FeedTf): Promise<Bar | null> {
  if (brokerProvider() === "metaapi") return null;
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
