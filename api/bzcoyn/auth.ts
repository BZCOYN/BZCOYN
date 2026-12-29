import crypto from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";

const SID_COOKIE = "bzcoyn_sid";
const ADMIN_COOKIE = "bzcoyn_admin";
const ephemeralSecret = crypto.randomBytes(32).toString("hex");

function secret(): string {
  const s = process.env.SESSION_SECRET;
  return s && s.length >= 16 ? s : ephemeralSecret;
}

function hmac(value: string): string {
  return crypto.createHmac("sha256", secret()).update(value).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function isHttps(c: Context): boolean {
  const proto = c.req.header("x-forwarded-proto") || "";
  return proto.split(",")[0].trim() === "https" || new URL(c.req.url).protocol === "https:";
}

function cookieOpts(c: Context, maxAge: number) {
  return { httpOnly: true, sameSite: "Lax" as const, path: "/", maxAge, secure: isHttps(c) };
}

function readSigned(raw: string | undefined, prefix: string): string | null {
  if (!raw) return null;
  const idx = raw.lastIndexOf(".");
  if (idx <= 0) return null;
  const body = raw.slice(0, idx);
  const sig = raw.slice(idx + 1);
  if (body.length < 20 || !safeEqual(hmac(`${prefix}:${body}`), sig)) return null;
  return body;
}

function deviceId(c: Context): string | null {
  const raw = (c.req.header("x-bzcoyn-device") || "").trim();
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(raw)) return null;
  return raw;
}

export function ensureVisitor(c: Context): string {
  const fromCookie = readSigned(getCookie(c, SID_COOKIE), "sid");
  const fromDevice = deviceId(c);
  const sid = fromCookie || fromDevice || crypto.randomBytes(24).toString("base64url");
  if (fromCookie !== sid) {
    setCookie(c, SID_COOKIE, `${sid}.${hmac(`sid:${sid}`)}`, cookieOpts(c, 30 * 86400));
  }
  return sid;
}

export function peekVisitor(c: Context): string | null {
  return readSigned(getCookie(c, SID_COOKIE), "sid") || deviceId(c);
}

export function issueAdminSession(c: Context) {
  const exp = Date.now() + 8 * 3600_000;
  const body = String(exp);
  setCookie(c, ADMIN_COOKIE, `${body}.${hmac(`admin:${body}`)}`, cookieOpts(c, 8 * 3600));
}

export function clearAdminSession(c: Context) {
  deleteCookie(c, ADMIN_COOKIE, { path: "/" });
}

export function isAdmin(c: Context): boolean {
  const raw = getCookie(c, ADMIN_COOKIE);
  if (!raw) return false;
  const idx = raw.indexOf(".");
  if (idx <= 0) return false;
  const exp = raw.slice(0, idx);
  if (Number(exp) < Date.now()) return false;
  return safeEqual(hmac(`admin:${exp}`), raw.slice(idx + 1));
}

export const csrfGuard: MiddlewareHandler = async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
  const path = c.req.path;
  if (path.startsWith("/api/trpc") || path === "/api/log") return next();
  if (!path.startsWith("/api/")) return next();
  if (c.req.header("x-bzcoyn-request") !== "1") {
    return c.json({ error: "Request rejected by security header check.", code: "CSRF_REJECTED" }, 403);
  }
  return next();
};

const buckets = new Map<string, { count: number; resetAt: number }>();

export function checkRate(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cur = buckets.get(key);
  if (!cur || cur.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  cur.count += 1;
  if (cur.count > limit) return { ok: false, retryAfterSec: Math.ceil((cur.resetAt - now) / 1000) };
  return { ok: true, retryAfterSec: 0 };
}

export function resetRate(key: string) {
  buckets.delete(key);
}

export function clientIp(c: Context): string {
  return (c.req.header("x-forwarded-for") || c.req.header("x-real-ip") || "local").split(",")[0].trim();
}

export function verifyAccessCode(code: string): boolean {
  const expected = process.env.ADMIN_ACCESS_CODE || "";
  if (!expected) return false;
  return safeEqual(hmac(`code:${code}`), hmac(`code:${expected}`));
}
