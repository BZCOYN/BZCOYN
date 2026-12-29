export class ApiClientError extends Error {
  status: number;
  code?: string;
  retryAfterSec?: number;
  payload?: Record<string, unknown>;
  constructor(message: string, status: number, code?: string, retryAfterSec?: number, payload?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
    this.payload = payload;
  }
}

const DEVICE_KEY = "bzcoyn_device";
const DESK_TOKEN_KEY = "bzcoyn_desk_token";

export function getDeskToken(): string | null {
  try { const t = localStorage.getItem(DESK_TOKEN_KEY); return t && t.length > 20 ? t : null; } catch { return null; }
}
export function setDeskToken(token: string | null) {
  try {
    if (token) localStorage.setItem(DESK_TOKEN_KEY, token);
    else localStorage.removeItem(DESK_TOKEN_KEY);
  } catch { /* private mode */ }
}

export function deviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_KEY);
    if (existing && existing.length >= 20) return existing;
    const id = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return "local-device";
  }
}

export type ApiFetchInit = RequestInit & { timeoutMs?: number };

export async function apiFetch<T = unknown>(path: string, init: ApiFetchInit = {}): Promise<T> {
  const { timeoutMs = 15_000, ...rest } = init;
  const headers = new Headers(rest.headers || {});
  headers.set("Accept", "application/json");
  headers.set("x-bzcoyn-device", deviceId());
  const deskToken = getDeskToken();
  if (deskToken && !headers.has("x-bzcoyn-desk-token")) headers.set("x-bzcoyn-desk-token", deskToken);
  const method = (rest.method || "GET").toUpperCase();
  if (method !== "GET") {
    headers.set("x-bzcoyn-request", "1");
    if (rest.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const callerSignal = rest.signal;
  const onCallerAbort = () => ctrl.abort();
  if (callerSignal) {
    if (callerSignal.aborted) ctrl.abort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  let res: Response;
  let text: string;
  try {
    res = await fetch(path, { ...rest, method: rest.method, headers, credentials: "include", signal: ctrl.signal });
    text = await res.text();
  } catch (e) {
    if (callerSignal?.aborted) throw e;
    throw new ApiClientError("Request timed out — still connected, retrying automatically.", 0, "CLIENT_TIMEOUT");
  } finally {
    clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
  }
  let body: Record<string, unknown> = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }
  if (!res.ok) {
    throw new ApiClientError(
      typeof body.error === "string" ? body.error : typeof body.message === "string" ? body.message : `Request failed (HTTP ${res.status})`,
      res.status,
      typeof body.code === "string" ? body.code : undefined,
      typeof body.retryAfterSec === "number" ? body.retryAfterSec : undefined,
      body,
    );
  }
  return body as T;
}

export function fmtNum(v: string | number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || v === "") return "\u2014";
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return "\u2014";
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtSigned(v: string | number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || v === "") return "\u2014";
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return "\u2014";
  return `${n > 0 ? "+" : ""}${fmtNum(n, digits)}`;
}

export function pnlColor(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "text-white";
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return "text-white";
  return n > 0 ? "text-[#00F48E]" : "text-[#ff5d6d]";
}
