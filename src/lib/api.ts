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

export async function apiFetch<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  headers.set("Accept", "application/json");
  headers.set("x-bzcoyn-device", deviceId());
  if (init.method && init.method.toUpperCase() !== "GET") {
    headers.set("x-bzcoyn-request", "1");
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  }
  const res = await fetch(path, { ...init, headers, credentials: "include" });
  let body: Record<string, unknown> = {};
  const text = await res.text();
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
  return n > 0 ? "text-[#4f9dff]" : "text-[#ff5d6d]";
}
