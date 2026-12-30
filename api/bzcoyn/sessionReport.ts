import { getTodayDealsCached } from "./tickwireTrading";

const SAST = "Africa/Johannesburg";

function sastHour(iso: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: SAST, hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  return Number(parts.find((p) => p.type === "hour")?.value || 0);
}

/** Johannesburg session for an hour. Winter times: Asia 02-11, London 10-19, New York 15-00. */
export function sessionOf(hour: number): "Asia" | "London" | "New York" | "Overlap" | "Quiet" {
  if (hour >= 15 && hour < 19) return "Overlap";
  if (hour >= 10 && hour < 19) return "London";
  if (hour >= 15 || hour < 1) return "New York";
  if (hour >= 2 && hour < 11) return "Asia";
  return "Quiet";
}

export async function buildSessionReport() {
  const deals = await getTodayDealsCached(10_000).catch(() => []);
  const rows = deals.filter((d) => d.type === "DEAL_TYPE_BUY" || d.type === "DEAL_TYPE_SELL");
  const byPair = new Map<string, { trades: number; net: number }>();
  const bySession = new Map<string, { trades: number; net: number }>();
  for (const d of rows) {
    const pair = (d.symbol || "unknown").replace(/\..*$/, "");
    const net = (d.profit || 0) + (d.commission || 0) + (d.swap || 0);
    const p = byPair.get(pair) || { trades: 0, net: 0 };
    p.trades += 1; p.net += net; byPair.set(pair, p);
    const sess = sessionOf(sastHour(d.time));
    const s = bySession.get(sess) || { trades: 0, net: 0 };
    s.trades += 1; s.net += net; bySession.set(sess, s);
  }
  const pairs = [...byPair.entries()].map(([pair, v]) => ({ pair, trades: v.trades, net: Number(v.net.toFixed(2)) })).sort((a, b) => b.net - a.net);
  const sessions = [...bySession.entries()].map(([session, v]) => ({ session, trades: v.trades, net: Number(v.net.toFixed(2)) })).sort((a, b) => b.net - a.net);
  return {
    timezone: "Africa/Johannesburg (UTC+2)",
    sessionsNote: "Asia 02:00-11:00, London 10:00-19:00, New York 15:00-00:00, Overlap 15:00-19:00 SAST.",
    bestPair: pairs[0]?.pair || null,
    bestSession: sessions[0]?.session || null,
    sourceNote: "Every trade line in Bot activity ends with · Grok or · Robot. Grok means the AI was online and allowed it. Robot means rules only, or the API was offline.",
    pairs,
    sessions,
  };
}
