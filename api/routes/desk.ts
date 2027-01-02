import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  checkRate, clientIp, clearDeskSession, deskSessionToken, isDeskAuthorized,
  issueDeskSession, verifyDeskAccessCode,
} from "../bzcoyn/auth";
import { baseOfBrokerSymbol, tickwireConfig, tickwireConfigured, configDiagnostics } from "../bzcoyn/tickwire";
import { fiveSocketConfig, fiveSocketConfigured, fsBalance, fsPositions, type FsPosition } from "../bzcoyn/fivesocket";
import {
  closeTickwirePosition, getMarketCached, getPositionsCached, getTodayDealsCached, verifyDemoAccountCached,
  placeTickwirePendingOrder, twTradeLimited,
} from "../bzcoyn/tickwireTrading";
import { publicBot, startBot, stopBot, updateBotTarget, resetSession, getSession, breakEvenAll, emergencyShutdown, positionStrategy, positionGrade, updateDeskLimits, closeAllDeskPositions, allowDeskSignal, denyDeskSignal } from "../bzcoyn/tickwireBot";
import { cachedLoad, invalidateCache } from "../bzcoyn/cache";
import { deskAnalysisCached, emptyDeskAnalysis } from "../bzcoyn/deskAnalysis";
import { deskChartPayload, deskChartQuote } from "../bzcoyn/coynChart";
import { decisionForPosition, publicDecision } from "../bzcoyn/coynDecision";
import type { TickwireBase } from "../bzcoyn/tickwire";

const route = new Hono();
const failCounts = new Map<string, { n: number; first: number }>();

route.get("/session", (c) => {
  // Access code paused for testing. Desk opens on its own.
  const existing = deskSessionToken(c);
  if (existing) return c.json({ authenticated: true, token: existing.token, expiresAt: new Date(existing.exp).toISOString() });
  const issued = issueDeskSession(c);
  return c.json({ authenticated: true, ...issued });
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
  // Access code paused. Rate limit only.
  if (!checkRate(`desk-api:${clientIp(c)}`, 240, 60_000).ok) return c.json({ error: "Too many requests, slowing down.", code: "RATE_LIMIT" }, 429);
  return next();
};
route.use("/*", guard);

type PositionRow = {
  id: string; symbol: string; base: string; side: "buy" | "sell"; volume: number;
  openPrice: number; currentPrice: number | null; profit: number; netProfit: number;
  stopLoss: number | null; takeProfit: number | null; openedAt: string; comment?: string | null;
  decision?: Record<string, unknown> | null;
};
type MarketRow = {
  base: "XAUUSD" | "BTCUSD"; symbol: string | null;
  quote: { bid: string; ask: string; spread: number | null; digits: number | null; stale: boolean; marketOpen: boolean; ageMs: number | null } | null;
};

async function buildFiveSocketSnapshot() {
  const c = fiveSocketConfig();
  const [balR, posR] = await Promise.allSettled([fsBalance(), fsPositions()]);
  const bal = balR.status === "fulfilled" ? balR.value : null;
  const positionsRaw: FsPosition[] = posR.status === "fulfilled" ? (posR.value.positions || []) : [];
  const positions = positionsRaw.map((p) => {
    const profit = Number(p.profit) || 0;
    const netProfit = profit + (Number(p.swap) || 0) + (Number(p.commission) || 0);
    return {
      id: String(p.id), symbol: p.symbol, base: p.symbol.replace(/[^A-Za-z0-9]/g, "").toUpperCase(),
      side: p.side, volume: Number(p.volume), openPrice: Number(p.openPrice),
      currentPrice: p.currentPrice == null ? null : Number(p.currentPrice),
      profit, netProfit: Number(netProfit.toFixed(2)),
      stopLoss: p.stopLoss == null ? null : Number(p.stopLoss),
      takeProfit: p.takeProfit == null ? null : Number(p.takeProfit),
      openedAt: p.openedAt,
    };
  });
  const floatingNet = positions.reduce((s, p) => s + p.netProfit, 0);
  const problems: string[] = [];
  if (!bal) problems.push(balR.status === "rejected" ? String(balR.reason instanceof Error ? balR.reason.message : balR.reason) : "FiveSocket balance unavailable.");
  return {
    computedAt: new Date().toISOString(),
    broker: {
      configured: true,
      connected: Boolean(bal),
      verified: Boolean(bal),
      isDemo: (bal?.server || c.expectedServer || "").toLowerCase().includes("demo"),
      login: bal?.login || c.expectedLogin || null,
      server: bal?.server || c.expectedServer || null,
      brokerName: bal?.company || "FiveSocket",
      problems,
      warnings: [],
    },
    figures: bal ? {
      currency: bal.currency, balance: Number(bal.balance), equity: Number(bal.equity),
      margin: Number(bal.margin), freeMargin: Number(bal.marginFree), leverage: Number(bal.leverage),
    } : null,
    stats: {
      floatingProfit: Number(floatingNet.toFixed(2)),
      realizedToday: null, todayNetProfit: null, closedToday: null, winRate: null,
      openCount: positions.length, dealsAvailable: false,
    },
    market: [],
    analysis: emptyDeskAnalysis(),
    positions,
    bot: publicBot(),
  };
}

async function buildSnapshot() {
  if (fiveSocketConfigured()) return buildFiveSocketSnapshot();
  const cfgDiag = configDiagnostics();
  const [verR, posR, dealsR, analysisR] = await Promise.allSettled([
    verifyDemoAccountCached(800),
    getPositionsCached(400),
    getTodayDealsCached(20_000),
    deskAnalysisCached(),
  ]);
  const ver = verR.status === "fulfilled" ? verR.value : null;
  const info = ver?.info || null;
  const positionsRaw = posR.status === "fulfilled" ? posR.value : [];
  const managed = positionsRaw;

  const positions: PositionRow[] = managed.map((p) => {
    const base = baseOfBrokerSymbol(p.symbol) || p.symbol;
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
      strategy: positionStrategy(String(p.id)),
      grade: positionGrade(String(p.id), p.comment),
      comment: p.comment || null,
      decision: publicDecision(decisionForPosition(String(p.id))),
    };
  });

  const market: MarketRow[] = [];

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
      configured: tickwireConfigured(),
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
    analysis: analysisR.status === "fulfilled" ? analysisR.value : emptyDeskAnalysis(),
    positions,
    bot: publicBot(),
  };
}

