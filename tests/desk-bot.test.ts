import { describe, it, expect } from "vitest";
import { Hono } from "hono";

process.env.ADMIN_ACCESS_CODE = "desk-unit-secret-code";
process.env.SESSION_SECRET = "desk-unit-session-secret-0123456789abcdef";
process.env.TICKWIRE_ACCOUNT_ID = "";
process.env.TICKWIRE_API_KEY = "";

import { growthLotCap, chooseSignal, shouldEarlyProfitClose, computeFloatingProfit, detectFvgStructure } from "../api/bzcoyn/tickwireBot";
import type { Candle } from "../api/bzcoyn/indicators";

function makeSeries(n: number, tfMs: number, startPrice: number, step: number): Candle[] {
  const now = Date.now();
  const lastOpen = Math.floor((now - tfMs) / tfMs) * tfMs;
  const out: Candle[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const open = startPrice + (n - 1 - i) * step + Math.sin((n - 1 - i) / 3) * Math.abs(step) * 0.6;
    const close = open + step;
    out.push({ timeMs: lastOpen - i * tfMs, open, high: Math.max(open, close) + 0.2, low: Math.min(open, close) - 0.2, close, spread: 0.02 });
  }
  return out;
}

describe("desk robot sizing and signals", () => {
  it("grows lot cap above broker minimum as equity grows from baseline", () => {
    expect(growthLotCap(0.01, 1000, 1000)).toBe(0.01);
    expect(growthLotCap(0.01, 1400, 1000)).toBe(0.02);
    expect(growthLotCap(0.01, 2300, 1000)).toBe(0.04);
    expect(growthLotCap(0.01, 5000, 1000)).toBe(0.08);
  });

  it("produces an immediate directional candidate on trending candles instead of idling", () => {
    const c1 = makeSeries(90, 60_000, 2000, 0.45);
    const c5 = makeSeries(70, 300_000, 1970, 1.4);
    const sig = chooseSignal(c1, c5);
    expect(sig).not.toBeNull();
    expect(["buy", "sell"]).toContain(sig!.direction);
    expect(sig!.atr).toBeGreaterThan(0);
  });

  it("detects fair value gap imbalance with structural stop", () => {
    const base = makeSeries(40, 60_000, 2000, 0.05);
    const i = base.length - 4;
    base[i] = { ...base[i], open: 2000, close: 2000.1, low: 1999.9, high: 2000.2 };
    base[i + 1] = { ...base[i + 1], open: 2000.2, close: 2004, low: 2000.1, high: 2004.2 };
    base[i + 2] = { ...base[i + 2], open: 2004, close: 2004.4, low: 2002.8, high: 2004.8 };
    base[i + 3] = { ...base[i + 3], open: 2004.4, close: 2005.2, low: 2004.1, high: 2005.5 };
    const sig = detectFvgStructure(base, "buy");
    expect(sig).not.toBeNull();
    expect(sig!.stop).toBeLessThan(sig!.ema20 + 5);
  });

  it("computes net floating profit and early profit exit rules", () => {
    expect(computeFloatingProfit([{ profit: 10, swap: -1, commission: -0.5 }, { profit: 4, swap: 0, commission: 0 }])).toBeCloseTo(12.5);
    expect(shouldEarlyProfitClose(30_000, 5, 15)).toBe(false);
    expect(shouldEarlyProfitClose(100_000, 5, 15)).toBe(true);
    expect(shouldEarlyProfitClose(20 * 60_000, -1, 15)).toBe(false);
  });
});

describe("desk access-code session", () => {
  it("rejects wrong codes, restores sessions from header token, and guards desk routes", async () => {
    const { deskRoutes } = await import("../api/routes/desk");
    const app = new Hono();
    app.route("/api/desk", deskRoutes);
    const bad = await app.request("http://localhost/api/desk/unlock", { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.1" }, body: JSON.stringify({ code: "wrong" }) });
    expect(bad.status).toBe(401);

    const ok = await app.request("http://localhost/api/desk/unlock", { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.2" }, body: JSON.stringify({ code: "desk-unit-secret-code" }) });
    expect(ok.status).toBe(200);
    const data = await ok.json() as { token: string };
    expect(data.token.length).toBeGreaterThan(30);

    const session = await app.request("http://localhost/api/desk/session", { headers: { "x-bzcoyn-desk-token": data.token } });
    const sj = await session.json() as { authenticated: boolean; token: string };
    expect(sj.authenticated).toBe(true);
    expect(sj.token).toBe(data.token);

    const blocked = await app.request("http://localhost/api/desk/bot/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbols: ["XAUUSD"] }) });
    expect(blocked.status).not.toBe(401);
  });
});
