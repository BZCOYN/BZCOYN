export interface FxAccount {
  id: string;
  label: string | null;
  login: string;
  server: string;
  mode: string;
  state: string;
  stateDetail: string | null;
  problem?: { message?: string; otherServers?: string[] } | null;
  currency: string | null;
  leverage: number | null;
  tradeAllowed: boolean | null;
  brokerName: string | null;
  environment: "demo" | "contest" | "live" | null;
  tradingDisabled: boolean;
  balance: string | null;
  equity: string | null;
  profit: string | null;
}

export interface FxStatus {
  id: string;
  state: string;
  detail: string | null;
  since: string;
  mode: string;
  tradingDisabled: boolean;
}

export interface FxFigures {
  accountId: string;
  balance: string | null;
  equity: string | null;
  margin: string | null;
  freeMargin: string | null;
  marginLevel: string | null;
  profit: string | null;
  currency: string | null;
  observedAt: string | null;
  ageMs: number | null;
  source: "live" | "snapshot";
}

export interface FxPosition {
  id: string;
  brokerPositionId: string;
  symbol: string;
  side: "buy" | "sell";
  volume: string | null;
  openPrice: string | null;
  currentPrice: string | null;
  stopLoss: string | null;
  takeProfit: string | null;
  swap: string | null;
  profit: string | null;
  openedAt: string | null;
  observedAt: string;
}

export interface FxQuote {
  symbol: string;
  status: "ok" | "no_price" | "unknown_symbol";
  bid: string | null;
  ask: string | null;
  spread: number | null;
  digits: number | null;
  observedAt: string;
  ageMs: number | null;
  stale: boolean;
  marketOpen: boolean | null;
}

export interface FxCandleRaw {
  time: string;
  open: string;
  high: string;
  low: string;
  close: string;
  tickVolume: number;
  spread: number;
}

export interface FxDeal {
  id: string;
  brokerPositionId: string | null;
  symbol: string;
  dealType: string;
  entry: string | null;
  volume: string | null;
  price: string | null;
  commission: string | null;
  swap: string | null;
  profit: string | null;
  fee: string | null;
  dealtAt: string;
}

export interface FxOrder {
  id: string;
  brokerPositionId: string | null;
  symbol: string;
  side: "buy" | "sell";
  intent: string;
  volume: string | null;
  state: string;
  stateDetail: string | null;
  retcode: number | null;
  retcodeText: string | null;
  filledPrice: string | null;
  stopLoss: string | null;
  takeProfit: string | null;
  needsReconciliation: boolean;
  createdAt: string;
}

export interface FxSymbolSpec {
  name: string;
  description: string;
  digits: number | null;
  contractSize: number | null;
  volumeMin: number | null;
  volumeMax: number | null;
  volumeStep: number | null;
  tradable: boolean;
  currencyBase: string;
  currencyProfit: string;
}

export interface FxServerItem {
  name: string;
  company: string | null;
  kind: "demo" | "live" | "contest" | "unknown";
  proven: boolean;
}

export interface FxNewsEvent {
  id: string;
  title: string;
  occurredAt: string;
  currency: string;
  impact: "high" | "medium" | "low";
}

export class FxApiError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  details?: unknown;
  constructor(status: number, code: string, message: string, retryable = false, details?: unknown) {
    super(message);
    this.name = "FxApiError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
}

function scrub(text: string, secret?: string): string {
  let out = text;
  if (secret && secret.length >= 3) out = out.split(secret).join("[redacted]");
  return out.slice(0, 500);
}

export function fxapisConfigured(): boolean {
  return Boolean(process.env.FXAPIS_API_KEY && process.env.FXAPIS_API_KEY.trim());
}

async function callFx<T>(
  path: string,
  opts: { method?: string; body?: unknown; idempotencyKey?: string; timeoutMs?: number; passwordSecret?: string } = {},
): Promise<T> {
  const key = process.env.FXAPIS_API_KEY;
  if (!key) {
    throw new FxApiError(
      503,
      "FXAPIS_KEY_MISSING",
      "FXAPIS_API_KEY is not configured on this server. Add it in server secrets before connecting an MT5 account.",
      false,
    );
  }
  const base = (process.env.FXAPIS_BASE_URL || "https://api.fxapis.com").replace(/\/$/, "");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    Accept: "application/json",
  };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method: opts.method || "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 25_000),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new FxApiError(
      504,
      timedOut ? "FXAPIS_TIMEOUT" : "FXAPIS_UNREACHABLE",
      timedOut
        ? "fxapis did not respond before the timeout. Order outcome is not assumed — check the account state."
        : "Could not reach fxapis from the server. Check network connectivity.",
      timedOut,
    );
  }

  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    if (!res.ok) {
      throw new FxApiError(res.status, `HTTP_${res.status}`, `fxapis returned HTTP ${res.status} (non-JSON response).`);
    }
    throw new FxApiError(502, "BAD_UPSTREAM_JSON", "fxapis returned an unreadable response.");
  }
  if (!res.ok) {
    const e = (json.error || {}) as { code?: string; message?: string; details?: unknown };
    const code = e.code || `HTTP_${res.status}`;
    const msg = scrub(e.message || `fxapis request failed with HTTP ${res.status}.`, opts.passwordSecret);
    const retryable = code === "SEND_FAILED" || msg.toLowerCase().includes("retry shortly");
    throw new FxApiError(res.status, code, msg, retryable, e.details);
  }
  return json as T;
}

