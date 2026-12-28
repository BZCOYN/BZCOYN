import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.FXAPIS_API_KEY = "fx_test_local_mock_key";
process.env.OPENAI_API_KEY = "sk-openai-local-mock";
process.env.GEMINI_API_KEY = "gemini-local-mock";
process.env.ADMIN_ACCESS_CODE = "unit-test-admin-code-98765";
process.env.SESSION_SECRET = "unit-test-session-secret-0123456789abcdef";
process.env.LIVE_TRADING_ENABLED = "false";
process.env.DISABLE_WEB_SCHEDULER = "1";

interface MockAccount {
  id: string; login: string; server: string; password: string; state: string;
  environment: "demo" | "live"; currency: string; mode: string;
  positions: Record<string, unknown>[]; orders: Record<string, unknown>[];
  deals: Record<string, unknown>[]; keys: Map<string, unknown>;
}

const mock = {
  accounts: new Map<string, MockAccount>(),
  loginIndex: new Map<string, string>(),
  seq: 0,
  posSeq: 0,
  calls: [] as { method: string; path: string; idem: string | null; hasPassword: boolean }[],
  marketOrderCalls: 0,
  aiPrompts: [] as string[],
};

let fxServer: http.Server;
let aiServer: http.Server;
let appFetch: (req: Request) => Promise<Response>;
let testStart = new Date();
let primaryModelDbId = "";

function makeCandles(count: number, tfMinutes: number) {
  const now = Date.now() - (Date.now() % (tfMinutes * 60_000));
  const out = [];
  let prev = 2000;
  for (let i = count - 1; i >= 0; i--) {
    const t = now - i * tfMinutes * 60_000;
    const close = 2000 + Math.sin((count - i) / 8) * 1.2;
    out.push({
      time: new Date(t).toISOString(), open: String(prev), high: String(Math.max(prev, close) + 0.4),
      low: String(Math.min(prev, close) - 0.4), close: String(close), tickVolume: 120, spread: 20,
    });
    prev = close;
  }
  return out;
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return {}; }
}

function listen(server: http.Server): Promise<number> {
  return new Promise((res) => server.listen(0, "127.0.0.1", () => res((server.address() as AddressInfo).port)));
}

class BrowserClient {
  cookies = new Map<string, string>();
  constructor(public ip: string, public skipCsrf = false) {}

  async call(path: string, init: { method?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = { Accept: "application/json", "X-Forwarded-For": this.ip, "x-forwarded-proto": "https" };
    if (this.cookies.size) headers.Cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      if (!this.skipCsrf) headers["x-bzcoyn-request"] = "1";
    }
    const res = await appFetch(new Request(`http://localhost${path}`, {
      method: init.method || (init.body !== undefined ? "POST" : "GET"), headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    }));
    const setCookies = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() || [];
    for (const sc of setCookies) {
      const pair = sc.split(";")[0];
      const idx = pair.indexOf("=");
      const name = pair.slice(0, idx), val = pair.slice(idx + 1);
      if (val) this.cookies.set(name, val); else this.cookies.delete(name);
    }
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try { json = text ? JSON.parse(text) : {}; } catch { /* ignore */ }
    return { status: res.status, body: json };
  }
}

