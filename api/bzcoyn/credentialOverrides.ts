/**
 * Owner-saved broker credentials. Override Render env vars when set.
 * Values stay on the server. The browser only ever sees the last 4 characters.
 */
import { getKv, getServerSecret, saveServerSecret, setKv } from "./store";

export interface CredentialOverrides {
  tickwireApiKey?: string;
  tickwireTradingKey?: string;
  tickwireAccountId?: string;
  fiveSocketKey?: string;
  fiveSocketAccountId?: string;
}

let overrides: CredentialOverrides = {};

export function credentialOverrides(): CredentialOverrides {
  return overrides;
}

export function last4(value: string | undefined): string | null {
  if (!value) return null;
  return value.slice(-4);
}

export async function loadCredentialOverrides(): Promise<void> {
  const ids = await getKv<{ tickwireAccountId?: string; fiveSocketAccountId?: string }>("broker_ids").catch(() => null);
  const tickwireApiKey = await getServerSecret("TICKWIRE_API_KEY").catch(() => null);
  const tickwireTradingKey = await getServerSecret("TICKWIRE_TRADING_API_KEY").catch(() => null);
  const fiveSocketKey = await getServerSecret("FIVESOCKET_KEY").catch(() => null);
  overrides = {
    tickwireApiKey: tickwireApiKey || undefined,
    tickwireTradingKey: tickwireTradingKey || undefined,
    fiveSocketKey: fiveSocketKey || undefined,
    tickwireAccountId: ids?.tickwireAccountId || undefined,
    fiveSocketAccountId: ids?.fiveSocketAccountId || undefined,
  };
}

export async function saveCredentialOverrides(patch: CredentialOverrides): Promise<void> {
  if (patch.tickwireApiKey) await saveServerSecret("TICKWIRE_API_KEY", patch.tickwireApiKey);
  if (patch.tickwireTradingKey) await saveServerSecret("TICKWIRE_TRADING_API_KEY", patch.tickwireTradingKey);
  if (patch.fiveSocketKey) await saveServerSecret("FIVESOCKET_KEY", patch.fiveSocketKey);
  const ids = {
    tickwireAccountId: patch.tickwireAccountId || overrides.tickwireAccountId,
    fiveSocketAccountId: patch.fiveSocketAccountId || overrides.fiveSocketAccountId,
  };
  if (patch.tickwireAccountId || patch.fiveSocketAccountId) await setKv("broker_ids", ids);
  overrides = {
    ...overrides,
    ...Object.fromEntries(Object.entries(patch).filter(([, v]) => typeof v === "string" && v.trim())),
    tickwireAccountId: ids.tickwireAccountId,
    fiveSocketAccountId: ids.fiveSocketAccountId,
  };
}
