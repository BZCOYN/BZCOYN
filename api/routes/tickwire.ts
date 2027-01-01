import { Hono } from "hono";
import { z } from "zod";
import { isAdmin, checkRate, clientIp } from "../bzcoyn/auth";
import { tickwireConfig, tickwireConfigured, TickwireError, tw, type TickwireBase } from "../bzcoyn/tickwire";
import { bot, planTrade, publicBot, startBot, stopBot } from "../bzcoyn/tickwireBot";
import { analyzeWithAi, closeTickwirePosition, getManagedPositions, getMarket, modifyTickwirePosition, placeTickwireOrder, publicTickwireStatus, twMonitor, verifyDemoAccount } from "../bzcoyn/tickwireTrading";

const route = new Hono();

function fail(e: unknown) {
  if (e instanceof TickwireError) return { status: (e.status >= 400 && e.status < 600 ? e.status : 502) as 400, body: { error: e.message, code: e.code, requestId: e.requestId } };
  return { status: 500 as 400, body: { error: "Unexpected Tickwire error.", code: "INTERNAL" } };
}

route.get("/health", async (c) => {
  const rl = checkRate(`twh:${clientIp(c)}`, 30, 60_000);
  if (!rl.ok) return c.json({ error: "Too many requests." }, 429);
  return c.json(await publicTickwireStatus());
});

route.use("/*", async (c, next) => {
  if (!isAdmin(c)) return c.json({ error: "Admin access required.", code: "ADMIN_REQUIRED" }, 401);
  if (!tickwireConfigured()) return c.json({ error: "TICKWIRE_API_KEY and TICKWIRE_ACCOUNT_ID must be set.", code: "TICKWIRE_NOT_CONFIGURED" }, 503);
  return next();
});

route.get("/status", async (c) => {
  try {
    const v = await verifyDemoAccount();
    const i = v.info;
    return c.json({ verified: v.ok, problems: v.reasons, state: v.state, connectionStatus: v.connectionStatus, health: v.health, isDemo: v.isDemo, loginMatches: v.loginMatches, serverMatches: v.serverMatches,
      figures: i ? { currency: i.currency, balance: i.balance, equity: i.equity, margin: i.margin, freeMargin: i.freeMargin, leverage: i.leverage, marginLevel: i.marginLevel ?? null, broker: i.broker ?? null } : null,
      webhook: { lastEventAt: twMonitor.lastEventAt, recent: twMonitor.recent.slice(0, 20), duplicatesIgnored: twMonitor.duplicates, rejectedSignatures: twMonitor.rejected, lastAccountEvent: twMonitor.lastHealthEvent } });
  } catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});

route.get("/market", async (c) => {
  try { const syms = tickwireConfig().symbols; return c.json({ data: await Promise.all(syms.map((b) => getMarket(b).catch((e) => ({ base: b, symbol: null, quote: null, error: e instanceof Error ? e.message : "error" })))) }); }
  catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});

route.get("/candles", async (c) => {
  const base = (c.req.query("symbol") || "").toUpperCase() as TickwireBase, tf = (c.req.query("timeframe") || "1m") as "1m" | "5m" | "15m" | "1h";
  if (!["1m", "5m", "15m", "1h"].includes(tf)) return c.json({ error: "timeframe must be 1m, 5m, 15m or 1h" }, 400);
  try { const m = await getMarket(base); if (!m.symbol) return c.json({ error: m.error }, 400); return c.json({ symbol: m.symbol, candles: await tw.candles(tickwireConfig().accountId, m.symbol, tf, Number(c.req.query("limit") || 100)) }); }
  catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});

route.get("/positions", async (c) => {
  try { return c.json({ data: await getManagedPositions() }); } catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});

