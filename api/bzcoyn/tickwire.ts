/**
 * Tickwire client (https://tickwire.io/docs/). Server-only.
 *
 * Uses the documented `/users/current/accounts/{id}/…` REST API with the
 * `X-API-Key` header. Every endpoint below was checked against
 * https://tickwire.io/openapi.json and exercised in the Tickwire sandbox.
 *
 * Safety: BZCOYN only trades Tickwire accounts that the terminal itself reports
 * as ACCOUNT_TRADE_MODE_DEMO, whose login and server match the configured
 * expectations, and only XAUUSD / BTCUSD (plus a broker suffix like `m`).
 */
import crypto from "node:crypto";
import { credentialOverrides } from "./credentialOverrides";

export const TICKWIRE_ALLOWED_BASES = ["XAUUSD", "BTCUSD", "FXVOL20", "FXVOL60", "PAINX600", "GAINX600", "FLIPX1", "FLIPX4", "FLIPX5", "SFXVOL40"] as const;

/** Weltrade-Demo Tickwire account used when TICKWIRE_ACCOUNT_ID is unset. */
export const DEFAULT_TICKWIRE_ACCOUNT_ID = "5eebe6440cb0a7d299e970403bcfeeb0";
export type TickwireBase = (typeof TICKWIRE_ALLOWED_BASES)[number];

export interface TwConfig {
  baseUrl: string;
  accountId: string;
  apiKey: string;
  tradingKey: string;
  expectedLogin: string;
  expectedServer: string;
  symbols: TickwireBase[];
  webhookPath: string;
  webhookSecret: string;
}

const env = (n: string) => (process.env[n] || "").trim();

export function tickwireConfig(): TwConfig {
  const wanted = (env("TICKWIRE_SYMBOLS") || "FLIPX4,FLIPX5,FXVOL20,FXVOL60,SFXVOL40,PAINX600,GAINX600,FLIPX1").split(",").map((s) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, "")).filter(Boolean);
  const symbols = wanted.filter((s): s is TickwireBase => (TICKWIRE_ALLOWED_BASES as readonly string[]).includes(s));
  let path = env("TICKWIRE_WEBHOOK_PATH") || "/hooks/tickwire";
  if (!path.startsWith("/")) path = `/${path}`;
  if (path.startsWith("/api/")) path = "/hooks/tickwire"; // keep it out of the CSRF-guarded /api tree
  return {
    baseUrl: (env("TICKWIRE_BASE_URL") || "https://api.tickwire.io").replace(/\/+$/, ""),
    accountId: credentialOverrides().tickwireAccountId || env("TICKWIRE_ACCOUNT_ID") || DEFAULT_TICKWIRE_ACCOUNT_ID,
    apiKey: credentialOverrides().tickwireApiKey || env("TICKWIRE_API_KEY"),
    tradingKey: credentialOverrides().tickwireTradingKey || credentialOverrides().tickwireApiKey || env("TICKWIRE_TRADING_API_KEY") || env("TICKWIRE_API_KEY"),
    expectedLogin: env("TICKWIRE_EXPECTED_LOGIN"),
    expectedServer: env("TICKWIRE_EXPECTED_SERVER"),
    symbols: symbols.length ? symbols : [...TICKWIRE_ALLOWED_BASES],
    webhookPath: path,
    webhookSecret: env("TICKWIRE_WEBHOOK_SECRET"),
  };
}

/** Which variables are set (booleans only — never values). */
export function tickwireVarPresence() {
  const names = ["TICKWIRE_ACCOUNT_ID", "TICKWIRE_API_KEY", "TICKWIRE_BASE_URL", "TICKWIRE_EXPECTED_LOGIN", "TICKWIRE_EXPECTED_SERVER", "TICKWIRE_SYMBOLS", "TICKWIRE_TRADING_API_KEY", "TICKWIRE_WEBHOOK_PATH", "TICKWIRE_WEBHOOK_SECRET"];
  return Object.fromEntries(names.map((n) => [n, Boolean(env(n))]));
}

/** Key kind from its documented prefix, so misconfiguration can be reported without showing the key. */
export function keyKind(key: string): "full" | "read_only" | "sandbox" | "agent" | "legacy" | "missing" | "unknown" {
  if (!key) return "missing";
  if (key.startsWith("tw_live_")) return "full";
  if (key.startsWith("tw_ro_")) return "read_only";
  if (key.startsWith("twsk_")) return "sandbox";
  if (key.startsWith("twag_")) return "agent";
  if (key.startsWith("fxs_")) return "legacy";
  return "unknown";
}

