import { Hono } from "hono";
import { z } from "zod";
import type { ModelBadgePair, ModelAdminDTO } from "../../contracts/bzcoyn";
import { ensureVisitor, checkRate, clientIp } from "../bzcoyn/auth";
import {
  fx, FxApiError, fxapisConfigured, type FxAccount,
} from "../bzcoyn/fxapis";
import {
  computeChecklist, buildLiveState, buildHistory, placeMarketOrder, startEngine, stopEngine,
  closeAllForOwner, runBacktestForAccount, getLoopInfo,
} from "../bzcoyn/engine";
import {
  getSettings, getModelRoles, linkSessionAccount, getSessionAccountRows, assertOwnsAccount,
  markAccountDisconnected, logAudit,
} from "../bzcoyn/store";

const route = new Hono();

function publicBadges(primary: { provider: string; modelId: string; label: string } | null, reviewer: { provider: string; modelId: string; label: string } | null): ModelBadgePair {
  const b = (m: { provider: string; modelId: string; label: string } | null) =>
    m ? { provider: m.provider as "openai" | "gemini", modelId: m.modelId, label: m.label || m.modelId } : null;
  return { primary: b(primary), reviewer: b(reviewer) };
}

function handleErr(e: unknown): { status: number; body: { error: string; code: string } } {
  if (e instanceof FxApiError) return { status: e.status >= 400 && e.status < 600 ? e.status : 502, body: { error: e.message, code: e.code } };
  const msg = e instanceof Error ? e.message : "Unexpected server error";
  return { status: 500, body: { error: msg, code: "INTERNAL" } };
}

route.get("/session", async (c) => {
  const sid = ensureVisitor(c);
  try {
    const rows = await getSessionAccountRows(sid);
    const settings = await getSettings();
    const roles = await getModelRoles();
    const activeId = rows[0]?.fxAccountId || null;
    const live = await buildLiveState({ sessionId: sid, accountId: activeId, accountRows: rows, settings, models: publicBadges(roles.primary, roles.reviewer) });
    return c.json({ ...live, loop: getLoopInfo() });
  } catch (e) {
    const { status, body } = handleErr(e);
    return c.json(body, status as 500);
  }
});

route.get("/servers", async (c) => {
  const q = (c.req.query("q") || "").trim();
  const rl = checkRate(`srv:${clientIp(c)}`, 60, 60_000);
  if (!rl.ok) return c.json({ error: "Too many searches. Try again shortly.", code: "RATE_LIMIT" }, 429);
  if (!fxapisConfigured()) {
    return c.json({ error: "Server search is offline until FXAPIS_API_KEY is added to server secrets. You can still type the exact server name.", code: "FXAPIS_KEY_MISSING" }, 503);
  }
  if (q.length < 2) return c.json({ data: [] });
  try {
    const r = await fx.searchServers(q, 20);
    return c.json(r);
  } catch (e) {
    const { status, body } = handleErr(e);
    return c.json(body, status as 500);
  }
});

const connectSchema = z.object({
  login: z.string().trim().regex(/^\d{4,20}$/, "MT5 account number must contain digits only."),
  password: z.string().min(1, "Trading password is required.").max(128),
  server: z.string().trim().min(2, "Broker server name is required.").max(120),
  autoStart: z.boolean().optional().default(true),
});

route.post("/connect", async (c) => {
  const sid = ensureVisitor(c);
  const rl = checkRate(`conn:${clientIp(c)}`, 12, 10 * 60_000);
  if (!rl.ok) return c.json({ error: "Too many connection attempts. Please wait before trying again.", code: "RATE_LIMIT" }, 429);
  let raw: unknown;
  try { raw = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body.", code: "BAD_JSON" }, 400); }
  const parsed = connectSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || "Invalid details.", code: "VALIDATION" }, 400);
  const input = parsed.data;
  if (!fxapisConfigured()) {
    return c.json({ error: "FXAPIS_API_KEY is not set on this server. The form cannot log in to MT5 without it — nothing is marked Connected.", code: "FXAPIS_KEY_MISSING" }, 503);
  }
  try {
    const created = await fx.createAccount({
      login: input.login, password: input.password, server: input.server,
      mode: "warm_on_demand", label: `bzcoyn-${sid.slice(0, 8)}`,
    });
    const acct = created.data;
    await linkSessionAccount(sid, acct);
    await fx.warm(acct.id).catch(() => undefined);
    await logAudit("session", "account_connect_started", `MT5 ${acct.login} on ${acct.server} (${acct.id}) warm requested`);
    return c.json({ accountId: acct.id, state: acct.state, autoStart: input.autoStart });
  } catch (e) {
    if (e instanceof FxApiError && e.code === "ACCOUNT_EXISTS") {
      return c.json({ error: "This MT5 account is already connected in the fxapis workspace. Disconnect it first (or ask an admin to release it) before reconnecting.", code: e.code }, 409);
    }
    const { status, body } = handleErr(e);
    return c.json(body, status as 500);
  }
});

