import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  checkRate, clientIp, clearDeskSession, deskSessionToken, isDeskAuthorized,
  issueDeskSession, verifyDeskAccessCode,
} from "../bzcoyn/auth";
import { baseOfBrokerSymbol, tickwireConfig, tickwireConfigured, type TickwireBase } from "../bzcoyn/tickwire";
import {
  closeTickwirePosition, getMarketCached, getPositionsCached, getTodayDealsCached, verifyDemoAccountCached,
} from "../bzcoyn/tickwireTrading";
import { publicBot, startBot, stopBot, updateBotTarget, resetSession, getSession, getClosedCandles } from "../bzcoyn/tickwireBot";
import { cachedLoad, invalidateCache } from "../bzcoyn/cache";
import { EAGLE_ROBOT_BASES } from "../bzcoyn/config";
import { runEagleScalpBacktest } from "../bzcoyn/eagleScalp";
import { safeSettings, getSpecCached } from "../bzcoyn/tickwireTrading";

const route = new Hono();
const failCounts = new Map<string, { n: number; first: number }>();

route.get("/session", (c) => {
  if (isDeskAuthorized(c)) {
    const existing = deskSessionToken(c);
    if (existing) return c.json({ authenticated: true, token: existing.token, expiresAt: new Date(existing.exp).toISOString() });
    const issued = issueDeskSession(c);
    return c.json({ authenticated: true, ...issued });
  }
  return c.json({ authenticated: false, previewAvailable: !tickwireConfigured() });
});

route.post("/unlock", async (c) => {
  const key = clientIp(c), now = Date.now();
  const rec = failCounts.get(key);
  const active = rec && now - rec.first < 15 * 60_000 ? rec : null;
  if (active && active.n >= 8) {
    const retryAfterSec = Math.max(1, Math.ceil((15 * 60_000 - (now - active.first)) / 1000));
    return c.json({ error: `Too many wrong attempts. Retry in ${Math.ceil(retryAfterSec / 60)} min.`, retryAfterSec, locked: true }, 429);
  }
  if (!process.env.ADMIN_ACCESS_CODE && !process.env.DESK_ACCESS_CODE) {
    return c.json({ error: "Access code is not configured on the server.", code: "CODE_UNSET" }, 503);
  }
  const b = await c.req.json().catch(() => ({})) as { code?: string };
  if (!b.code || !verifyDeskAccessCode(String(b.code))) {
    const cur = failCounts.get(key);
    if (cur && now - cur.first < 15 * 60_000) cur.n += 1;
    else failCounts.set(key, { n: 1, first: now });
    return c.json({ error: "Incorrect access code.", locked: false }, 401);
  }
  failCounts.delete(key);
  const issued = issueDeskSession(c);
  return c.json({ authenticated: true, ...issued });
});

route.post("/lock", (c) => {
  clearDeskSession(c);
  return c.json({ authenticated: false });
});

/** Read-only preview session ONLY on deployments with no broker bridge configured (never on the live desk). */
route.post("/preview", (c) => {
  if (tickwireConfigured()) return c.json({ error: "Preview mode is disabled when a broker account is linked." }, 403);
  const issued = issueDeskSession(c);
  return c.json({ authenticated: true, preview: true, ...issued });
});

const guard: MiddlewareHandler = async (c, next) => {
  if (!isDeskAuthorized(c)) return c.json({ error: "Access code required.", code: "DESK_LOCKED" }, 401);
  if (!checkRate(`desk-api:${clientIp(c)}`, 240, 60_000).ok) return c.json({ error: "Too many requests, slowing down.", code: "RATE_LIMIT" }, 429);
  return next();
};
route.use("/*", guard);

type PositionRow = {
  id: string; symbol: string; base: string; side: "buy" | "sell"; volume: number;
  openPrice: number; currentPrice: number | null; profit: number; netProfit: number;
  stopLoss: number | null; takeProfit: number | null; openedAt: string;
};
type MarketRow = {
  base: string; symbol: string | null;
  quote: { bid: string; ask: string; spread: number | null; digits: number | null; stale: boolean; marketOpen: boolean; ageMs: number | null } | null;
};

