/**
 * Desk chart payload from real broker candles on the selected timeframe.
 * Missing data stays empty. Never invents candles or trade markers.
 */
import { analyzeChartBars } from "./coynChartMarks";
import { findHorizontalLevels, mergeHorizontalLevels } from "./eagleLevels";
import { h1Bias } from "./coynStructure";
import { decisionForBase, decisionForPosition, publicDecision } from "./coynDecision";
import { DEFAULT_WATCH_PAIRS, PAIR_LABELS } from "./coynTrade";
import { feedConfigured, feedMissingReason, loadFeedBars, loadFeedQuote, loadFormingCandle, mergeLiveCandle, resolveFeedSymbol } from "./marketFeed";
import { getPositionsCached } from "./tickwireTrading";
import { baseOfBrokerSymbol } from "./tickwire";

export type ChartTf = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d" | "1w";

function spanOf(tf: ChartTf): number {
  if (tf === "1m") return 60_000;
  if (tf === "5m") return 300_000;
  if (tf === "15m") return 900_000;
  if (tf === "30m") return 1_800_000;
  if (tf === "1h") return 3_600_000;
  if (tf === "4h") return 14_400_000;
  if (tf === "1d") return 86_400_000;
  return 7 * 86_400_000;
}

function parseTf(tfRaw: string): ChartTf {
  return tfRaw === "1m" || tfRaw === "15m" || tfRaw === "30m" || tfRaw === "1h" || tfRaw === "4h" || tfRaw === "1d" || tfRaw === "1w" ? tfRaw : "5m";
}

export async function deskChartQuote(pairRaw: string, tfRaw: string) {
  const pair = String(pairRaw || "FXVOL20").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const tf = parseTf(tfRaw);
  if (!feedConfigured()) return { pair, timeframe: tf, live: false, quote: null, forming: null, reason: feedMissingReason() };
  try {
    const symbol = await resolveFeedSymbol(pair);
    if (!symbol) return { pair, timeframe: tf, live: false, quote: null, forming: null, reason: "Symbol is not on this account." };
    const [quote, forming] = await Promise.all([loadFeedQuote(symbol), loadFormingCandle(symbol, tf === "1m" || tf === "5m" ? tf : "5m")]);
    return {
      pair,
      timeframe: tf,
      live: Boolean(quote),
      quote,
      forming: forming ? { timeMs: forming.timeMs, open: forming.open, high: forming.high, low: forming.low, close: forming.close } : null,
      reason: quote ? null : "Live quote unavailable. Chart is showing historical candles.",
      updatedAt: new Date().toISOString(),
      spanMs: spanOf(tf),
    };
  } catch (e) {
    return { pair, timeframe: tf, live: false, quote: null, forming: null, reason: e instanceof Error ? e.message : "Quote unavailable." };
  }
}

export async function deskChartPayload(pairRaw: string, tfRaw: string) {
  const pair = String(pairRaw || "FXVOL20").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const tf = parseTf(tfRaw);
  const label = PAIR_LABELS[pair] || pair;
  if (!(DEFAULT_WATCH_PAIRS as readonly string[]).includes(pair)) {
    return { pair, label, timeframe: tf, available: false, reason: "Unknown pair.", candles: [], overlays: null, quote: null, trades: [], summary: null };
  }
  if (!feedConfigured()) {
    return { pair, label, timeframe: tf, available: false, reason: feedMissingReason(), candles: [], overlays: null, quote: null, trades: [], summary: null };
  }
  try {
    const symbol = await resolveFeedSymbol(pair);
    if (!symbol) {
      return { pair, label, timeframe: tf, available: false, reason: `${label} is not on this account.`, candles: [], overlays: null, quote: null, trades: [], summary: null };
    }
    const [raw, quote, forming] = await Promise.all([
      loadFeedBars(symbol, tf, tf === "1m" ? 180 : 160),
      loadFeedQuote(symbol),
      loadFormingCandle(symbol, tf),
    ]);
    const candles = mergeLiveCandle(raw, forming, quote, spanOf(tf));
    if (!candles.length) {
      return { pair, label, timeframe: tf, available: false, reason: "No candles returned by the market feed.", candles: [], overlays: null, quote: null, trades: [], summary: null };
    }
    const overlays = analyzeChartBars(candles);
    const [h4, d1, w1] = await Promise.all([
      loadFeedBars(symbol, "4h", 240).catch(() => []),
      loadFeedBars(symbol, "1d", 180).catch(() => []),
      loadFeedBars(symbol, "1w", 80).catch(() => []),
    ]);
    const levels = mergeHorizontalLevels([
      findHorizontalLevels(h4, "H4"),
      findHorizontalLevels(d1, "D1"),
      findHorizontalLevels(w1, "W1"),
    ]);
    const dailyBias = h1Bias(d1);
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
      quote,
      trades,
      summary: overlays.summary,
      levels,
      dailyBias,
      spanMs: spanOf(tf),
      live: Boolean(quote),
      mode: quote ? "live" : "historical",
      updatedAt: new Date().toISOString(),
    };
  } catch (e) {
    return {
      pair, label, timeframe: tf, available: false,
      reason: e instanceof Error ? e.message : "Chart data unavailable.",
      candles: [], overlays: null, quote: null, trades: [], summary: null,
    };
  }
}