beforeAll(async () => {
  // Mock fxapis HTTP server
  fxServer = http.createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://localhost");
    const body = await readBody(req);
    const json = (code: number, payload: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(payload)); };
    const idem = (req.headers["idempotency-key"] as string) || null;
    mock.calls.push({ method: req.method || "GET", path: u.pathname, idem, hasPassword: Boolean(body.password) });

    if (req.method === "POST" && u.pathname === "/v1/accounts") {
      const login = String(body.login);
      const existingId = mock.loginIndex.get(`${login}@${body.server}`);
      if (existingId && mock.accounts.get(existingId)!.password) {
        return json(409, { error: { code: "ACCOUNT_EXISTS", message: "This login is already connected in this workspace." } });
      }
      const id = `fx-mock-account-${++mock.seq}`;
      const acct: MockAccount = {
        id, login, server: String(body.server), password: String(body.password), state: "created",
        environment: login === "99999999" ? "live" : "demo", currency: "USD", mode: "warm_on_demand",
        positions: [], orders: [], deals: [], keys: new Map(),
      };
      mock.accounts.set(id, acct);
      mock.loginIndex.set(`${login}@${body.server}`, id);
      return json(201, { data: { ...acct, id, brokerName: "MockBroker Ltd", stateDetail: null, tradeAllowed: true, tradingDisabled: false, createdAt: new Date().toISOString() } });
    }
    if (req.method === "GET" && u.pathname === "/v1/accounts") {
      return json(200, { data: [...mock.accounts.values()].map((a) => ({ ...a, brokerName: "MockBroker Ltd", stateDetail: null, tradeAllowed: true, tradingDisabled: false, balance: "1000.00", equity: "1000.00", profit: "0.00" })) });
    }
    if (req.method === "GET" && u.pathname === "/v1/brokers/servers") {
      return json(200, { data: [{ name: "Exness-MT5Trial7", company: "Exness", kind: "demo", proven: true }, { name: "Exness-MT5Real9", company: "Exness", kind: "live", proven: true }] });
    }
    if (req.method === "GET" && u.pathname === "/v1/marketlabs/events") {
      return json(200, { data: { events: [] }, requestId: "req-1" });
    }
    const parts = u.pathname.split("/").filter(Boolean); // v1, accounts, id, sub
    if (parts[0] === "v1" && parts[1] === "accounts" && parts[2]) {
      const acct = mock.accounts.get(parts[2]);
      if (!acct) return json(404, { error: { code: "NOT_FOUND", message: "Account not found" } });
      const sub = parts.slice(3).join("/");
      const base = { ...acct, brokerName: "MockBroker Ltd", stateDetail: null, tradeAllowed: true, tradingDisabled: false, balance: "1000.00", equity: "1000.00", profit: "0.00" };
      if (req.method === "GET" && !sub) return json(200, { data: base });
      if (req.method === "POST" && sub === "warm") {
        if (["created", "offline", "error"].includes(acct.state)) acct.state = "connecting";
        return json(202, { data: { accountId: acct.id, runtimeId: "rt-1", alreadyRunning: false, state: acct.state, pollUrl: `/v1/accounts/${acct.id}/status` } });
      }
      if (req.method === "GET" && sub === "status") return json(200, { data: { id: acct.id, state: acct.state, detail: null, since: new Date().toISOString(), mode: acct.mode, tradingDisabled: false } });
      if (req.method === "GET" && sub === "figures") return json(200, { data: { accountId: acct.id, balance: "1000.00", equity: "1000.00", margin: "12.00", freeMargin: "988.00", marginLevel: "8000", profit: "0.00", currency: "USD", observedAt: new Date().toISOString(), ageMs: 100, source: "live" } });
      if (req.method === "GET" && sub === "positions") return json(200, { data: acct.positions });
      if (req.method === "GET" && sub === "quotes") {
        const syms = (u.searchParams.get("symbols") || "XAUUSD").split(",");
        return json(200, { data: syms.map((s) => ({ symbol: s, status: "ok", bid: "2000.00", ask: "2000.20", spread: 20, digits: 2, observedAt: new Date().toISOString(), ageMs: 100, stale: false, marketOpen: true })) });
      }
      if (req.method === "GET" && sub === "candles") {
        const tf = u.searchParams.get("timeframe") || "M1";
        const count = Number(u.searchParams.get("count") || 100);
        return json(200, { data: { symbol: u.searchParams.get("symbol") || "XAUUSD", timeframe: tf, digits: 2, candles: makeCandles(count, tf === "M5" ? 5 : 1) } });
      }
      if (req.method === "GET" && sub === "symbols") {
        return json(200, { data: [{ name: "XAUUSD", description: "Gold", digits: 2, contractSize: 100, volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01, tradable: true, currencyBase: "XAU", currencyProfit: "USD", currencyMargin: "USD" }] });
      }
      if (req.method === "POST" && sub === "orders/market") {
        mock.marketOrderCalls += 1;
        if (!idem) return json(400, { error: { code: "IDEMPOTENCY_REQUIRED", message: "Idempotency-Key required" } });
        if (acct.keys.has(idem)) return json(200, acct.keys.get(idem));
        if (!body.stopLoss) return json(422, { error: { code: "INVALID_STOP", message: "Stop loss is required" } });
        const bid = 2000, ask = 2000.2;
        const order = {
          id: `order-${mock.marketOrderCalls}`, accountId: acct.id, symbol: body.symbol, side: body.side, type: "market", intent: "open",
          volume: String(body.volume), stopLoss: body.stopLoss, takeProfit: body.takeProfit || null, state: "filled",
          filledPrice: body.side === "buy" ? "2000.20" : "2000.00", brokerPositionId: `pos-${++mock.posSeq}`, stateDetail: null, retcode: 10009, retcodeText: "Done", createdAt: new Date().toISOString(),
        };
        const pos = {
          id: `p-${mock.posSeq}`, accountId: acct.id, brokerPositionId: order.brokerPositionId, symbol: body.symbol, side: body.side,
          volume: String(body.volume), openPrice: order.filledPrice, currentPrice: "2000.50", stopLoss: body.stopLoss, takeProfit: body.takeProfit || null,
          swap: "0", profit: "1.50", openedAt: new Date().toISOString(), observedAt: new Date().toISOString(),
        };
        acct.positions.push(pos);
        acct.orders.push(order);
        const payload = { data: order };
        acct.keys.set(idem, payload);
        void bid; void ask;
        return json(200, payload);
      }
      if (req.method === "POST" && sub.startsWith("positions/") && sub.endsWith("/close")) {
        const pid = parts[4];
        const idx = acct.positions.findIndex((p) => p.brokerPositionId === pid);
        if (idx < 0) return json(404, { error: { code: "POSITION_NOT_FOUND", message: "Position is already closed" } });
        const pos = acct.positions.splice(idx, 1)[0];
        acct.deals.push({
          id: `deal-${pid}`, brokerPositionId: pid, symbol: pos.symbol, dealType: "buy", entry: "out", volume: pos.volume,
          price: "2001.25", commission: "-0.35", swap: "0.00", profit: "12.50", fee: "0.00", dealtAt: new Date().toISOString(),
        });
        return json(200, { data: { id: `close-${pid}`, accountId: acct.id, symbol: pos.symbol, side: pos.side === "buy" ? "sell" : "buy", type: "market", intent: "close", state: "filled", brokerPositionId: pid, volume: pos.volume, stateDetail: null, retcodeText: "Done", needsReconciliation: false, createdAt: new Date().toISOString() } });
      }
      if (req.method === "POST" && sub === "disconnect") {
        acct.state = "offline"; acct.password = "";
        return json(200, { data: { accountId: acct.id, state: "offline", credentialsRemoved: true } });
      }
      if (req.method === "POST" && sub === "password") {
        acct.password = String(body.password); acct.state = "created";
        if (body.server) acct.server = String(body.server);
        return json(200, { data: base });
      }
      if (req.method === "POST" && sub === "reconcile") return json(200, { data: { examined: 0, resolved: 0, stillUnknown: 0 } });
      if (req.method === "GET" && sub === "deals") return json(200, { data: acct.deals, page: { hasMore: false } });
    }
    if (req.method === "GET" && u.pathname === "/v1/orders") {
      const all = [...mock.accounts.values()].flatMap((a) => a.orders);
      return json(200, { data: all });
    }
    return json(404, { error: { code: "NOT_MOCKED", message: `Unmocked ${req.method} ${u.pathname}` } });
  });

  // Mock AI providers
  aiServer = http.createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://localhost");
    const body = await readBody(req);
    const json = (code: number, payload: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(payload)); };
    if (u.pathname === "/openai/models") return json(200, { data: [{ id: "gpt-6-luna" }, { id: "gpt-6.2-sol" }] });
    if (u.pathname === "/gemini/models") return json(200, { models: [{ name: "models/gemini-4-hydrogen", supportedGenerationMethods: ["generateContent"] }] });
    if (u.pathname === "/openai/responses" || u.pathname === "/openai/chat/completions") {
      const prompt = String(body.input || body.messages?.[0]?.content || "");
      mock.aiPrompts.push(prompt);
      const isTest = prompt.includes('"ok":true') || prompt.includes("Test connection");
      const text = isTest ? '{"ok":true}' : '{"direction":"none","confidence":0.2,"reason":"test stand aside"}';
      return json(200, { output_text: text, output: [{ content: [{ text }] }], usage: { input_tokens: 80, output_tokens: 12 } });
    }
    if (u.pathname.includes(":generateContent")) {
      mock.aiPrompts.push(String(JSON.stringify(body)));
      return json(200, { candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 } });
    }
    return json(404, {});
  });

  const fxPort = await listen(fxServer);
  const aiPort = await listen(aiServer);
  process.env.FXAPIS_BASE_URL = `http://127.0.0.1:${fxPort}`;
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${aiPort}/openai`;
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${aiPort}/gemini`;

  const bootMod = await import("../api/boot");
  appFetch = (req: Request) => bootMod.default.fetch(req);
  testStart = new Date();
});