route.get("/chart", async (c) => {
  const pair = String(c.req.query("pair") || "FXVOL20");
  const tf = String(c.req.query("tf") || "5m");
  const payload = await deskChartPayload(pair, tf);
  return c.json(payload);
});

route.get("/chart/quote", async (c) => {
  const pair = String(c.req.query("pair") || "FXVOL20");
  const tf = String(c.req.query("tf") || "5m");
  return c.json(await deskChartQuote(pair, tf));
});

route.get("/state", async (c) => {
  try {
    const useFs = fiveSocketConfigured();
    const snap = await cachedLoad(
      `desk:snapshot:${useFs ? fiveSocketConfig().accountId : tickwireConfig().accountId}`,
      useFs ? 20_000 : 400,
      buildSnapshot,
      { timeoutMs: 12_000, staleForMs: useFs ? 60_000 : 15_000, swr: true },
    );
    return c.json(snap);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Desk data unavailable.", code: "STATE_UNAVAILABLE" }, 503);
  }
});

route.post("/bot/start", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { symbols?: unknown; useAi?: unknown; target?: unknown; mode?: unknown; lotSize?: unknown; autoLot?: unknown; orders?: unknown; basket?: unknown; overall?: unknown; pairStrategies?: unknown; maxOpenLots?: unknown; maxMarginUsagePct?: unknown; maxDailyLossPct?: unknown; liveEnabled?: unknown; multiOrder?: unknown; gradeOrders?: unknown };
  const rawSymbols = Array.isArray(b.symbols) ? b.symbols : [];
  const allowed = ["FXVOL20", "FXVOL60", "FLIPX4", "FLIPX5"] as const;
  const symbols = [...new Set(rawSymbols.map((x) => String(x).toUpperCase().replace(/[^A-Z0-9]/g, "")))].filter((x): x is TickwireBase => (allowed as readonly string[]).includes(x));
  if (!symbols.length) symbols.push(...["FXVOL20", "FXVOL60", "FLIPX4", "FLIPX5"] as TickwireBase[]);
  const r = await startBot(symbols, b.useAi === true, Number(b.target) || 0, b.mode === "hft" ? "hft" : "scalp", b.lotSize, b.autoLot === true, b.orders, b.basket, b.overall, { pairStrategies: b.pairStrategies, maxOpenLots: b.maxOpenLots, maxMarginUsagePct: 0, maxDailyLossPct: b.maxDailyLossPct, liveEnabled: false, multiOrder: false, gradeOrders: b.gradeOrders });
  invalidateCache("desk:");
  if (!r.ok) return c.json({ error: r.error, bot: publicBot() }, 422);
  return c.json(publicBot());
});

