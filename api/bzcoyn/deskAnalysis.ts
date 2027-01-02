/**
 * Desk multi-timeframe board. Reads real Tickwire candles and quotes.
 * Missing data stays null. Never invents a bias or a price.
 */
import { cachedLoad, peekCache } from "./cache";
import { DEFAULT_WATCH_PAIRS, PAIR_LABELS } from "./coynTrade";
import { emptyFrames, framesFromBars, timeframeBias, type TfBias, type TfName } from "./tfBias";
import { resolveBrokerSymbol, tickwireConfig, tickwireConfigured, tw } from "./tickwire";
import { getMarketCached } from "./tickwireTrading";
import type { Bar } from "./syntxStrategies";
import { parseTickwireCandleTime } from "./scanHealth";
import type { TickwireBase } from "./tickwire";

export interface DeskPairAnalysis {
  pair: string;
  label: string;
  bid: string | null;
  ask: string | null;
  frames: Record<TfName, TfBias | null>;
}

export interface DeskAnalysis {
  computedAt: string | null;
  pairs: DeskPairAnalysis[];
}

const EMPTY: DeskAnalysis = {
  computedAt: null,
  pairs: DEFAULT_WATCH_PAIRS.map((pair) => ({
    pair,
    label: PAIR_LABELS[pair] || pair,
    bid: null,
    ask: null,
    frames: emptyFrames(),
  })),
};

function toBar(c: { time: string; open: number; high: number; low: number; close: number }): Bar {
  return { timeMs: parseTickwireCandleTime(c.time), open: c.open, high: c.high, low: c.low, close: c.close };
}

function closedOnly(bars: Bar[], spanMs: number, now = Date.now()): Bar[] {
  return bars.filter((b) => Number.isFinite(b.timeMs) && b.timeMs + spanMs <= now - 250).sort((a, b) => a.timeMs - b.timeMs);
}

async function loadClosed(symbol: string, tf: "1m" | "5m" | "15m" | "1h" | "4h" | "1d", limit: number): Promise<Bar[]> {
  const id = tickwireConfig().accountId;
  const span = tf === "1m" ? 60_000 : tf === "5m" ? 300_000 : tf === "15m" ? 900_000 : tf === "4h" ? 14_400_000 : tf === "1d" ? 86_400_000 : 3_600_000;
  const rows = await cachedLoad(
    `tw:candles:${id}:${symbol}:${tf}:${limit}`,
    20_000,
    () => tw.candles(id, symbol, tf, limit, 8_000).then((r) => r.map(toBar)),
    { timeoutMs: 9_000, staleForMs: 90_000 },
  );
  return closedOnly(rows, span).slice(-limit);
}

async function brokerSymbols(): Promise<string[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:symbols:${id}`, 5 * 60_000, () => tw.symbols(id, 8_000), { timeoutMs: 9_000, staleForMs: 30 * 60_000 });
}

async function pairRow(base: TickwireBase): Promise<DeskPairAnalysis> {
  const label = PAIR_LABELS[base] || base;
  const list = await brokerSymbols().catch(() => [] as string[]);
  const symbol = resolveBrokerSymbol(base, list);
  const market = await getMarketCached(base, 2_500).catch(() => null);
  const bid = market?.quote?.bid ?? null;
  const ask = market?.quote?.ask ?? null;
  if (!symbol) return { pair: base, label, bid, ask, frames: emptyFrames() };
  const [m1, m5, m15, h1, h4, d1] = await Promise.all([
    loadClosed(symbol, "1m", 180).catch(() => [] as Bar[]),
    loadClosed(symbol, "5m", 400).catch(() => [] as Bar[]),
    loadClosed(symbol, "15m", 200).catch(() => [] as Bar[]),
    loadClosed(symbol, "1h", 800).catch(() => [] as Bar[]),
    loadClosed(symbol, "4h", 180).catch(() => [] as Bar[]),
    loadClosed(symbol, "1d", 120).catch(() => [] as Bar[]),
  ]);
  const frames = framesFromBars(m5, m15, h1, m1);
  if (h4.length >= 8) frames.H4 = timeframeBias(h4);
  if (d1.length >= 8) frames.D = timeframeBias(d1);
  return { pair: base, label, bid, ask, frames };
}

function keepKnownFrames(next: DeskAnalysis, prev: DeskAnalysis | null): DeskAnalysis {
  if (!prev) return next;
  return {
    computedAt: next.computedAt,
    pairs: next.pairs.map((row) => {
      const old = prev.pairs.find((p) => p.pair === row.pair);
      if (!old) return row;
      const frames = { ...row.frames };
      for (const tf of Object.keys(frames) as Array<keyof typeof frames>) {
        if (frames[tf] == null && old.frames[tf] != null) frames[tf] = old.frames[tf];
      }
      return { ...row, bid: row.bid ?? old.bid, ask: row.ask ?? old.ask, frames };
    }),
  };
}

async function loadAnalysis(): Promise<DeskAnalysis> {
  if (!tickwireConfigured()) return EMPTY;
  const key = `desk:mtf:${tickwireConfig().accountId}`;
  const prev = peekCache<DeskAnalysis>(key)?.value ?? null;
  const pairs = await Promise.all(DEFAULT_WATCH_PAIRS.map((pair) => pairRow(pair)));
  return keepKnownFrames({ computedAt: new Date().toISOString(), pairs }, prev);
}

export function emptyDeskAnalysis(): DeskAnalysis {
  return EMPTY;
}

/** Never blocks the desk snapshot. Returns the last real board and refreshes candles in the background. */
export async function deskAnalysisCached(): Promise<DeskAnalysis> {
  if (!tickwireConfigured()) return EMPTY;
  const key = `desk:mtf:${tickwireConfig().accountId}`;
  const hit = peekCache<DeskAnalysis>(key);
  void cachedLoad(key, 15_000, loadAnalysis, { timeoutMs: 25_000, staleForMs: 180_000, swr: true }).catch(() => undefined);
  return hit?.value ?? EMPTY;
}