afterAll(async () => {
  // Clean ONLY test-created DB rows and restore default settings/models
  const { getDb } = await import("../api/queries/connection");
  const schema = await import("../db/schema");
  const { eq, gte, like, or } = await import("drizzle-orm");
  const { updateSettings, updateModel, listModels } = await import("../api/bzcoyn/store");
  const { DEFAULT_SETTINGS } = await import("../api/bzcoyn/config");

  for (const m of await listModels()) {
    if (m.modelId === "gpt-6-luna") await updateModel(m.id, { enabled: true, isPrimary: true, isReviewer: false });
    if (m.modelId === "gemini-4-hydrogen") await updateModel(m.id, { enabled: true, isPrimary: false, isReviewer: true });
    if (m.modelId === "gpt-6.2-sol") await updateModel(m.id, { enabled: false, isPrimary: false, isReviewer: false });
  }
  await updateSettings({
    ...DEFAULT_SETTINGS, symbols: DEFAULT_SETTINGS.symbols, liveTradingEnabled: false, emergencyStop: false,
  });
  await getDb().delete(schema.bzcoynOrders).where(like(schema.bzcoynOrders.fxAccountId, "fx-mock-%"));
  await getDb().delete(schema.bzcoynRuntime).where(like(schema.bzcoynRuntime.fxAccountId, "fx-mock-%"));
  await getDb().delete(schema.bzcoynAccounts).where(like(schema.bzcoynAccounts.fxAccountId, "fx-mock-%"));
  await getDb().delete(schema.bzcoynAiCalls).where(gte(schema.bzcoynAiCalls.createdAt, testStart));
  await getDb().delete(schema.bzcoynAudit).where(gte(schema.bzcoynAudit.createdAt, testStart));
  void or;
  void eq;

  await new Promise((r) => fxServer.close(r));
  await new Promise((r) => aiServer.close(r));
});