async function buildSnapshot() {
  const bases: TickwireBase[] = [...EAGLE_ROBOT_BASES];
  const [verR, posR, dealsR, ...marketR] = await Promise.allSettled([
    verifyDemoAccountCached(10_000),
    getPositionsCached(2_500),
    getTodayDealsCached(20_000),
    ...bases.map((b) => getMarketCached(b, 2_500)),
  ]);
  const ver = verR.status === "fulfilled" ? verR.value : null;
  const info = ver?.info || null;
  const positionsRaw = posR.status === "fulfilled" ? posR.value : [];
  const managed = positionsRaw.filter((p) => baseOfBrokerSymbol(p.symbol) !== null);

  const positions: PositionRow[] = managed.map((p) => {
    const base = baseOfBrokerSymbol(p.symbol)!;
    const profit = Number(p.profit) || 0;
    const netProfit = profit + (Number(p.swap) || 0) + (Number(p.commission) || 0);
    return {
      id: String(p.id), symbol: p.symbol, base,
      side: p.type.endsWith("SELL") ? "sell" : "buy",
      volume: Number(p.volume), openPrice: Number(p.openPrice),
      currentPrice: p.currentPrice == null ? null : Number(p.currentPrice),
      profit, netProfit: Number(netProfit.toFixed(2)),
      stopLoss: p.stopLoss == null ? null : Number(p.stopLoss),
      takeProfit: p.takeProfit == null ? null : Number(p.takeProfit),
      openedAt: p.time,
    };
  });

  const mkMarket = (base: TickwireBase, r: PromiseSettledResult<Awaited<ReturnType<typeof getMarketCached>>>): MarketRow => {
    const m = r.status === "fulfilled" ? r.value : null;
    const q = m?.quote || null;
    return {
      base, symbol: m?.symbol || null,
      quote: q ? { bid: q.bid ?? "", ask: q.ask ?? "", spread: q.spread ?? null, digits: q.digits ?? null, stale: Boolean(q.stale), marketOpen: q.marketOpen !== false, ageMs: q.ageMs ?? null } : null,
    };
  };
  // Market scan ALWAYS contains both pairs, even while quotes are still warming up.
  const market: MarketRow[] = bases.map((base, i) => mkMarket(base, marketR[i]));

  const session = await getSession().catch(() => null);
  const rawDeals = dealsR.status === "fulfilled" ? dealsR.value : null;
  const seen = new Set(session?.seenIds || []);
  const startMs = session ? Date.parse(session.at) : NaN;
  const deals = rawDeals && session
    ? rawDeals.filter((d) => {
        if (seen.has(String(d.id))) return false;
        if (!d.time) return false;
        const t = Date.parse(d.time);
        return Number.isFinite(t) && Number.isFinite(startMs) && t >= startMs;
      })
    : rawDeals;
  // Open P&L only counts positions opened after the reset.
  const countedPositions = session
    ? positions.filter((p) => {
        const t = Date.parse(p.openedAt || "");
        return Number.isFinite(t) && Number.isFinite(startMs) && t >= startMs;
      })
    : positions;
  const floatingNet = countedPositions.reduce((s, p) => s + p.netProfit, 0);
  let realizedToday: number | null = null;
  let closedToday: number | null = null;
  let winRate: number | null = null;
  if (deals) {
    realizedToday = 0;
    const byPos = new Map<string, number>();
    const closedIds = new Set<string>();
    for (const d of deals) {
      if (d.type !== "DEAL_TYPE_BUY" && d.type !== "DEAL_TYPE_SELL") continue;
      const net = (d.profit || 0) + (d.commission || 0) + (d.swap || 0);
      realizedToday += net;
      const key = String(d.positionId || d.id);
      byPos.set(key, (byPos.get(key) || 0) + net);
      if (d.entryType && d.entryType.includes("OUT")) closedIds.add(key);
    }
    // Fallback when broker omits entryType: count non-entry deals with non-zero position close groups.
    if (closedIds.size === 0 && deals.length) {
      for (const d of deals) {
        if ((d.type === "DEAL_TYPE_BUY" || d.type === "DEAL_TYPE_SELL") && d.entryType !== "DEAL_ENTRY_IN" && d.positionId) closedIds.add(String(d.positionId));
      }
    }
    closedToday = closedIds.size;
    if (closedIds.size > 0) {
      let wins = 0;
      for (const id of closedIds) if ((byPos.get(id) || 0) > 0) wins += 1;
      winRate = Math.round((wins / closedIds.size) * 100);
    }
    realizedToday = Number(realizedToday.toFixed(2));
  }

  return {
    computedAt: new Date().toISOString(),
    preview: !tickwireConfigured(),
    broker: {
      configured: Boolean(tickwireConfig().accountId),
      connected: ver?.connected ?? null,
      verified: Boolean(ver?.ok),
      isDemo: ver?.isDemo ?? null,
      login: info?.login != null ? String(info.login) : null,
      server: info?.server || tickwireConfig().expectedServer || null,
      brokerName: info?.broker || null,
      problems: ver?.reasons || (ver ? [] : ["Broker status check delayed"]),
    },
    figures: info ? {
      currency: info.currency, balance: info.balance, equity: info.equity,
      margin: info.margin, freeMargin: info.freeMargin, leverage: info.leverage,
    } : null,
    stats: {
      floatingProfit: Number(floatingNet.toFixed(2)),
      realizedToday,
      todayNetProfit: realizedToday != null ? Number((realizedToday + floatingNet).toFixed(2)) : null,
      closedToday, winRate, openCount: countedPositions.length,
      dealsAvailable: deals !== null,
    },
    market,
    positions,
    bot: publicBot(),
  };
}

route.get("/state", async (c) => {
  try {
    const snap = await cachedLoad("desk:snapshot", 2_500, buildSnapshot, { timeoutMs: 11_000, staleForMs: 120_000, swr: true });
    return c.json(snap);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Desk data unavailable.", code: "STATE_UNAVAILABLE" }, 503);
  }
});