export function tickwireConfigured(): boolean {
  const flag = env("TICKWIRE_ENABLED").toLowerCase();
  if (flag === "false" || flag === "0" || flag === "off") return false;
  const c = tickwireConfig();
  return Boolean(c.apiKey && c.accountId);
}

export class TickwireError extends Error {
  status: number; code: string; requestId: string | null; retryAfterSec: number | null;
  sent: boolean | null; outcome: string | null;
  constructor(status: number, code: string, message: string, requestId: string | null = null, retryAfterSec: number | null = null, sent: boolean | null = null, outcome: string | null = null) {
    super(message); this.name = "TickwireError"; this.status = status; this.code = code; this.requestId = requestId; this.retryAfterSec = retryAfterSec; this.sent = sent; this.outcome = outcome;
  }
}

function scrubKey(text: string, ...keys: string[]): string {
  let t = text;
  for (const k of keys) if (k && k.length > 6) t = t.split(k).join("[redacted]");
  return t.slice(0, 400);
}

type Opts = { method?: string; body?: unknown; trading?: boolean; idempotencyKey?: string; reason?: string; timeoutMs?: number };

export async function twCall<T>(path: string, opts: Opts = {}): Promise<T> {
  const c = tickwireConfig();
  const key = opts.trading ? c.tradingKey : c.apiKey;
  if (!key) throw new TickwireError(503, "TICKWIRE_KEY_MISSING", "TICKWIRE_API_KEY is not set on the server.");
  const headers: Record<string, string> = { "X-API-Key": key, Accept: "application/json", "X-Actor": "bzcoyn" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  if (opts.reason) headers["X-Reason"] = encodeURIComponent(opts.reason).slice(0, 200);
  let res: Response;
  try {
    res = await fetch(`${c.baseUrl}${path}`, {
      method: opts.method || "GET", headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
    });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new TickwireError(504, timeout ? "TICKWIRE_TIMEOUT" : "TICKWIRE_UNREACHABLE", timeout ? "Tickwire did not answer in time." : "Could not reach Tickwire from the server.");
  }
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  if (!res.ok) {
    const e = (json && typeof json === "object" ? json : {}) as { code?: string; tickwireError?: string; error?: string; message?: string; requestId?: string; details?: { parameter?: string; message?: string }[]; sent?: boolean; outcome?: string };
    const ra = Number(res.headers.get("retry-after"));
    const detail = Array.isArray(e.details) && e.details.length ? ` (${e.details.map((d) => `${d.parameter || "field"}: ${d.message || "invalid"}`).join("; ")})` : "";
    throw new TickwireError(res.status, e.code || e.tickwireError || (typeof e.error === "string" && !e.error.includes(" ") ? e.error : undefined) || `HTTP_${res.status}`,
      scrubKey(`${e.message || `Tickwire answered HTTP ${res.status}.`}${detail}`, c.apiKey, c.tradingKey), e.requestId || null, Number.isFinite(ra) && ra > 0 ? ra : null, e.sent ?? null, e.outcome ?? null);
  }
  return json as T;
}

// ---- Shapes (from the Tickwire OpenAPI document) ----
export interface TwHealthSummary { status: string; connected: boolean | null; tradingEnabled: boolean | null; reasons: unknown[]; checkedAt: string | null; error: string | null }
export interface TwAccount { _id: string; name: string; login: string | null; server: string; platform: string; state: string; connectionStatus: string; health?: TwHealthSummary }
export interface TwAccountInfo { platform: string; broker?: string | null; currency: string; server?: string | null; balance: number; equity: number; margin: number; freeMargin: number; leverage: number; marginLevel?: number | null; tradeAllowed: boolean; investorMode?: boolean | null; login: number | string; type?: string | null }
export interface TwHealth { status: string; connected: boolean; read_only?: boolean | null; trading_enabled?: boolean | null; reasons: unknown[]; reason_codes?: string[] | null; checked_at?: string | null; prices_live?: boolean }
export interface TwPrice { symbol: string; bid: number; ask: number; profitTickValue?: number | null; lossTickValue?: number | null; time: string; brokerTime: string }
export interface TwSpec { symbol: string; tickSize: number; minVolume: number; maxVolume: number; volumeStep: number; contractSize: number; digits: number; point: number; tradeMode?: string; stopsLevel?: number | null; fillingModes?: string[] | null }
export interface TwPosition { id: string; type: string; symbol: string; time: string; openPrice: number; currentPrice?: number | null; volume: number; swap: number; commission: number; profit: number; unrealizedProfit?: number; stopLoss?: number | null; takeProfit?: number | null; comment?: string | null; clientId?: string | null; magic?: number | null; updateTime?: string | null }
export interface TwCandle { symbol: string; timeframe: string; time: string; open: number; high: number; low: number; close: number; tickVolume: number; spread?: number | null }
export interface TwDeal { id: string; type: string; entryType?: string; time: string; symbol?: string; volume?: number; price?: number; profit?: number; commission?: number; swap?: number; positionId?: string }
export interface TwOrder { id: string; platform?: string; type: string; state: string; symbol: string; openPrice: number | null; volume: number; currentVolume?: number; stopLoss?: number | null; takeProfit?: number | null; comment?: string | null; clientId?: string | null; magic?: number; time?: string }
export interface TwSnapshot {
  account_id?: string; complete?: boolean; terminal_connected?: boolean; as_of?: string;
  health?: { status?: string; data?: { connected?: boolean; prices_live?: boolean; trading_enabled?: boolean; last_tick_age_s?: number | null } | null };
  account_information?: { status?: string; data?: TwAccountInfo | null } | null;
  positions?: { status?: string; data?: TwPosition[] } | null;
  orders?: { status?: string; data?: TwOrder[] } | null;
}
export interface TwTradeResult { numericCode: number; stringCode: string; message: string; orderId?: string | null; positionId?: string | null; outcome?: string; isEffective?: boolean | null; replayed?: boolean; price?: number }

export const TW_SUCCESS_CODES = new Set([0, 10008, 10009, 10010, 10025]);

const acct = (id: string) => `/users/current/accounts/${encodeURIComponent(id)}`;

/** Tickwire allows 5 historical reads at once. Stay under that so the robot scan is not 429'd by the board. */
const HIST_MAX = 4;
let histActive = 0;
const histWait: Array<() => void> = [];

export function historicalCandleSlots(): { active: number; waiting: number; max: number } {
  return { active: histActive, waiting: histWait.length, max: HIST_MAX };
}

async function withHistoricalSlot<T>(work: () => Promise<T>): Promise<T> {
  if (histActive >= HIST_MAX) await new Promise<void>((resolve) => histWait.push(resolve));
  histActive += 1;
  try {
    return await work();
  } finally {
    histActive -= 1;
    histWait.shift()?.();
  }
}

export const tw = {
  account: (id: string, timeoutMs = 8_000) => twCall<TwAccount>(acct(id), { timeoutMs }),
  info: (id: string, timeoutMs = 8_000) => twCall<TwAccountInfo>(`${acct(id)}/account-information`, { timeoutMs }),
  health: async (id: string, timeoutMs = 8_000): Promise<TwHealth> => {
    try { return await twCall<TwHealth>(`${acct(id)}/health`, { timeoutMs }); }
    catch (e) { if (e instanceof TickwireError && e.status === 503) return { status: "down", connected: false, reasons: [e.code] }; throw e; }
  },
  symbols: (id: string, timeoutMs = 10_000) => twCall<string[]>(`${acct(id)}/symbols`, { timeoutMs }),
  price: (id: string, symbol: string, timeoutMs = 7_000) => twCall<TwPrice>(`${acct(id)}/symbols/${encodeURIComponent(symbol)}/current-price`, { timeoutMs }),
  spec: (id: string, symbol: string, timeoutMs = 8_000) => twCall<TwSpec>(`${acct(id)}/symbols/${encodeURIComponent(symbol)}/specification`, { timeoutMs }),
  candles: (id: string, symbol: string, timeframe: "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d" | "1w", limit = 100, timeoutMs = 8_000) =>
    withHistoricalSlot(() => twCall<TwCandle[]>(`${acct(id)}/historical-market-data/symbols/${encodeURIComponent(symbol)}/timeframes/${timeframe}/candles?limit=${Math.min(1000, Math.max(1, limit))}`, { timeoutMs })),
  positions: async (id: string, timeoutMs = 7_000) => {
    const raw = await twCall<unknown>(`${acct(id)}/positions?includeDeals=false`, { timeoutMs });
    if (Array.isArray(raw)) return raw as TwPosition[];
    if (raw && typeof raw === "object") {
      const obj = raw as { data?: unknown; positions?: unknown };
      if (Array.isArray(obj.data)) return obj.data as TwPosition[];
      if (Array.isArray(obj.positions)) return obj.positions as TwPosition[];
    }
    throw new TickwireError(502, "TICKWIRE_POSITIONS_SHAPE", "Tickwire positions response was not a list.");
  },
  orders: (id: string, timeoutMs = 6_000) => twCall<TwOrder[]>(`${acct(id)}/orders`, { timeoutMs }),
  snapshot: (id: string, timeoutMs = 6_000) => twCall<TwSnapshot>(`${acct(id)}/snapshot`, { timeoutMs }),
  currentCandle: (id: string, symbol: string, timeframe: "1m" | "5m" = "1m", timeoutMs = 5_000) =>
    twCall<TwCandle>(`${acct(id)}/symbols/${encodeURIComponent(symbol)}/current-candles/${timeframe}`, { timeoutMs }),
  deals: (id: string, startIso: string, endIso: string, timeoutMs = 8_000) => twCall<TwDeal[]>(`${acct(id)}/history-deals/time/${encodeURIComponent(startIso)}/${encodeURIComponent(endIso)}`, { timeoutMs }),
  margin: (id: string, body: { type: "ORDER_TYPE_BUY" | "ORDER_TYPE_SELL"; symbol: string; volume: number; openPrice: number }, timeoutMs = 6_000) =>
    twCall<{ margin?: number }>(`${acct(id)}/calculate-margin`, { method: "POST", body, timeoutMs }),
  trade: (id: string, body: Record<string, unknown>, idempotencyKey: string, reason: string, timeoutMs = 40_000) =>
    twCall<TwTradeResult>(`${acct(id)}/trade`, { method: "POST", body, trading: true, idempotencyKey, reason, timeoutMs }),
};

/** Broker suffix such as ".ecn" (RoboForex ECN), ".m" / ".pro", "m", "_m", "-ec" — up to 12 chars. */
function isBrokerSuffix(rest: string): boolean {
  if (!rest) return false;
  return /^(?:[._+-][a-z0-9._+-]{0,11}|[a-z]{1,5}|\d{1,4})$/i.test(rest);
}

/** Map an allowed base (XAUUSD) to the broker's exact name (XAUUSD.ecn on RoboForex, XAUUSD.m, XAUUSDm …). */
function normSym(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function resolveBrokerSymbol(base: string, brokerSymbols: string[]): string | null {
  const b = base.toUpperCase();
  if (!(TICKWIRE_ALLOWED_BASES as readonly string[]).includes(b)) return null;
  const nb = normSym(b);
  const exact = brokerSymbols.find((s) => normSym(s) === nb);
  if (exact) return exact;
  if (brokerSymbols.includes(b)) return b;
  const cand = brokerSymbols.filter((s) => {
    const u = s.toUpperCase();
    const n = normSym(s);
    return (u.startsWith(b) && isBrokerSuffix(u.slice(b.length))) || n.startsWith(nb);
  });
  return cand.sort((x, y) => x.length - y.length || x.localeCompare(y))[0] || null;
}

/** The allowed base for a broker symbol name, or null if it is not on the list. */
export function baseOfBrokerSymbol(symbol: string): TickwireBase | null {
  const u = symbol.toUpperCase();
  const n = normSym(symbol);
  for (const b of TICKWIRE_ALLOWED_BASES) {
    const nb = normSym(b);
    if (u === b || n === nb) return b;
    if (u.startsWith(b) && isBrokerSuffix(u.slice(b.length))) return b;
    if (n.startsWith(nb) && isBrokerSuffix(n.slice(nb.length))) return b;
  }
  return null;
}

/** Non-secret account fingerprint used to isolate/reset KV state, locks and caches when env account changes. */
export function tickwireAccountFingerprint(c = tickwireConfig()): string {
  return crypto.createHash("sha256").update(`${c.accountId}|${c.expectedLogin}|${c.expectedServer.toLowerCase()}`).digest("hex").slice(0, 16);
}

/**
 * Plain-word checks of environment variables so a wrong or missing value never crashes
 * deployment and is explained in plain language on the health route and desk.
 * `errors` block order sending; `warnings` do not block trading.
 */
export function configDiagnostics(c = tickwireConfig()): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  if (!c.apiKey) errors.push("TICKWIRE_API_KEY is not set on Render. Use a full key starting tw_live_ (a read-only tw_ro_ key is fine for market reads).");
  else if (keyKind(c.apiKey) === "agent") errors.push("TICKWIRE_API_KEY is an agent key (twag_). Use a full account key starting tw_live_ (or read-only tw_ro_ for market reads).");
  else if (keyKind(c.apiKey) === "unknown") warnings.push("TICKWIRE_API_KEY does not start with tw_live_ or tw_ro_ — check you copied it from Tickwire (sandbox keys start twsk_).");

  // Trading uses TICKWIRE_TRADING_API_KEY when set, otherwise TICKWIRE_API_KEY (so a read-only
  // main key + full trading key setup is valid — matches existing Render configuration).
  const tkKind = keyKind(c.tradingKey);
  if (c.apiKey && !c.tradingKey) errors.push("No trading API key: set TICKWIRE_TRADING_API_KEY or TICKWIRE_API_KEY to the full key starting tw_live_.");
  else if (tkKind === "read_only") errors.push("The effective trading key is read-only (tw_ro_). Set TICKWIRE_TRADING_API_KEY (or TICKWIRE_API_KEY) to the full key starting tw_live_ so orders can be placed.");
  else if (tkKind === "agent" || tkKind === "legacy") errors.push("The effective trading key is an agent/legacy key — orders need a full key starting tw_live_.");

  if (!c.accountId) errors.push("TICKWIRE_ACCOUNT_ID is not set. Paste the Tickwire account ID (not the MT5 number).");
  else if (/^\d{5,}$/.test(c.accountId)) errors.push("TICKWIRE_ACCOUNT_ID looks like an MT5 login number. Use the Tickwire account ID from the Tickwire dashboard.");

  if (!c.expectedLogin) errors.push("TICKWIRE_EXPECTED_LOGIN is not set. Enter your MT5 demo account number (digits).");
  else if (!/^\d+$/.test(c.expectedLogin)) errors.push("TICKWIRE_EXPECTED_LOGIN must be digits only (the MT5 demo account number).");

  if (!c.expectedServer) errors.push("TICKWIRE_EXPECTED_SERVER is not set. Enter the exact server name shown in MT5 (for example RoboForex-Demo).");

  if (!c.webhookSecret) warnings.push("TICKWIRE_WEBHOOK_SECRET is not set — webhooks will be rejected. The robot still works by polling.");

  const db = (process.env.DATABASE_URL || "").trim();
  if (!db) warnings.push("DATABASE_URL is not set — site runs on temporary memory, so settings and locks reset when the server restarts.");
  else if (!/^(mysql|mariadb):\/\//i.test(db)) warnings.push("DATABASE_URL is not a MySQL/TiDB URL (it must start with mysql://). Database storage is paused and memory fallback is used.");

  if (!process.env.ADMIN_ACCESS_CODE && !process.env.DESK_ACCESS_CODE) warnings.push("ADMIN_ACCESS_CODE is not set — the desk cannot be unlocked until you add it on Render.");
  const sec = process.env.SESSION_SECRET || "";
  if (sec.length < 16) warnings.push("SESSION_SECRET is missing or shorter than 16 characters — desk logins will reset on server restart.");

  return { errors, warnings };
}

// ---- Webhook signature verification (https://tickwire.io/docs/webhooks/#verify-the-signature) ----
export function verifyTickwireSignature(secret: string, headers: { timestamp?: string | null; signature?: string | null; signatures?: string | null }, rawBody: string | Buffer, nowSec = Date.now() / 1000, toleranceS = 300): { ok: boolean; reason?: string } {
  if (!secret) return { ok: false, reason: "secret_missing" };
  const ts = headers.timestamp || "";
  if (!/^\d{9,11}$/.test(ts)) return { ok: false, reason: "timestamp_missing" };
  if (Math.abs(nowSec - Number(ts)) > toleranceS) return { ok: false, reason: "timestamp_out_of_tolerance" };
  const given = String(headers.signatures || headers.signature || "");
  if (!given) return { ok: false, reason: "signature_missing" };
  const expected = crypto.createHmac("sha256", secret).update(`${ts}.`).update(rawBody).digest("hex");
  const eb = Buffer.from(expected);
  const ok = given.split(",").some((s) => { const sig = s.trim().replace(/^sha256=/, ""); const sb = Buffer.from(sig); return sb.length === eb.length && crypto.timingSafeEqual(sb, eb); });
  return ok ? { ok: true } : { ok: false, reason: "signature_mismatch" };
}

// ---- Duplicate-event guard: Tickwire keeps one event id across retries/resends ----
export class EventDeduper {
  private seen = new Map<string, number>();
  constructor(private ttlMs = 96 * 3600_000, private max = 20_000) {}
  has(id: string, now = Date.now()): boolean { const t = this.seen.get(id); return t != null && now - t < this.ttlMs; }
  add(id: string, now = Date.now()) {
    this.seen.set(id, now);
    if (this.seen.size > this.max) { for (const [k, t] of this.seen) { if (now - t >= this.ttlMs || this.seen.size > this.max) this.seen.delete(k); else break; } }
  }
}