describe("Full-stack API integration (mock fxapis + mock AI, real DB & server code)", () => {
  const alice = new BrowserClient("198.51.100.10");
  const bob = new BrowserClient("198.51.100.11");
  let demoAcctId = "";

  it("blocks mutating requests missing the CSRF header", async () => {
    const noCsrf = new BrowserClient("198.51.100.12", true);
    const r = await noCsrf.call("/api/broker/connect", { method: "POST", body: { login: "81234567", password: "x", server: "S" } });
    expect(r.status).toBe(403);
  });

  it("validates login digits and never marks form submission as Connected", async () => {
    const bad = await alice.call("/api/broker/connect", { method: "POST", body: { login: "abc123", password: "p", server: "Exness-MT5Trial7" } });
    expect(bad.status).toBe(400);

    const r = await alice.call("/api/broker/connect", { method: "POST", body: { login: "81234567", password: "SuperSecretPass!99", server: "Exness-MT5Trial7", autoStart: true } });
    expect(r.status).toBe(200);
    demoAcctId = String(r.body.accountId);

    // Password reached fxapis server-to-server
    expect(mock.calls.some((c) => c.method === "POST" && c.path === "/v1/accounts" && c.hasPassword)).toBe(true);

    // Password NEVER stored in DB row
    const { getDb } = await import("../api/queries/connection");
    const schema = await import("../db/schema");
    const rows = await getDb().select().from(schema.bzcoynAccounts);
    expect(JSON.stringify(rows)).not.toContain("SuperSecretPass!99");

    // Mock warm state is 'connecting' -> UI status must be Connecting, not Connected
    const live = await alice.call(`/api/broker/live?accountId=${demoAcctId}`);
    expect(live.status).toBe(200);
    expect(live.body.status).toBe("Connecting");

    // Bob cannot read Alice's account
    const forbidden = await bob.call(`/api/broker/live?accountId=${demoAcctId}`);
    expect(forbidden.status).toBe(403);
  });

  it("passes checklist only on real completed steps, never ticks AI without a test call", async () => {
    const early = await alice.call("/api/broker/checklist", { method: "POST", body: { accountId: demoAcctId } });
    expect(early.body.checklist[0].state).not.toBe("done");

    // Broker finishes warm
    for (const a of mock.accounts.values()) if (a.id === demoAcctId) a.state = "ready";
    const { writeSystemHeartbeat } = await import("../api/bzcoyn/engine");
    await writeSystemHeartbeat();

    const aiBefore = mock.aiPrompts.length;
    const done = await alice.call("/api/broker/checklist", { method: "POST", body: { accountId: demoAcctId, forceAi: true } });
    expect(done.body.allDone).toBe(true);
    expect((done.body.checklist as { state: string }[]).every((s) => s.state === "done")).toBe(true);
    expect(mock.aiPrompts.length).toBeGreaterThan(aiBefore); // real AI test HTTP call made
  });

  it("does not call models on every price tick when there is no setup", async () => {
    const { tickAccount, stopEngine, startEngine } = await import("../api/bzcoyn/engine");
    await startEngine(demoAcctId); // AI test uses cached readiness or runs minimal test
    const promptCountBefore = mock.aiPrompts.filter((p) => p.includes("direction model")).length;
    await tickAccount(demoAcctId);
    await tickAccount(demoAcctId);
    await tickAccount(demoAcctId);
    const promptCountAfter = mock.aiPrompts.filter((p) => p.includes("direction model")).length;
    expect(promptCountAfter).toBe(promptCountBefore); // flat sine candles produce no EMA pullback signal
    await stopEngine(demoAcctId);
  });

  it("opens and closes demo orders with broker idempotency, stop losses, and net-of-commission results", async () => {
    const key = crypto.randomUUID();
    const r1 = await alice.call("/api/broker/orders/market", {
      method: "POST",
      body: { accountId: demoAcctId, symbol: "XAUUSD", side: "buy", volume: "0.01", stopLoss: "1990.00", takeProfit: "2010.00", idempotencyKey: key },
    });
    expect(r1.status).toBe(200);
    expect(r1.body.ok).toBe(true);
    expect(mock.marketOrderCalls).toBe(1);

    // Repeat with same idempotency key -> never sends a second broker order
    const r2 = await alice.call("/api/broker/orders/market", {
      method: "POST",
      body: { accountId: demoAcctId, symbol: "XAUUSD", side: "buy", volume: "0.01", stopLoss: "1990.00", takeProfit: "2010.00", idempotencyKey: key },
    });
    expect(r2.body.ok).toBe(true);
    expect(mock.marketOrderCalls).toBe(1);

    const live = await alice.call(`/api/broker/live?accountId=${demoAcctId}`);
    expect(live.body.positions).toHaveLength(1);
    expect(live.body.positions[0].stopLoss).toBe("1990.00");

    // Lot limit blocks oversized order before sending to broker
    const tooBig = await alice.call("/api/broker/orders/market", {
      method: "POST",
      body: { accountId: demoAcctId, symbol: "XAUUSD", side: "buy", volume: "0.5", stopLoss: "1990.00", idempotencyKey: crypto.randomUUID() },
    });
    expect(tooBig.body.ok).toBe(false);
    expect(tooBig.body.code).toBe("RISK_BLOCKED");

    // Close and verify net after commission (12.50 profit - 0.35 commission = 12.15)
    const posId = (live.body.positions as { brokerPositionId: string }[])[0].brokerPositionId;
    const closed = await alice.call("/api/broker/positions/close", { method: "POST", body: { accountId: demoAcctId, positionId: posId, idempotencyKey: crypto.randomUUID() } });
    expect(closed.body.ok).toBe(true);
    const hist = await alice.call(`/api/broker/history?accountId=${demoAcctId}`);
    expect(hist.body.results[0].net).toBe("12.15");

    // Backtest runs on real endpoint candles
    const bt = await alice.call("/api/broker/backtest", { method: "POST", body: { accountId: demoAcctId, symbol: "XAUUSD", count: 300, commissionPerLot: "7", lotSize: "0.01" } });
    expect(bt.status).toBe(200);
    expect(bt.body.candleCount).toBe(300);
    expect(Number.isFinite(bt.body.netPoints)).toBe(true);
  });

  it("enforces admin lockout, CSRF, model verification, live switch confirmation, and emergency stop", async () => {
    // Non-admin denied
    expect((await alice.call("/api/admin/overview")).status).toBe(401);

    // 5 wrong attempts (401) then 6th returns 429 even with right code
    const attacker = new BrowserClient("203.0.113.50");
    for (let i = 0; i < 5; i++) {
      const r = await attacker.call("/api/admin/unlock", { method: "POST", body: { code: "wrong-code" } });
      expect(r.status).toBe(401);
    }
    const locked = await attacker.call("/api/admin/unlock", { method: "POST", body: { code: process.env.ADMIN_ACCESS_CODE! } });
    expect(locked.status).toBe(429);

    // Admin unlocks from a different IP
    const admin = new BrowserClient("198.51.100.99");
    const ok = await admin.call("/api/admin/unlock", { method: "POST", body: { code: process.env.ADMIN_ACCESS_CODE! } });
    expect(ok.status).toBe(200);

    const overview = await admin.call("/api/admin/overview");
    expect(overview.status).toBe(200);
    const models = overview.body.models as { modelId: string }[];
    expect(models.every((m) => ["gpt-6-luna", "gpt-6.2-sol", "gemini-4-hydrogen"].includes(m.modelId))).toBe(true);

    // Add unavailable model rejected; verified live model accepted and testable
    expect((await admin.call("/api/admin/models", { method: "POST", body: { provider: "openai", modelId: "not-real-999" } })).status).toBe(400);
    expect((await admin.call("/api/admin/models", { method: "POST", body: { provider: "openai", modelId: "gpt-6.2-sol", priceIn: "2", priceOut: "10" } })).status).toBe(200);
    const ov2 = await admin.call("/api/admin/overview");
    const sol = (ov2.body.models as { modelId: string; id: string }[]).find((m) => m.modelId === "gpt-6.2-sol")!;
    const testRes = await admin.call("/api/admin/models/test", { method: "POST", body: { id: sol.id } });
    expect(testRes.body.ok).toBe(true);
    primaryModelDbId = sol.id;

    // Live switch requires typed confirmation
    expect((await admin.call("/api/admin/settings", { method: "POST", body: { liveTradingEnabled: true } })).status).toBe(400);
    expect((await admin.call("/api/admin/settings", { method: "POST", body: { liveTradingEnabled: true, confirmText: "ENABLE LIVE TRADING" } })).status).toBe(200);

    // Connect a LIVE account and verify gate now requires confirmLive
    const liveConn = await alice.call("/api/broker/connect", { method: "POST", body: { login: "99999999", password: "LivePass123", server: "Exness-MT5Real9" } });
    const liveAcct = String(liveConn.body.accountId);
    for (const a of mock.accounts.values()) if (a.id === liveAcct) a.state = "ready";
    const noConfirm = await alice.call("/api/broker/orders/market", {
      method: "POST", body: { accountId: liveAcct, symbol: "XAUUSD", side: "buy", volume: "0.01", stopLoss: "1990.00", idempotencyKey: crypto.randomUUID() },
    });
    expect(noConfirm.body.ok).toBe(false);

    // Emergency stop always blocks new orders immediately
    const es = await admin.call("/api/admin/emergency-stop", { method: "POST", body: { action: "engage", closePositions: true } });
    expect(es.body.ok).toBe(true);
    const blockedByEs = await alice.call("/api/broker/orders/market", {
      method: "POST", body: { accountId: liveAcct, symbol: "XAUUSD", side: "buy", volume: "0.01", stopLoss: "1990.00", confirmLive: true, idempotencyKey: crypto.randomUUID() },
    });
    expect(blockedByEs.body.ok).toBe(false);
    expect(blockedByEs.body.code).toBe("RISK_BLOCKED");
    await admin.call("/api/admin/emergency-stop", { method: "POST", body: { action: "release" } });
    await admin.call("/api/admin/settings", { method: "POST", body: { liveTradingEnabled: false } });
  });

  it("disconnect calls fxapis disconnect, erases credentials there, and reports Disconnected", async () => {
    const r = await alice.call("/api/broker/disconnect", { method: "POST", body: { accountId: demoAcctId } });
    expect(r.body.disconnected).toBe(true);
    expect(r.body.credentialsRemoved).toBe(true);
    for (const a of mock.accounts.values()) if (a.id === demoAcctId) expect(a.password).toBe("");

    const live = await alice.call(`/api/broker/live?accountId=${demoAcctId}`);
    expect(live.body.status).toBe("Disconnected");
    expect(live.body.positions).toHaveLength(0);
  });
});