route.post("/bot/emergency", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { confirm?: unknown; closePositions?: unknown };
  if (b.confirm !== "EMERGENCY" && b.confirm !== "ACCEPT") return c.json({ error: "Accept emergency shutdown to continue." }, 400);
  const r = await emergencyShutdown(b.closePositions === true);
  invalidateCache("desk:");
  return c.json(r);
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

route.post("/bot/limits", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { dailyLossAmount?: unknown; profitTarget?: unknown; equity?: unknown; maxSymbols?: unknown };
  const dailyLossAmount = Number(b.dailyLossAmount);
  const profitTarget = Number(b.profitTarget);
  const equity = Number(b.equity);
  if (!Number.isFinite(dailyLossAmount) || dailyLossAmount < 0 || !Number.isFinite(profitTarget) || profitTarget < 0) {
    return c.json({ error: "Daily loss and profit target must be zero or more." }, 400);
  }
  const out = await updateDeskLimits(dailyLossAmount, profitTarget, Number.isFinite(equity) ? equity : 0, b.maxSymbols);
  invalidateCache("desk:");
  return c.json(out);
});

route.post("/bot/signal", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { base?: unknown; action?: unknown };
  const base = String(b.base || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!["FXVOL20", "FXVOL60", "FLIPX4", "FLIPX5"].includes(base)) return c.json({ error: "Unknown pair." }, 400);
  if (b.action === "deny") {
    const out = denyDeskSignal(base);
    invalidateCache("desk:");
    return c.json(out);
  }
  if (b.action !== "allow") return c.json({ error: "Use allow or deny." }, 400);
  const out = await allowDeskSignal(base);
  invalidateCache("tw:positions");
  invalidateCache("tw:verify");
  invalidateCache("desk:");
  return c.json(out, out.ok ? 200 : 422);
});

const closeSchema = z.object({ positionId: z.string().min(1).max(64), idempotencyKey: z.string().min(8).max(80) });
route.post("/positions/breakeven", async (c) => {
  try {
    const r = await breakEvenAll();
    invalidateCache("desk:");
    return c.json(r);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Break even failed." }, 422);
  }
});

route.post("/positions/close", async (c) => {
  const p = closeSchema.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: "positionId and idempotencyKey required." }, 400);
  const r = await closeTickwirePosition(p.data.positionId, p.data.idempotencyKey);
  invalidateCache("tw:positions");
  invalidateCache("tw:verify");
  invalidateCache("desk:");
  return c.json(r, r.ok ? 200 : 422);
});

route.post("/positions/close-all", async (c) => {
  const r = await closeAllDeskPositions();
  invalidateCache("tw:positions");
  invalidateCache("tw:verify");
  invalidateCache("desk:");
  if (r.failed > 0) return c.json({ ...r, error: "Some trades did not close." }, 422);
  return c.json(r);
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


async function fetchYahoo(symbol: string, interval: string, range: string) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error(`Market data failed (${r.status})`);
  const json = await r.json() as { chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ open?: number[]; high?: number[]; low?: number[]; close?: number[] }> } }> } };
  const res = json.chart?.result?.[0];
  const ts = res?.timestamp || [];
  const q = res?.indicators?.quote?.[0] || {};
  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    const open = q.open?.[i], high = q.high?.[i], low = q.low?.[i], close = q.close?.[i];
    if (typeof open !== "number" || typeof high !== "number" || typeof low !== "number" || typeof close !== "number") continue;
    if (![open, high, low, close].every((n) => Number.isFinite(n))) continue;
    bars.push({ timeMs: ts[i] * 1000, open, high, low, close });
  }
  return bars;
}

