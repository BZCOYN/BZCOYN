import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import { verifyTickwireSignature, EventDeduper, resolveBrokerSymbol, baseOfBrokerSymbol, keyKind } from "../api/bzcoyn/tickwire";

const secret = "whsec_test_secret_123456";
const sign = (ts: string, body: string, s = secret) => "sha256=" + crypto.createHmac("sha256", s).update(`${ts}.`).update(body).digest("hex");

describe("Tickwire webhook signature", () => {
  const body = '{"id":"evt1","type":"webhook.test","data":{}}';
  const now = 1_790_161_333, ts = String(now);
  it("accepts a valid X-Tickwire-Signature", () => expect(verifyTickwireSignature(secret, { timestamp: ts, signature: sign(ts, body) }, body, now).ok).toBe(true));
  it("accepts any entry of X-Tickwire-Signatures (rotation)", () => expect(verifyTickwireSignature(secret, { timestamp: ts, signatures: `${sign(ts, body, "old_secret_xxxxxxxx")}, ${sign(ts, body)}` }, body, now).ok).toBe(true));
  it("rejects a tampered body", () => expect(verifyTickwireSignature(secret, { timestamp: ts, signature: sign(ts, body) }, body + " ", now).reason).toBe("signature_mismatch"));
  it("rejects the wrong secret", () => expect(verifyTickwireSignature(secret, { timestamp: ts, signature: sign(ts, body, "another_secret_xxxx") }, body, now).ok).toBe(false));
  it("rejects stale timestamps (replay)", () => expect(verifyTickwireSignature(secret, { timestamp: ts, signature: sign(ts, body) }, body, now + 301).reason).toBe("timestamp_out_of_tolerance"));
  it("rejects missing headers or secret", () => { expect(verifyTickwireSignature(secret, { timestamp: ts }, body, now).ok).toBe(false); expect(verifyTickwireSignature("", { timestamp: ts, signature: sign(ts, body) }, body, now).ok).toBe(false); });
});

describe("Duplicate events", () => {
  it("remembers event ids until TTL", () => { const d = new EventDeduper(1000); d.add("a", 0); expect(d.has("a", 500)).toBe(true); expect(d.has("a", 1500)).toBe(false); expect(d.has("b", 0)).toBe(false); });
});

describe("Symbol allow-list", () => {
  it("maps bases to broker names with suffixes", () => { expect(resolveBrokerSymbol("XAUUSD", ["EURUSD", "XAUUSDm", "BTCUSDm"])).toBe("XAUUSDm"); expect(resolveBrokerSymbol("BTCUSD", ["BTCUSD"])).toBe("BTCUSD"); expect(resolveBrokerSymbol("BTCUSD", ["EURUSD"])).toBeNull(); });
  it("handles JustMarkets .m symbols", () => { const js = ["EURUSD.m", "XAUUSD.m", "BTCUSD.m", "XAUEUR.m"]; expect(resolveBrokerSymbol("XAUUSD", js)).toBe("XAUUSD.m"); expect(resolveBrokerSymbol("BTCUSD", js)).toBe("BTCUSD.m"); expect(baseOfBrokerSymbol("BTCUSD.m")).toBe("BTCUSD"); expect(baseOfBrokerSymbol("EURUSD.m")).toBeNull(); });
  it("refuses anything that is not an allowed pair", () => { expect(resolveBrokerSymbol("EURUSD", ["EURUSD"])).toBeNull(); expect(baseOfBrokerSymbol("EURUSD")).toBeNull(); expect(baseOfBrokerSymbol("XAUUSDm")).toBe("XAUUSD"); expect(baseOfBrokerSymbol("XAUUSDLONGNAME")).toBeNull(); expect(resolveBrokerSymbol("FLIPX4", ["FlipX 4", "FX Vol 20"])).toBe("FlipX 4"); });
  it("classifies keys by prefix only", () => { expect(keyKind("tw_live_x")).toBe("full"); expect(keyKind("twag_x")).toBe("agent"); expect(keyKind("")).toBe("missing"); });
});
