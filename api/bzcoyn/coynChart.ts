/**
 * Desk chart payload from real Tickwire candles and the same CP Structure rules.
 * Missing broker data stays empty. Never invents candles or trade markers.
 */
import { cachedLoad } from "./cache";
import { structureOverlaysForChart } from "./coynStructure";
import { decisionForBase, decisionForPosition, publicDecision } from "./coynDecision";
import { DEFAULT_WATCH_PAIRS, PAIR_LABELS } from "./coynTrade";
import { parseTickwireCandleTime } from "./scanHealth";
import { resampleBars, type Bar } from "./syntxStrategies";
import { resolveBrokerSymbol, tickwireConfig, tickwireConfigured, tw } from "./tickwire";
import { getPositionsCached } from "./tickwireTrading";
import { baseOfBrokerSymbol } from "./tickwire";

export type ChartTf = "1m" | "5m" | "15m" | "1h";

function toBar(c: { time: string; open: number; high: number; low: number; close: number }): Bar {
  return { timeMs: parseTickwireCandleTime(c.time), open: c.open, high: c.high, low: c.low, close: c.close };
}

function spanOf(tf: ChartTf): number {
  return tf === "1m" ? 60_000 : tf === "5m" ? 300_000 : tf === "15m" ? 900_000 : 3_600_000;
}

async function loadBars(symbol: string, tf: ChartTf, limit: number): Promise<Bar[]> {
  const id = tickwireConfig().accountId;
  const rows = await cachedLoad(
    `tw:candles:${id}:${symbol}:${tf}:${limit}`,
    8_000,
    () => tw.candles(id, symbol, tf, limit, 8_000).then((r) => r.map(toBar)),
    { timeoutMs: 9_000, staleForMs: 60_000 },
  );
  return rows.filter((b) => Number.isFinite(b.timeMs)).sort((a, b) => a.timeMs - b.timeMs).slice(-limit);
}

export async function deskChartPayload(pairRaw: string, tfRaw: string) {
  const pair = String(pairRaw || "FXVOL20").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const tf: ChartTf = tfRaw === "1m" || tfRaw === "15m" || tfRaw === "1h" ? tfRaw : "5m";
  const label = PAIR_LABELS[pair] || pair;
  if (!(DEFAULT_WATCH_PAIRS as readonly string[]).includes(pair)) {
    return { pair, label, timeframe: tf, available: false, reason: "Unknown pair.", candles: [], overlays: null, quote: null, trades: [] };
  }
  if (!tickwireConfigured()) {
    return { pair, label, timeframe: tf, available: false, reason: "Tickwire is not configured on this server.", candles: [], overlays: null, quote: null, trades: [] };
  }
  try {
    const id = tickwireConfig().accountId;
    const symbols = await cachedLoad(`tw:symbols:${id}`, 5 * 60_000, () => tw.symbols(id, 8_000), { timeoutMs: 9_000, staleForMs: 30 * 60_000 }).catch(() => [] as string[]);
    const symbol = resolveBrokerSymbol(pair, symbols);
    if (!symbol) {
      return { pair, label, timeframe: tf, available: false, reason: `${label} is not on this account.`, candles: [], overlays: null, quote: null, trades: [] };
    }
    const [candles, m5, m15, h1, quote] = await Promise.all([
      loadBars(symbol, tf, tf === "1m" ? 180 : 160),
      tf === "5m" ? Promise.resolve(null) : loadBars(symbol, "5m", 400).catch(() => [] as Bar[]),
      loadBars(symbol, "15m", 200).catch(() => [] as Bar[]),
      loadBars(symbol, "1h", 120).catch(() => [] as Bar[]),
      tw.price(id, symbol, 4_000).catch(() => null),
    ]);
    if (!candles.length) {
      return { pair, label, timeframe: tf, available: false, reason: "No candles returned by Tickwire.", candles: [], overlays: null, quote: null, trades: [] };
    }
    const structureBars = tf === "5m" ? candles : (m5 && m5.length ? m5 : resampleBars(candles, 300_000));
    const spread = quote ? Math.max(0, quote.ask - quote.bid) : 0;
    const overlays = structureBars.length >= 80 ? structureOverlaysForChart(structureBars, m15 || [], h1 || [], spread) : null;
    const positions = await getPositionsCached(1_500).catch(() => []);
    const trades = positions
      .filter((p) => (baseOfBrokerSymbol(p.symbol) || p.symbol) === pair)
      .map((p) => {
        const decision = decisionForPosition(String(p.id)) || decisionForBase(pair);
        return {
          id: String(p.id),
          side: String(p.type).toUpperCase().includes("SELL") ? "sell" : "buy",
          openPrice: p.openPrice,
          stopLoss: p.stopLoss ?? null,
          takeProfit: p.takeProfit ?? null,
          openedAt: p.time,
          tp1: decision?.tp1 ?? null,
          tp2: decision?.tp2 ?? p.takeProfit ?? null,
          decision: publicDecision(decision),
        };
      });
    return {
      pair,
      label,
      timeframe: tf,
      available: true,
      reason: null,
      candles: candles.map((b) => ({ timeMs: b.timeMs, open: b.open, high: b.high, low: b.low, close: b.close })),
      overlays,
      quote: quote ? { bid: quote.bid, ask: quote.ask } : null,
      trades,
      spanMs: spanOf(tf),
    };
  } catch (e) {
    return {
      pair, label, timeframe: tf, available: false,
      reason: e instanceof Error ? e.message : "Chart data unavailable.",
      candles: [], overlays: null, quote: null, trades: [],
    };
  }
}