type Bar = { timeMs: number; open: number; high: number; low: number; close: number };
type Sig = { side: "buy" | "sell"; sl: number; tp: number } | null;

function runScalp(bars: Bar[], signal: (b: Bar[], i: number) => Sig, start = 100) {
  const trades: Array<{ exitTime: number; net: number; win: boolean }> = [];
  const equity: number[] = [start];
  let cash = start;
  let open: { side: "buy" | "sell"; entry: number; sl: number; tp: number } | null = null;
  let peak = start;
  let maxDd = 0;
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i];
    if (open) {
      const hitSl = open.side === "buy" ? bar.low <= open.sl : bar.high >= open.sl;
      const hitTp = open.side === "buy" ? bar.high >= open.tp : bar.low <= open.tp;
      if (hitSl || hitTp) {
        const exit = hitSl ? open.sl : open.tp;
        const move = open.side === "buy" ? exit - open.entry : open.entry - exit;
        const risk = Math.abs(open.entry - open.sl) || open.entry * 0.001;
        const riskCash = cash * 0.01;
        const net = (move / risk) * riskCash - riskCash * 0.02;
        cash = Math.max(0, cash + net);
        trades.push({ exitTime: bar.timeMs, net, win: net > 0 });
        open = null;
      }
    }
    if (!open && cash > 1) {
      const sig = signal(bars, i);
      if (sig) open = { side: sig.side, entry: bar.close, sl: sig.sl, tp: sig.tp };
    }
    if (cash > peak) peak = cash;
    const dd = peak > 0 ? (peak - cash) / peak : 0;
    if (dd > maxDd) maxDd = dd;
    if (i % Math.max(1, Math.floor(bars.length / 80)) === 0) equity.push(Number(cash.toFixed(2)));
  }
  equity.push(Number(cash.toFixed(2)));
  const wins = trades.filter((t) => t.win).length;
  const byYear = new Map<number, { trades: number; net: number }>();
  for (const tr of trades) {
    const y = new Date(tr.exitTime).getUTCFullYear();
    const cur = byYear.get(y) || { trades: 0, net: 0 };
    cur.trades += 1;
    cur.net += tr.net;
    byYear.set(y, cur);
  }
  let eq = start;
  const yearly = [...byYear.entries()].sort((a, b) => a[0] - b[0]).map(([year, v]) => {
    eq += v.net;
    return { year, trades: v.trades, net: Number(v.net.toFixed(2)), equity: Number(eq.toFixed(2)) };
  });
  return {
    trades: trades.length,
    winRate: trades.length ? wins / trades.length : 0,
    net: Number((cash - start).toFixed(2)),
    ending: Number(cash.toFixed(2)),
    maxDrawdown: Number((maxDd * 100).toFixed(1)),
    yearly,
    equity,
  };
}

