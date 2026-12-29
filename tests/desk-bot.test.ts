import { describe, it, expect } from "vitest";
import { Hono } from "hono";

process.env.ADMIN_ACCESS_CODE = "desk-unit-secret-code";
process.env.SESSION_SECRET = "desk-unit-session-secret-0123456789abcdef";
process.env.TICKWIRE_ACCOUNT_ID = "";
process.env.TICKWIRE_API_KEY = "";

import { computeFloatingProfit, publicBot, shouldEarlyProfitClose } from "../api/bzcoyn/tickwireBot";
import { DEMO_BOT_LIMITS } from "../api/bzcoyn/config";

describe("lean Eagle Way desk robot invariants", () => {
  it("enforces hard scalp caps (no 5-leg baskets, no 0.05 lot orders, daily loss active)", () => {
    expect(DEMO_BOT_LIMITS.maxLotSize).toBe(0.01);
    expect(DEMO_BOT_LIMITS.maxPerSymbol).toBe(1);
    expect(DEMO_BOT_LIMITS.maxPositions).toBeLessThanOrEqual(2);
    expect(DEMO_BOT_LIMITS.dailyLossPct).toBeGreaterThan(0);
    expect(DEMO_BOT_LIMITS.dailyLossPct).toBeLessThanOrEqual(5);
    expect(DEMO_BOT_LIMITS.maxDailyTrades).toBeGreaterThan(0);
  });

  it("public bot state reports AI veto off and exposes scalp safety rules", () => {
    const p = publicBot();
    expect(p.useAi).toBe(false);
    expect(p.rules.lotCap).toBe(0.01);
    expect(p.rules.maxPerSymbol).toBe(1);
    expect(p.rules.strategy).toContain("Eagle Way");
  });

  it("computes net floating profit including swap and commission", () => {
    expect(computeFloatingProfit([{ profit: 10, swap: -1, commission: -0.5 }, { profit: 4, swap: 0, commission: 0 }])).toBeCloseTo(12.5);
    expect(shouldEarlyProfitClose(30_000, 5, 15)).toBe(false);
    expect(shouldEarlyProfitClose(100_000, 5, 15)).toBe(false); // never close just because tiny +P&L after 90s
  });
});

describe("desk access-code session and preview safety", () => {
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
    expect(blocked.status).toBe(401);
  });

  it("blocks preview bypass when a broker IS configured, and rejects non-Eagle indices on robot start", async () => {
    process.env.TICKWIRE_API_KEY = "tw_ro_unit_test_key";
    process.env.TICKWIRE_ACCOUNT_ID = "acc-unit-test";
    try {
      const { deskRoutes } = await import("../api/routes/desk");
      const app = new Hono();
      app.route("/api/desk", deskRoutes);
      const prev = await app.request("http://localhost/api/desk/preview", { method: "POST" });
      expect(prev.status).toBe(403); // never expose preview bypass on a real linked account

      const unlock = await app.request("http://localhost/api/desk/unlock", { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.9" }, body: JSON.stringify({ code: "desk-unit-secret-code" }) });
      const { token } = await unlock.json() as { token: string };
      const badStart = await app.request("http://localhost/api/desk/bot/start", {
        method: "POST", headers: { "Content-Type": "application/json", "x-bzcoyn-desk-token": token }, body: JSON.stringify({ symbols: ["US100", "EURUSD"] }),
      });
      expect(badStart.status).toBe(422); // non-Eagle symbols rejected by route validation
      const errBody = await badStart.json() as { error: string };
      expect(errBody.error).toMatch(/XAUUSD, BTCUSD or USDJPY/);
    } finally {
      process.env.TICKWIRE_API_KEY = "";
      process.env.TICKWIRE_ACCOUNT_ID = "";
    }
  });
});