const orderSchema = z.object({
  symbol: z.enum(["XAUUSD", "BTCUSD"]), side: z.enum(["buy", "sell"]),
  volume: z.string().regex(/^\d+(\.\d+)?$/), stopLoss: z.string().regex(/^\d+(\.\d+)?$/, "A stop loss is mandatory."),
  takeProfit: z.string().regex(/^\d+(\.\d+)?$/).optional(), idempotencyKey: z.string().min(8).max(80),
});
route.post("/orders/market", async (c) => {
  const p = orderSchema.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: p.error.issues[0]?.message || "Invalid order.", code: "VALIDATION" }, 400);
  try { const r = await placeTickwireOrder({ base: p.data.symbol, side: p.data.side, volume: p.data.volume, stopLoss: p.data.stopLoss, takeProfit: p.data.takeProfit, idempotencyKey: p.data.idempotencyKey }); return c.json(r, r.ok ? 200 : r.state === "not_sent" ? 422 : 502); }
  catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});

const posSchema = z.object({ positionId: z.string().min(1).max(40), idempotencyKey: z.string().min(8).max(80), stopLoss: z.number().positive().optional(), takeProfit: z.number().positive().nullable().optional() });
route.post("/positions/close-all", async (c) => {
  const { getPositionsCached } = await import("../bzcoyn/tickwireTrading");
  const pos = await getPositionsCached(2_000).catch(() => []);
  await Promise.all(pos.map((p) => closeTickwirePosition(p.id, `close-all-${p.id}-${Date.now()}`).catch(() => null)));
  return c.json({ ok: true, closed: pos.length });
});
route.post("/positions/close", async (c) => {
  const p = posSchema.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: "positionId and idempotencyKey required." }, 400);
  try { const r = await closeTickwirePosition(p.data.positionId, p.data.idempotencyKey); return c.json(r, r.ok ? 200 : 422); } catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});
route.post("/positions/modify", async (c) => {
  const p = posSchema.safeParse(await c.req.json().catch(() => null));
  if (!p.success || p.data.stopLoss == null) return c.json({ error: "positionId, idempotencyKey and stopLoss required." }, 400);
  try { const r = await modifyTickwirePosition(p.data.positionId, p.data.stopLoss, p.data.takeProfit ?? null, p.data.idempotencyKey); return c.json(r, r.ok ? 200 : 422); } catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});

route.post("/ai/analyze", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { symbol?: string };
  const sym = String(b.symbol || "").toUpperCase();
  if (sym !== "XAUUSD" && sym !== "BTCUSD") return c.json({ error: "symbol must be XAUUSD or BTCUSD" }, 400);
  try { const r = await analyzeWithAi(sym); return c.json(r, r.ok ? 200 : 503); } catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});

route.get("/bot", (c) => c.json(publicBot()));
route.post("/bot/start", async (c) => {
  const b = await c.req.json().catch(() => ({})) as { symbols?: string[]; useAi?: boolean; target?: number; mode?: string; lotSize?: unknown; orders?: unknown; basket?: unknown };
  const symbols = [...new Set((b.symbols || []).map((x) => String(x).toUpperCase()))].filter((x): x is TickwireBase => x === "XAUUSD" || x === "BTCUSD").filter((x) => (tickwireConfig().symbols as string[]).includes(x));
  if (!symbols.length) return c.json({ error: "Pick at least one pair (XAUUSD or BTCUSD)." }, 400);
  try { const r = await startBot(symbols, b.useAi === true, Number(b.target) || 0, b.mode === "hft" ? "hft" : "scalp", b.lotSize, false, b.orders, b.basket); return c.json(r.ok ? publicBot() : { error: r.error }, r.ok ? 200 : 422); } catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});
route.post("/bot/stop", async (c) => { await stopBot(); return c.json(publicBot()); });
route.get("/plan", async (c) => {
  const base = (c.req.query("symbol") || "").toUpperCase(), side = c.req.query("side");
  if ((base !== "XAUUSD" && base !== "BTCUSD") || (side !== "buy" && side !== "sell")) return c.json({ error: "symbol and side required" }, 400);
  try { return c.json(await planTrade(base, side)); } catch (e) { const f = fail(e); return c.json(f.body, f.status); }
});
void bot;

export { route as tickwireRoutes };