route.post("/backtest", async (c) => {
  const body = await c.req.json().catch(() => ({})) as { pair?: string; period?: string };
  const pair = body.pair === "BTCUSD" ? "BTCUSD" : "XAUUSD";
  const period = body.period || "60d";
  const yahoo = pair === "BTCUSD" ? "BTC-USD" : "GC=F";
  const spec = period === "7d" ? { interval: "1m", range: "7d", label: "1-minute bars, last 7 days" }
    : period === "60d" ? { interval: "5m", range: "60d", label: "5-minute bars, last 60 days" }
    : period === "2y" ? { interval: "1h", range: "730d", label: "1-hour bars, last 2 years" }
    : { interval: "1d", range: "8y", label: "daily bars, 2018 to today" };
  const bars = await fetchYahoo(yahoo, spec.interval, spec.range);
  if (bars.length < 30) return c.json({ error: `Only ${bars.length} bars. Not enough.` }, 400);

  const strategies = [
    {
      id: "flip",
      name: "Stop-flip scalp",
      fn: (b: Bar[], i: number): Sig => {
        if (i < 5) return null;
        const px = b[i].close;
        const hi = Math.max(b[i - 1].high, b[i - 2].high);
        const lo = Math.min(b[i - 1].low, b[i - 2].low);
        const range = Math.max(hi - lo, px * 0.0004);
        if (px > hi) return { side: "buy", sl: px - range, tp: px + range * 1.2 };
        if (px < lo) return { side: "sell", sl: px + range, tp: px - range * 1.2 };
        return null;
      },
    },
    {
      id: "smc",
      name: "SMC sweep",
      fn: (b: Bar[], i: number): Sig => {
        if (i < 8) return null;
        const look = b.slice(i - 6, i);
        const hi = Math.max(...look.map((x) => x.high));
        const lo = Math.min(...look.map((x) => x.low));
        const last = b[i];
        const range = Math.max(hi - lo, last.close * 0.0005);
        if (last.low < lo && last.close > lo) return { side: "buy", sl: last.low - range * 0.3, tp: last.close + range };
        if (last.high > hi && last.close < hi) return { side: "sell", sl: last.high + range * 0.3, tp: last.close - range };
        return null;
      },
    },
    {
      id: "ema",
      name: "EMA cross",
      fn: (b: Bar[], i: number): Sig => {
        if (i < 21) return null;
        let e9 = b[0].close, e21 = b[0].close;
        for (let k = 1; k <= i; k++) { e9 = b[k].close * 0.2 + e9 * 0.8; e21 = b[k].close * 0.0909 + e21 * 0.9091; }
        const px = b[i].close;
        const risk = px * 0.0015;
        if (e9 > e21 && b[i].close > b[i].open) return { side: "buy", sl: px - risk, tp: px + risk * 1.4 };
        if (e9 < e21 && b[i].close < b[i].open) return { side: "sell", sl: px + risk, tp: px - risk * 1.4 };
        return null;
      },
    },
  ];

  const results = strategies.map((s) => ({ id: s.id, name: s.name, ...runScalp(bars, s.fn, 100) }))
    .sort((a, b) => b.net - a.net);
  const best = results[0];
  return c.json({
    bars: bars.length,
    source: spec.label,
    pair,
    period,
    startEquity: 100,
    note: period === "full"
      ? "Daily bars only give one decision a day. Hundreds of thousands of trades need tick data, which is not free for 8 years."
      : "Finest free history for this range. Trade count follows the bar size.",
    best: { name: best.name, winRate: best.winRate, net: best.net, ending: best.ending, trades: best.trades },
    results,
  });
});

function keysEditorEnabled() {
  return Boolean((process.env.ADMIN_PASSWORD || "").trim());
}

function keysPasswordOk(raw: unknown) {
  const expected = (process.env.ADMIN_PASSWORD || "").trim();
  return Boolean(expected) && typeof raw === "string" && raw === expected;
}

route.get("/connection", async (c) => {
  if (!keysPasswordOk(c.req.header("x-admin-password"))) return c.json({ error: keysEditorEnabled() ? "Admin password required." : "Manual key editor is off.", enabled: false }, 403);
  const { credentialOverrides, last4, loadCredentialOverrides } = await import("../bzcoyn/credentialOverrides");
  await loadCredentialOverrides().catch(() => undefined);
  const o = credentialOverrides();
  const tw = tickwireConfig();
  const fs = fiveSocketConfig();
  return c.json({
    tickwireAccountId: tw.accountId,
    tickwireApiKeyLast4: last4(o.tickwireApiKey || tw.apiKey),
    tickwireTradingKeyLast4: last4(o.tickwireTradingKey || tw.tradingKey),
    fiveSocketAccountId: fs.accountId || "",
    fiveSocketKeyLast4: last4(o.fiveSocketKey || fs.apiKey),
    tickwireFromSite: Boolean(o.tickwireApiKey || o.tickwireAccountId),
    fiveSocketFromSite: Boolean(o.fiveSocketKey || o.fiveSocketAccountId),
    enabled: true,
  });
});