route.get("/live", async (c) => {
  const sid = ensureVisitor(c);
  const reqAcct = c.req.query("accountId") || null;
  if (reqAcct && !(await assertOwnsAccount(sid, reqAcct))) {
    return c.json({ error: "This session does not have access to that account.", code: "FORBIDDEN" }, 403);
  }
  try {
    const rows = await getSessionAccountRows(sid);
    const activeId = reqAcct || rows[0]?.fxAccountId || null;
    const settings = await getSettings();
    const roles = await getModelRoles();
    const live = await buildLiveState({ sessionId: sid, accountId: activeId, accountRows: rows, settings, models: publicBadges(roles.primary, roles.reviewer) });
    return c.json(live);
  } catch (e) {
    const { status, body } = handleErr(e);
    return c.json(body, status as 500);
  }
});

route.post("/checklist", async (c) => {
  const sid = ensureVisitor(c);
  const b = await c.req.json().catch(() => ({})) as { accountId?: string; forceAi?: boolean };
  if (!b.accountId || !(await assertOwnsAccount(sid, b.accountId))) {
    return c.json({ error: "Account not connected in this session.", code: "FORBIDDEN" }, 403);
  }
  const checklist = await computeChecklist(b.accountId, Boolean(b.forceAi));
  return c.json({ checklist, allDone: checklist.every((s) => s.state === "done"), loop: getLoopInfo() });
});

route.post("/password", async (c) => {
  const sid = ensureVisitor(c);
  const b = await c.req.json().catch(() => ({})) as { accountId?: string; password?: string; server?: string };
  if (!b.accountId || !(await assertOwnsAccount(sid, b.accountId))) return c.json({ error: "Account not in this session." }, 403);
  if (!b.password || b.password.length > 128) return c.json({ error: "Valid trading password required." }, 400);
  try {
    await fx.updatePassword(b.accountId, b.password, b.server?.trim() || undefined);
    await fx.warm(b.accountId).catch(() => undefined);
    return c.json({ ok: true, message: "Credentials updated and reconnect requested. Checklist will re-verify." });
  } catch (e) {
    const { status, body } = handleErr(e);
    return c.json(body, status as 500);
  }
});

route.post("/engine", async (c) => {
  const sid = ensureVisitor(c);
  const b = await c.req.json().catch(() => ({})) as { accountId?: string; action?: string };
  if (!b.accountId || !(await assertOwnsAccount(sid, b.accountId))) return c.json({ error: "Account not in this session." }, 403);
  if (b.action === "start") {
    const r = await startEngine(b.accountId);
    return c.json(r, r.ok ? 200 : 409);
  }
  if (b.action === "stop") {
    await stopEngine(b.accountId);
    return c.json({ ok: true, message: "Robot stopped. New automatic entries are off; stop losses stay at the broker." });
  }
  return c.json({ error: "Action must be start or stop." }, 400);
});

const priceStr = z.string().regex(/^\d+(\.\d{1,8})?$/, "Price must be a positive number");

route.post("/orders/market", async (c) => {
  const sid = ensureVisitor(c);
  const schema = z.object({
    accountId: z.string().min(10).max(64),
    symbol: z.string().trim().min(1).max(32),
    side: z.enum(["buy", "sell"]),
    volume: z.string().regex(/^\d+(\.\d{1,8})?$/),
    stopLoss: priceStr,
    takeProfit: priceStr.optional().or(z.literal("")),
    idempotencyKey: z.string().min(8).max(80),
    confirmLive: z.boolean().optional(),
  });
  const body = await c.req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || "Invalid order fields.", code: "VALIDATION" }, 400);
  const b = parsed.data;
  if (!(await assertOwnsAccount(sid, b.accountId))) return c.json({ error: "Account not in this session." }, 403);
  const rows = await getSessionAccountRows(sid);
  const env = rows.find((r) => r.fxAccountId === b.accountId)?.environment ?? null;
  const outcome = await placeMarketOrder({
    accountId: b.accountId, environment: env, symbol: b.symbol, side: b.side,
    volume: b.volume, stopLoss: b.stopLoss, takeProfit: b.takeProfit || undefined,
    idempotencyKey: b.idempotencyKey, source: "manual", confirmLive: b.confirmLive,
  });
  await logAudit("session", "manual_order_attempt", `${b.symbol} ${b.side} ${b.volume} -> ${outcome.state} (${outcome.code || "sent"})`);
  return c.json(outcome);
});