export const fx = {
  searchServers: (q: string, limit = 20) =>
    callFx<{ data: FxServerItem[] }>(`/v1/brokers/servers?q=${encodeURIComponent(q.slice(0, 64))}&limit=${limit}`),
  createAccount: (body: { login: string; password: string; server: string; mode?: string; label?: string }) =>
    callFx<{ data: FxAccount }>("/v1/accounts", {
      method: "POST",
      body: { platform: "mt5", mode: "warm_on_demand", ...body },
      timeoutMs: 35_000,
      passwordSecret: body.password,
    }),
  listAccounts: () => callFx<{ data: FxAccount[] }>("/v1/accounts", { timeoutMs: 20_000 }),
  getAccount: (id: string) => callFx<{ data: FxAccount }>(`/v1/accounts/${encodeURIComponent(id)}`),
  status: (id: string) => callFx<{ data: FxStatus }>(`/v1/accounts/${encodeURIComponent(id)}/status`),
  warm: (id: string) => callFx<{ data: { accountId: string; state: string; alreadyRunning: boolean } }>(
    `/v1/accounts/${encodeURIComponent(id)}/warm`, { method: "POST", timeoutMs: 25_000 },
  ),
  updatePassword: (id: string, password: string, server?: string) =>
    callFx<{ data: FxAccount }>(`/v1/accounts/${encodeURIComponent(id)}/password`, {
      method: "POST", body: server ? { password, server } : { password }, passwordSecret: password, timeoutMs: 35_000,
    }),
  figures: (id: string, fresh = false) =>
    callFx<{ data: FxFigures }>(`/v1/accounts/${encodeURIComponent(id)}/figures${fresh ? "?fresh=true" : ""}`),
  positions: (id: string, includeClosed = false) =>
    callFx<{ data: FxPosition[] }>(`/v1/accounts/${encodeURIComponent(id)}/positions?includeClosed=${includeClosed}`),
  quotes: (id: string, symbols: string[]) =>
    callFx<{ data: FxQuote[] }>(
      `/v1/accounts/${encodeURIComponent(id)}/quotes?symbols=${encodeURIComponent(symbols.join(","))}`,
      { timeoutMs: 15_000 },
    ),
  candles: (id: string, symbol: string, timeframe: "M1" | "M5", count = 100) =>
    callFx<{ data: { symbol: string; timeframe: string; digits: number; candles: FxCandleRaw[] } }>(
      `/v1/accounts/${encodeURIComponent(id)}/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}&count=${Math.min(1000, Math.max(1, count))}`,
      { timeoutMs: 20_000 },
    ),
  symbols: (id: string, limit = 500) =>
    callFx<{ data: FxSymbolSpec[]; meta?: { symbolCount?: number } }>(
      `/v1/accounts/${encodeURIComponent(id)}/symbols?limit=${limit}`, { timeoutMs: 25_000 },
    ),
  orders: (opts: { accountId: string; since?: string; limit?: number }) => {
    const p = new URLSearchParams({ accountId: opts.accountId, limit: String(opts.limit ?? 200) });
    if (opts.since) p.set("since", opts.since);
    return callFx<{ data: FxOrder[] }>(`/v1/orders?${p.toString()}`);
  },
  deals: (id: string, since?: string, limit = 200) => {
    const p = new URLSearchParams({ limit: String(limit) });
    if (since) p.set("since", since);
    return callFx<{ data: FxDeal[]; page?: { hasMore: boolean } }>(
      `/v1/accounts/${encodeURIComponent(id)}/deals?${p.toString()}`,
    );
  },
  marketOrder: (
    id: string,
    body: { symbol: string; side: "buy" | "sell"; volume: string; stopLoss: string; takeProfit?: string; deviationPoints?: number; comment?: string; clientOrderId?: string },
    idempotencyKey: string,
  ) =>
    callFx<{ data: FxOrder }>(`/v1/accounts/${encodeURIComponent(id)}/orders/market`, {
      method: "POST", body, idempotencyKey, timeoutMs: 45_000,
    }),
  closePosition: (id: string, positionId: string, volume: string | undefined, idempotencyKey: string) =>
    callFx<{ data: FxOrder }>(`/v1/accounts/${encodeURIComponent(id)}/positions/${encodeURIComponent(positionId)}/close`, {
      method: "POST", body: volume ? { volume } : {}, idempotencyKey, timeoutMs: 45_000,
    }),
  reconcile: (id: string) =>
    callFx<{ data: { resolved: number; stillUnknown: number } }>(`/v1/accounts/${encodeURIComponent(id)}/reconcile`, { method: "POST" }),
  disconnect: (id: string) =>
    callFx<{ data: { accountId: string; state: string; credentialsRemoved: boolean } }>(
      `/v1/accounts/${encodeURIComponent(id)}/disconnect`, { method: "POST", timeoutMs: 30_000 },
    ),
  healthz: () => callFx<{ ok?: boolean }>("/healthz", { timeoutMs: 10_000 }),
  marketEvents: (fromDate: string, toDate: string, impact = "high") =>
    callFx<{ data: { events: FxNewsEvent[] } }>(
      `/v1/marketlabs/events?from=${fromDate}&to=${toDate}&impact=${impact}&currencies=USD,EUR,GBP,JPY,XAU`,
      { timeoutMs: 15_000 },
    ),
};