route.post("/connection", async (c) => {
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (!keysPasswordOk(b.adminPassword)) return c.json({ error: keysEditorEnabled() ? "Admin password required." : "Manual key editor is off." }, 403);
  const clean = (v: unknown) => typeof v === "string" ? v.trim() : "";
  const patch = {
    tickwireApiKey: clean(b.tickwireApiKey) || undefined,
    tickwireTradingKey: clean(b.tickwireTradingKey) || undefined,
    tickwireAccountId: clean(b.tickwireAccountId) || undefined,
    fiveSocketKey: clean(b.fiveSocketKey) || undefined,
    fiveSocketAccountId: clean(b.fiveSocketAccountId) || undefined,
  };
  if (!Object.values(patch).some(Boolean)) return c.json({ error: "Enter at least one key or account ID to save." }, 400);
  try {
    const { saveCredentialOverrides } = await import("../bzcoyn/credentialOverrides");
    await saveCredentialOverrides(patch);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Could not save the keys." }, 500);
  }
  const { clearTwAccountCaches } = await import("../bzcoyn/tickwireTrading");
  clearTwAccountCaches();
  invalidateCache("desk:");
  invalidateCache("tw:");
  return c.json({ ok: true, message: "Saved. The site stays open even if the new keys do not connect." });
});

route.post("/connection/test", async (c) => {
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (!keysPasswordOk(b.adminPassword)) return c.json({ error: keysEditorEnabled() ? "Admin password required." : "Manual key editor is off." }, 403);
  const clean = (v: unknown) => typeof v === "string" ? v.trim() : "";
  const { credentialOverrides } = await import("../bzcoyn/credentialOverrides");
  const o = credentialOverrides();
  const apiKey = clean(b.tickwireApiKey) || o.tickwireApiKey || tickwireConfig().apiKey;
  const accountId = clean(b.tickwireAccountId) || o.tickwireAccountId || tickwireConfig().accountId;
  const fsKey = clean(b.fiveSocketKey) || o.fiveSocketKey || fiveSocketConfig().apiKey;
  const fsAccount = clean(b.fiveSocketAccountId) || o.fiveSocketAccountId || fiveSocketConfig().accountId;
  const notes: string[] = [];
  let ok = false;
  if (apiKey && accountId) {
    try {
      const base = tickwireConfig().baseUrl;
      const res = await fetch(`${base}/users/current/accounts/${encodeURIComponent(accountId)}/account-information`, {
        headers: { "X-API-Key": apiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) notes.push(`Tickwire answered HTTP ${res.status}. Not connected.`);
      else {
        const info = await res.json() as { login?: string | number; server?: string };
        notes.push(`Tickwire connected${info.login ? ` · #${info.login}` : ""}${info.server ? ` · ${info.server}` : ""}.`);
        ok = true;
      }
    } catch {
      notes.push("Tickwire did not answer. Not connected.");
    }
  } else if (!apiKey && !accountId) notes.push("Tickwire API key and account ID are missing. Not connected.");
  else if (!apiKey) notes.push("Tickwire API key is missing. Not connected.");
  else notes.push("Tickwire account ID is missing. Not connected.");
  if (fsKey && fsAccount) {
    try {
      const base = fiveSocketConfig().baseUrl;
      const res = await fetch(`${base}/v1/accounts/${encodeURIComponent(fsAccount)}/balance`, {
        headers: { Authorization: `Bearer ${fsKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(8_000),
      });
      notes.push(res.ok ? "FiveSocket connected." : `FiveSocket answered HTTP ${res.status}. Not connected.`);
      if (res.ok) ok = true;
    } catch {
      notes.push("FiveSocket did not answer. Not connected.");
    }
  }
  return c.json({ ok, message: notes.join(" ") });
});

export const deskRoutes = route;

