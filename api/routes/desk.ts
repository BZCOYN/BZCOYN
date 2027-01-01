import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  checkRate, clientIp, clearDeskSession, deskSessionToken, isDeskAuthorized,
  issueDeskSession, verifyDeskAccessCode,
} from "../bzcoyn/auth";
import { baseOfBrokerSymbol, tickwireConfig, configDiagnostics } from "../bzcoyn/tickwire";
import {
  closeTickwirePosition, getMarketCached, getPositionsCached, getTodayDealsCached, verifyDemoAccountCached,
  placeTickwirePendingOrder, twTradeLimited,
} from "../bzcoyn/tickwireTrading";
import { publicBot, startBot, stopBot, updateBotTarget, resetSession, getSession } from "../bzcoyn/tickwireBot";
import { cachedLoad, invalidateCache } from "../bzcoyn/cache";
import type { TickwireBase } from "../bzcoyn/tickwire";

const route = new Hono();
const failCounts = new Map<string, { n: number; first: number }>();

route.get("/session", (c) => {
  if (isDeskAuthorized(c)) {
    const existing = deskSessionToken(c);
    if (existing) return c.json({ authenticated: true, token: existing.token, expiresAt: new Date(existing.exp).toISOString() });
    const issued = issueDeskSession(c);
    return c.json({ authenticated: true, ...issued });
  }
  return c.json({ authenticated: false });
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
  base: "XAUUSD" | "BTCUSD"; symbol: string | null;
  quote: { bid: string; ask: string; spread: number | null; digits: number | null; stale: boolean; marketOpen: boolean; ageMs: number | null } | null;
};

async function buildSnapshot() {
  const cfgDiag = configDiagnostics();
  const [verR, posR, xauR, btcR, dealsR] = await Promise.allSettled([
    verifyDemoAccountCached(10_000),
    getPositionsCached(800),
    getMarketCached("XAUUSD", 2_500),
    getMarketCached("BTCUSD", 2_500),
    getTodayDealsCached(20_000),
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

  const mkMarket = (base: "XAUUSD" | "BTCUSD", r: PromiseSettledResult<Awaited<ReturnType<typeof getMarketCached>>>): MarketRow => {
    const m = r.status === "fulfilled" ? r.value : null;
    const q = m?.quote || null;
    return {
      base, symbol: m?.symbol || null,
      quote: q ? { bid: q.bid ?? "", ask: q.ask ?? "", spread: q.spread ?? null, digits: q.digits ?? null, stale: Boolean(q.stale), marketOpen: q.marketOpen !== false, ageMs: q.ageMs ?? null } : null,
    };
  };
  const market: MarketRow[] = [mkMarket("XAUUSD", xauR), mkMarket("BTCUSD", btcR)];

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
  const countedPositions = session
    ? positions.filter((p) => {
        const t = Date.parse(p.openedAt || "");
        return Number.isFinite(t) && Number.isFinite(startMs) && t >= startMs;
      })
    : positions;
  const floatingNet = positions.reduce((s, p) => s + p.netProfit, 0);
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
    broker: {
      configured: Boolean(tickwireConfig().accountId),
      connected: ver?.connected ?? null,
      verified: Boolean(ver?.ok),
      isDemo: ver?.isDemo ?? null,
      login: info?.login != null ? String(info.login) : null,
      server: info?.server || tickwireConfig().expectedServer || null,
      brokerName: info?.broker || null,
      problems: [...new Set([...(ver?.reasons || (ver ? [] : ["Broker status check delayed"])), ...cfgDiag.errors])],
      warnings: cfgDiag.warnings,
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
    const snap = await cachedLoad(`desk:snapshot:${tickwireConfig().accountId}`, 800, buildSnapshot, { timeoutMs: 8_000, staleForMs: 15_000, swr: true });
    return c.json(snap);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Desk data unavailable.", code: "STATE_UNAVAILABLE" }, 503);
  }
});

route.post("/bot/start", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { symbols?: unknown; useAi?: unknown; target?: unknown; mode?: unknown; lotSize?: unknown; orders?: unknown; basket?: unknown; overall?: unknown };
  const rawSymbols = Array.isArray(b.symbols) ? b.symbols : [];
  const symbols = [...new Set(rawSymbols.map((x) => String(x).toUpperCase()))].filter((x): x is TickwireBase => x === "XAUUSD" || x === "BTCUSD");
  const r = await startBot(symbols, b.useAi === true, Number(b.target) || 0, b.mode === "hft" ? "hft" : "scalp", b.lotSize, b.orders, b.basket, b.overall);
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

const scanSchema = z.object({
  mode: z.enum(["screenshot", "live"]).optional().default("screenshot"),
  pair: z.string().optional(),
  style: z.enum(["scalping", "day", "swing"]).optional().default("scalping"),
  images: z.array(z.object({ name: z.string(), data: z.string() })).max(10).optional(),
  lot: z.string().optional(),
  orders: z.string().optional(),
});

route.post("/ai/scan", async (c) => {
  const p = scanSchema.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: "Invalid scan request." }, 400);
  if (!process.env.XAI_API_KEY) return c.json({ error: "Grok API key not configured on server." }, 503);

  const style = p.data.style || "scalping";
  const styleHint =
    style === "scalping"
      ? "Style: SCALPING. Prefer tight, quick setups on lower timeframes (M1–M15). Small targets, fast entries."
      : style === "day"
      ? "Style: DAY TRADING. Prefer intraday setups (M15–H1). Moves that can play out within the session."
      : "Style: SWING. Prefer larger setups (H1–Daily). Moves that can last hours to days.";

  let liveContext = "";
  if (p.data.mode === "live") {
    const base = (p.data.pair || "XAUUSD").toUpperCase();
    if (base === "XAUUSD" || base === "BTCUSD") {
      try {
        const m = await getMarketCached(base as TickwireBase, 2_000);
        const q = m?.quote;
        if (q && q.bid && q.ask) {
          liveContext = `\nLive market data for ${base}: Bid ${q.bid}, Ask ${q.ask}, Spread ${q.spread ?? "n/a"} points. Market open: ${q.marketOpen}. Compare this live price to the levels on any uploaded charts. If the live price has already moved significantly past the chart levels, the screenshots are stale.`;
        } else {
          liveContext = `\nLive quote for ${base} is currently unavailable.`;
        }
      } catch {
        liveContext = `\nCould not fetch live quote for ${base}.`;
      }
    } else {
      liveContext = `\nLive quotes only available for XAUUSD/BTCUSD on the connected account. Using screenshots if provided.`;
    }
  }

  const content: any[] = [
    {
      type: "text",
      text: [
        "You are a multi-strategy chart scanner. You MUST combine strategies from ALL the playbooks, not rely on only one.",
        "PRIORITY strategies (strongest): Alchemist 2.00, Alchemist MSNR, Fibonacci Alchemist, Candle Range Theory, CarlFx BluePrint, Eagle Way, Giant Killer, One Pattern One Million, Structure First, WCFX SnD Basics, PRICE ORDER DELIVERY, AlphaFX Price Action, ISC MSNR.",
        "Also combine: ICT/SMC (structure, OTE, liquidity sweeps, order blocks, FVG/IFVG, SMT), AMD, Fibo+AMD, Measured Move, Open Failure Wave, Break and Retest, Momentum, Vertex, Liquidity playbooks, Market Structure, Engulfing, Higher Timeframe bias.",
        "Look for confluence across multiple strategies. Prefer a setup when 2 or more strategies line up. Only say Skip if truly nothing aligns.",
        p.data.mode === "live"
          ? "Analyze the current market. Use live price data if given, and any uploaded chart screenshots together."
          : "Analyze the uploaded chart screenshot(s). They may be different timeframes (Daily, H1, M30, M15, M5, M1). Read all of them together.",
        styleHint,
        "IMPORTANT rules:",
        "1. If live price is provided and it has already moved well past the levels shown on the charts (e.g. more than a normal stop distance away), the screenshots are outdated. Do NOT say Buy now or Sell now. Instead set action to 'Skip' or 'Wait for retest' and in the note say the charts look stale and the user should upload fresh screenshots.",
        "2. Never contradict yourself. If action is 'Sell now' or 'Buy now', do not also say 'watch for confirmation' or 'wait for close'. The action must match the note and followUp.",
        "3. If the setup needs more confirmation, use 'Wait for retest' or 'Place buy limit' / 'Place sell limit', not 'Sell now' / 'Buy now'.",
        "4. Give concrete entry/SL/TP levels when the setup is still valid.",
        "Keep the response short. No long explanations.",
        "In 'strategies' field, briefly say which strategies combined and which did not.",
        "Return JSON only: {\"pair\":\"detected pair name\",\"action\":\"Buy now / Sell now / Wait for retest / Place buy limit / Place sell limit / Skip\",\"entry\":\"zone or price\",\"sl\":\"price\",\"tp\":\"prices\",\"strategies\":\"which strategies lined up together and which did not\",\"note\":\"one short line\",\"followUp\":\"optional short line about recheck level or request for fresh charts\"}",
        "Auto-detect pair if visible.",
        p.data.pair ? `User-specified pair: ${p.data.pair}` : "",
        liveContext,
      ].filter(Boolean).join("\n"),
    },
  ];

  if (p.data.images && p.data.images.length) {
    for (const img of p.data.images) {
      content.push({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${img.data}` },
      });
    }
  }

  try {
    const modelId = process.env.XAI_MODEL || "grok-4";
    const res = await fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.XAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: "user", content }],
        max_tokens: 600,
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(35_000),
    });

    if (!res.ok) {
      const err = await res.text();
      return c.json({ error: `Grok vision failed: ${err.slice(0, 200)}` }, 502);
    }

    const json = await res.json() as any;
    const text = json.choices?.[0]?.message?.content || "";
    const start = text.indexOf("{"), end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return c.json({ error: "AI returned no structured result." }, 502);
    const parsed = JSON.parse(text.slice(start, end + 1));

    return c.json({
      pair: parsed.pair || p.data.pair || "Unknown",
      action: parsed.action || "Skip",
      entry: parsed.entry || "—",
      sl: parsed.sl || "—",
      tp: parsed.tp || "—",
      strategies: parsed.strategies || "No clear combination",
      note: parsed.note || "",
      followUp: parsed.followUp || "",
    });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Scan failed" }, 502);
  }
});

const executeSchema = z.object({
  pair: z.string(),
  action: z.string(),
  entry: z.string(),
  sl: z.string(),
  tp: z.string(),
  lot: z.string().optional(),
  orders: z.string().optional(),
});

route.post("/ai/execute", async (c) => {
  const p = executeSchema.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: "Invalid execute request." }, 400);

  const base = p.data.pair.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const allowed = base === "XAUUSD" || base === "BTCUSD" || base.includes("XAU") || base.includes("BTC");
  if (!allowed) {
    return c.json({ error: `Execution only available for XAUUSD and BTCUSD on the connected account. Pair "${p.data.pair}" cannot be traded from the scanner yet.` }, 422);
  }

  const side = /sell/i.test(p.data.action) ? "sell" : "buy";
  const isLimit = /limit/i.test(p.data.action);
  const isMarket = /now/i.test(p.data.action) && !isLimit;

  const entry = parseFloat(p.data.entry.replace(/[^0-9.]/g, "")) || 0;
  const sl = parseFloat(p.data.sl.replace(/[^0-9.]/g, "")) || 0;
  const tp = parseFloat(p.data.tp.replace(/[^0-9.]/g, "")) || 0;
  const volume = p.data.lot || "0.01";
  const orders = Math.max(1, Math.min(20, parseInt(p.data.orders || "1", 10) || 1));

  if (!sl) return c.json({ error: "Stop loss is required to place the order." }, 400);

  try {
    const results = [];
    for (let i = 0; i < orders; i++) {
      const key = `scan-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`;
      if (isLimit && entry > 0) {
        const r = await placeTickwirePendingOrder({
          base: base.includes("BTC") ? "BTCUSD" : "XAUUSD",
          side,
          volume,
          openPrice: entry,
          stopLoss: sl,
          idempotencyKey: key,
          comment: "Coyn Booster V1.0",
        });
        results.push(r);
      } else if (isMarket) {
        const r = await twTradeLimited(
          {
            actionType: side === "buy" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL",
            symbol: base.includes("BTC") ? "BTCUSD" : "XAUUSD",
            volume: Number(volume),
            stopLoss: sl,
            takeProfit: tp || undefined,
            comment: "Coyn Booster V1.0",
          },
          key,
          "Scanner market entry",
        );
        results.push(r);
      } else {
        return c.json({ error: `Action "${p.data.action}" is not an executable order type.` }, 422);
      }
    }

    const ok = results.filter((r) => r.ok).length;
    invalidateCache("desk:");
    return c.json({
      ok: ok > 0,
      placed: ok,
      total: results.length,
      message: ok > 0 ? `Placed ${ok} of ${results.length} order(s).` : (results[0]?.message || "Order not placed."),
    });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Execute failed" }, 502);
  }
});


async function fetchYahooBars(symbol: string, from: string, to: string) {
  const start = Math.floor(Date.parse(from) / 1000);
  const end = Math.floor(Date.parse(to) / 1000);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${start}&period2=${end}&interval=1d`;
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error(`Market data failed (${r.status})`);
  const json = await r.json() as { chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ open?: number[]; high?: number[]; low?: number[]; close?: number[] }> } }> } };
  const res = json.chart?.result?.[0];
  const ts = res?.timestamp || [];
  const q = res?.indicators?.quote?.[0] || {};
  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    const open = q.open?.[i], high = q.high?.[i], low = q.low?.[i], close = q.close?.[i];
    if (![open, high, low, close].every((n) => typeof n === "number" && Number.isFinite(n))) continue;
    bars.push({ timeMs: ts[i] * 1000, open, high, low, close, volume: 0 });
  }
  return bars;
}

async function fetchBrokerBars(pair: "XAUUSD" | "BTCUSD", tf: "1m" | "5m" | "15m" | "1h", limit: number) {
  const { tickwireConfig, tw } = await import("../bzcoyn/tickwire");
  const cfg = tickwireConfig();
  if (!cfg.accountId || !cfg.apiKey) return null;
  const rows = await tw.candles(cfg.accountId, pair, tf, limit, 8_000).catch(() => null);
  if (!rows?.length) return null;
  return rows.map((c) => ({ timeMs: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close, volume: 0 }))
    .filter((b) => Number.isFinite(b.timeMs))
    .sort((a, b) => a.timeMs - b.timeMs);
}

function yearlyFromTrades(trades: Array<{ exitTime: number; net: number }>, startEquity: number) {
  const byYear = new Map<number, { trades: number; net: number }>();
  for (const tr of trades) {
    const y = new Date(tr.exitTime).getUTCFullYear();
    const cur = byYear.get(y) || { trades: 0, net: 0 };
    cur.trades += 1;
    cur.net += tr.net;
    byYear.set(y, cur);
  }
  let equity = startEquity;
  return [...byYear.entries()].sort((a, b) => a[0] - b[0]).map(([year, v]) => {
    equity += v.net;
    return { year, trades: v.trades, net: Number(v.net.toFixed(2)), equity: Number(equity.toFixed(2)) };
  });
}

route.post("/backtest", async (c) => {
  const body = await c.req.json().catch(() => ({})) as { from?: string; to?: string; strategy?: string; pair?: string; period?: string };
  const { runBacktest } = await import("../bzcoyn/desk/backtest");
  const pair = body.pair === "BTCUSD" ? "BTCUSD" : "XAUUSD";
  const period = body.period || "full";
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  let fromDate = body.from || "2018-01-01";
  let toDate = body.to || today;
  if (period === "today") fromDate = today;
  if (period === "week") fromDate = new Date(now.getTime() - 7 * 86400_000).toISOString().slice(0, 10);
  if (period === "month") fromDate = new Date(now.getTime() - 30 * 86400_000).toISOString().slice(0, 10);
  if (period === "full") fromDate = "2018-01-01";

  let bars;
  let source = "public daily";
  const short = period === "today" || period === "week" || period === "month";
  if (short) {
    const tf = period === "today" ? "1m" : period === "week" ? "15m" : "1h";
    const limit = period === "today" ? 500 : 1000;
    const broker = await fetchBrokerBars(pair, tf, limit);
    if (broker && broker.length >= 20) {
      bars = broker;
      source = `your broker (${tf})`;
    }
  }
  if (!bars) {
    const yahoo = pair === "BTCUSD" ? "BTC-USD" : "GC=F";
    bars = await fetchYahooBars(yahoo, fromDate, toDate);
    source = "public daily (broker has no long history)";
  }
  if (!bars || bars.length < 20) return c.json({ error: `Only ${bars?.length || 0} bars. Not enough to score.` }, 400);

  const strategies = [
    {
      id: "breakout",
      name: "Breakout",
      onBar(b: Array<{ high: number; low: number; close: number }>, i: number) {
        const n = 10;
        if (i < n) return { side: null, stopLoss: null, takeProfit: null, reason: "warmup" };
        const win = b.slice(i - n, i);
        const hi = Math.max(...win.map((x) => x.high));
        const lo = Math.min(...win.map((x) => x.low));
        const px = b[i].close;
        const risk = Math.max(px - lo, hi - px, px * 0.003);
        if (px > hi) return { side: "buy" as const, stopLoss: px - risk, takeProfit: px + risk * 1.5, reason: "break" };
        if (px < lo) return { side: "sell" as const, stopLoss: px + risk, takeProfit: px - risk * 1.5, reason: "break" };
        return { side: null, stopLoss: null, takeProfit: null, reason: "inside" };
      },
    },
    {
      id: "smc",
      name: "SMC sweep",
      onBar(b: Array<{ high: number; low: number; close: number }>, i: number) {
        if (i < 12) return { side: null, stopLoss: null, takeProfit: null, reason: "warmup" };
        const look = b.slice(i - 10, i - 1);
        const last = b[i];
        const hi = Math.max(...look.map((x) => x.high));
        const lo = Math.min(...look.map((x) => x.low));
        const risk = Math.max(last.high - last.low, last.close * 0.002);
        if (last.low < lo && last.close > lo) return { side: "buy" as const, stopLoss: last.low - risk * 0.3, takeProfit: last.close + risk * 1.5, reason: "sweep" };
        if (last.high > hi && last.close < hi) return { side: "sell" as const, stopLoss: last.high + risk * 0.3, takeProfit: last.close - risk * 1.5, reason: "sweep" };
        return { side: null, stopLoss: null, takeProfit: null, reason: "none" };
      },
    },
    {
      id: "ema",
      name: "EMA cross",
      onBar(b: Array<{ close: number }>, i: number) {
        if (i < 25) return { side: null, stopLoss: null, takeProfit: null, reason: "warmup" };
        const closes = b.map((x) => x.close);
        let e9 = closes[0], e21 = closes[0];
        for (let k = 1; k <= i; k++) { e9 = closes[k] * 0.2 + e9 * 0.8; e21 = closes[k] * 0.0909 + e21 * 0.9091; }
        const px = b[i].close;
        const risk = px * 0.004;
        if (e9 > e21) return { side: "buy" as const, stopLoss: px - risk, takeProfit: px + risk * 1.5, reason: "up" };
        if (e9 < e21) return { side: "sell" as const, stopLoss: px + risk, takeProfit: px - risk * 1.5, reason: "down" };
        return { side: null, stopLoss: null, takeProfit: null, reason: "flat" };
      },
    },
  ];
  const chosen = body.strategy && body.strategy !== "all" ? strategies.filter((s) => s.id === body.strategy) : strategies;
  const START = 10_000;
  const results = chosen.map((s) => {
    const run = runBacktest(bars, s, undefined, START);
    const yearly = yearlyFromTrades(run.trades, START);
    const wins = run.trades.filter((t) => t.net > 0).length;
    return {
      id: s.id,
      name: s.name,
      trades: run.trades.length,
      winRate: run.trades.length ? wins / run.trades.length : 0,
      net: Number(run.metrics.net.toFixed(2)),
      ending: Number((START + run.metrics.net).toFixed(2)),
      yearly,
    };
  }).sort((a, b) => b.net - a.net);
  const best = results[0] || null;
  return c.json({
    bars: bars.length,
    source,
    pair,
    period,
    from: fromDate,
    to: toDate,
    startEquity: START,
    best: best ? { name: best.name, winRate: best.winRate, net: best.net, ending: best.ending } : null,
    results,
  });
});

export const deskRoutes = route;

