export interface DiscordAlert {
  title: string;
  symbol: string;
  side: string;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  mode: string;
  latencyMs: number;
}

export async function sendDiscord(webhook: string | undefined, alert: DiscordAlert): Promise<{ ok: boolean; error?: string }> {
  if (!webhook) return { ok: false, error: "DISCORD_WEBHOOK_URL not set" };
  const body = {
    embeds: [{
      title: alert.title,
      description: `${alert.side} ${alert.symbol}`,
      fields: [
        { name: "Entry", value: String(alert.entry), inline: true },
        { name: "SL", value: String(alert.stopLoss), inline: true },
        { name: "TP", value: String(alert.takeProfit), inline: true },
        { name: "Mode", value: alert.mode, inline: true },
        { name: "Latency", value: `${alert.latencyMs}ms`, inline: true },
      ],
      timestamp: new Date().toISOString(),
    }],
  };
  try {
    const r = await fetch(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return r.ok ? { ok: true } : { ok: false, error: `status ${r.status}` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "send failed" };
  }
}