route.post("/bot/start", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { symbols?: unknown; useAi?: unknown; target?: unknown };
  const rawSymbols = Array.isArray(b.symbols) ? b.symbols : ["XAUUSD", "BTCUSD"];
  const allowed: readonly string[] = EAGLE_ROBOT_BASES;
  const symbols = [...new Set(rawSymbols.map((x) => String(x).toUpperCase()))].filter((x): x is TickwireBase => allowed.includes(x));
  const r = await startBot(symbols, b.useAi === true, Number(b.target) || 0);
  invalidateCache("desk:");
  if (!r.ok) return c.json({ error: r.error, bot: publicBot() }, 422);
  return c.json(publicBot());
});

route.post("/bot/stop", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { reason?: string };
  await stopBot(typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 140) : undefined);
  invalidateCache("desk:");
  return c.json(publicBot());
});

route.post("/bot/reset", async (c) => {
  const r = await resetSession();
  invalidateCache("desk:snapshot");
  return c.json(r);
});

route.post("/bot/target", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { target?: number };
  const target = Number(b.target);
  if (!Number.isFinite(target) || target < 0) return c.json({ error: "Target must be a non-negative number." }, 400);
  const out = await updateBotTarget(target);
  invalidateCache("desk:");
  return c.json(out);
});

const closeSchema = z.object({ positionId: z.string().min(1).max(64), idempotencyKey: z.string().min(8).max(80) });
route.post("/positions/close", async (c) => {
  const p = closeSchema.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: "positionId and idempotencyKey required." }, 400);
  const r = await closeTickwirePosition(p.data.positionId, p.data.idempotencyKey);
  invalidateCache("tw:positions");
  invalidateCache("desk:");
  return c.json(r, r.ok ? 200 : 422);
});

/** Historical Eagle Way simulation on real broker candles (never synthetic marketing numbers). */
route.post("/backtest", async (c) => {
  if (!tickwireConfigured()) return c.json({ error: "Broker bridge is not configured on this server. Deploy with Tickwire keys to run a broker-history backtest." }, 503);
  const b = await c.req.json().catch(() => ({})) as { symbol?: string };
  const base = String(b.symbol || "XAUUSD").toUpperCase() as (typeof EAGLE_ROBOT_BASES)[number];
  if (!(EAGLE_ROBOT_BASES as readonly string[]).includes(base)) return c.json({ error: "symbol must be XAUUSD, BTCUSD or USDJPY." }, 400);
  try {
    const m = await getMarketCached(base, 3_000);
    if (!m.symbol || !m.spec) return c.json({ error: m.error || `No symbol spec for ${base}.` }, 422);
    const [m1, m5, m15, h1, h4, d1] = await Promise.all([
      getClosedCandles(m.symbol, "1m", 1000), getClosedCandles(m.symbol, "5m", 300),
      getClosedCandles(m.symbol, "15m", 200), getClosedCandles(m.symbol, "1h", 240),
      getClosedCandles(m.symbol, "4h", 200), getClosedCandles(m.symbol, "1d", 150),
    ]);
    const s = await safeSettings();
    const spec = await getSpecCached(m.symbol);
    const price = m.quote ? Number(m.quote.ask) : 0;
    const perUnit = m.tickValue && spec.tickSize > 0 ? m.tickValue / spec.tickSize : null;
    const sim = runEagleScalpBacktest({
      m1, m5, m15, h1, h4, d1, point: spec.point, digits: spec.digits,
      spreadPrice: m.quote ? Math.max(0, Number(m.quote.ask) - Number(m.quote.bid)) : 0.2,
      tickValuePerPricePerUnit: perUnit, lotSize: Math.min(Number(s.lotSize) || 0.01, 0.01),
      tpStopMult: Number(s.tpStopMult) || 1.5, timeExitMinutes: Math.min(Number(s.timeExitMinutes) || 15, 30),
      maxHoldMinutes: 40, commissionPerLot: 0,
    });
    const netPoints = sim.trades.reduce((acc, t) => acc + t.netPoints, 0);
    return c.json({
      symbol: m.symbol, base, candlesUsed: { m1: m1.length, m5: m5.length, h1: h1.length, d1: d1.length },
      lotSize: Math.min(Number(s.lotSize) || 0.01, 0.01), tradesCount: sim.trades.length, wins: sim.wins,
      winRatePct: sim.winRatePct, netPoints: Number(netPoints.toFixed(spec.digits)), estimatedNetCurrency: sim.netCurrency,
      currency: null, from: m1[0] ? new Date(m1[0].timeMs).toISOString() : null,
      to: m1.length ? new Date(m1[m1.length - 1].timeMs).toISOString() : null,
      trades: sim.trades.slice(-20).map((t) => ({ ...t, time: new Date(t.exitTimeMs).toISOString() })),
      note: "Deterministic simulation on closed broker candles (SL-first on ambiguous bars, spread deducted, no lookahead). Historical results never guarantee live profit.",
      refPrice: price,
    });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Backtest failed." }, 502);
  }
});

export const deskRoutes = route;
