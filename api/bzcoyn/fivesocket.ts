/**
 * FiveSocket client. Server-only. Used when FIVESOCKET_KEY is set.
 * Docs: https://docs.fivesocket.com
 */
import { credentialOverrides } from "./credentialOverrides";

const env = (n: string) => (process.env[n] || "").trim();

export function fiveSocketConfig() {
  return {
    baseUrl: (env("FIVESOCKET_BASE_URL") || "https://api.fivesocket.com").replace(/\/+$/, ""),
    accountId: credentialOverrides().fiveSocketAccountId || env("FIVESOCKET_ACCOUNT_ID"),
    apiKey: credentialOverrides().fiveSocketKey || env("FIVESOCKET_KEY"),
    expectedLogin: env("FIVESOCKET_EXPECTED_LOGIN"),
    expectedServer: env("FIVESOCKET_EXPECTED_SERVER"),
    symbols: (env("FIVESOCKET_SYMBOLS") || "FX Vol 20,FX Vol 60,PainX 600,GainX 600,FlipX 4,FlipX 5,SFX Vol 40")
      .split(",").map((s) => s.trim()).filter(Boolean),
  };
}

export function fiveSocketConfigured(): boolean {
  const flag = env("FIVESOCKET_ENABLED").toLowerCase();
  if (flag === "false" || flag === "0" || flag === "off") return false;
  const c = fiveSocketConfig();
  return Boolean(c.apiKey && c.accountId);
}

export type FsBalance = {
  accountId: string; login: string; server: string; observedAt: string;
  balance: string; equity: string; currency: string; credit: string;
  margin: string; marginFree: string; profit: string; leverage: string;
  name: string; company: string;
};

export type FsPosition = {
  id: string; symbol: string; side: "buy" | "sell"; volume: string;
  openPrice: string; currentPrice: string; profit: string; openedAt: string;
  stopLoss?: string; takeProfit?: string; swap: string; commission?: string;
  magic: string; comment?: string;
};

async function fsGet<T>(path: string, timeoutMs = 12_000): Promise<T> {
  const c = fiveSocketConfig();
  if (!c.apiKey || !c.accountId) throw new Error("FiveSocket is not configured.");
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${c.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${c.apiKey}`, Accept: "application/json" },
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (json && typeof json === "object" && "message" in json) ? String((json as { message?: string }).message) : `FiveSocket HTTP ${res.status}`;
      throw new Error(msg);
    }
    return json as T;
  } finally {
    clearTimeout(t);
  }
}

export function fsBalance(): Promise<FsBalance> {
  const id = fiveSocketConfig().accountId;
  return fsGet<FsBalance>(`/v1/accounts/${id}/balance`);
}

export function fsPositions(): Promise<{ positions: FsPosition[] }> {
  const id = fiveSocketConfig().accountId;
  return fsGet<{ positions: FsPosition[] }>(`/v1/accounts/${id}/positions`);
}