route.post("/positions/close", async (c) => {
  const sid = ensureVisitor(c);
  const b = await c.req.json().catch(() => ({})) as { accountId?: string; positionId?: string; idempotencyKey?: string };
  if (!b.accountId || !b.positionId || !(await assertOwnsAccount(sid, b.accountId))) return c.json({ error: "Invalid account or position." }, 400);
  try {
    const key = b.idempotencyKey && b.idempotencyKey.length >= 8 ? b.idempotencyKey : `close-${crypto.randomUUID()}`;
    const r = await fx.closePosition(b.accountId, b.positionId, undefined, key);
    const o = r.data;
    return c.json({ ok: !["failed", "rejected"].includes(o.state), state: o.state, message: o.stateDetail || o.retcodeText || `Close order ${o.state}` });
  } catch (e) {
    const { status, body } = handleErr(e);
    return c.json(body, status as 500);
  }
});

route.post("/positions/close-all", async (c) => {
  const sid = ensureVisitor(c);
  const b = await c.req.json().catch(() => ({})) as { accountId?: string; confirm?: boolean };
  if (!b.accountId || b.confirm !== true || !(await assertOwnsAccount(sid, b.accountId))) return c.json({ error: "Confirmation required for Close all." }, 400);
  try {
    await stopEngine(b.accountId, "Stopped after Close all");
    const r = await closeAllForOwner(b.accountId);
    await logAudit("session", "close_all", `Account ${b.accountId}: ${r.closedCount} closed, ${r.failedCount} failed`);
    return c.json(r);
  } catch (e) {
    const { status, body } = handleErr(e);
    return c.json(body, status as 500);
  }
});

route.post("/disconnect", async (c) => {
  const sid = ensureVisitor(c);
  const b = await c.req.json().catch(() => ({})) as { accountId?: string };
  if (!b.accountId || !(await assertOwnsAccount(sid, b.accountId))) return c.json({ error: "Account not in this session." }, 403);
  try {
    await stopEngine(b.accountId, "Disconnected");
    const r = await fx.disconnect(b.accountId);
    await markAccountDisconnected(sid, b.accountId);
    await logAudit("session", "disconnected", `Account ${b.accountId} disconnected; credentialsRemoved=${r.data.credentialsRemoved}`);
    return c.json({ disconnected: true, credentialsRemoved: r.data.credentialsRemoved, message: "Disconnected and password erased at fxapis. Open positions (if any) stay at MT5 with their stop losses." });
  } catch (e) {
    const { status, body } = handleErr(e);
    return c.json(body, status as 500);
  }
});

route.get("/history", async (c) => {
  const sid = ensureVisitor(c);
  const id = c.req.query("accountId");
  if (!id || !(await assertOwnsAccount(sid, id))) return c.json({ error: "Account not in this session." }, 403);
  const rows = await getSessionAccountRows(sid, true);
  void rows;
  let currency: string | null = null;
  try { currency = (await fx.figures(id)).data.currency; } catch { /* optional */ }
  const h = await buildHistory(id, currency);
  return c.json(h);
});

route.post("/backtest", async (c) => {
  const sid = ensureVisitor(c);
  const schema = z.object({
    accountId: z.string().min(10), symbol: z.string().trim().min(1).max(32),
    count: z.number().int().min(200).max(1000).default(800),
    commissionPerLot: z.string().regex(/^\d+(\.\d{1,2})?$/).default("0"),
    lotSize: z.string().regex(/^\d+(\.\d{1,4})?$/).default("0.01"),
  });
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || "Invalid backtest parameters" }, 400);
  if (!(await assertOwnsAccount(sid, parsed.data.accountId))) return c.json({ error: "Account not in this session." }, 403);
  try {
    const res = await runBacktestForAccount(parsed.data.accountId, parsed.data);
    return c.json(res);
  } catch (e) {
    const { status, body } = handleErr(e);
    return c.json(body, status as 500);
  }
});

export const brokerRoutes = route;
export type { FxAccount, ModelAdminDTO };
