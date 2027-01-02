/** Board copy for why the robot is not opening a trade. Display only. */
export function idleReason(opts: {
  running: boolean;
  phase?: string | null;
  lastTickAt?: string | null;
  now?: number;
}): string {
  if (!opts.running) return "Start the robot to scan FX Vol 20, FX Vol 60, FlipX 4, and FlipX 5.";
  const phase = (opts.phase || "").trim();
  if (phase.includes("Daily loss reached")) return "Daily loss reached. Set a new amount to continue.";
  if (phase.includes("Profit target reached")) return "Profit target reached. Set a new amount to continue.";
  if (phase.startsWith("Account check:") || /broker|account information unavailable/i.test(phase)) return phase;
  const tickAt = opts.lastTickAt ? Date.parse(opts.lastTickAt) : Number.NaN;
  const now = opts.now ?? Date.now();
  if (!Number.isFinite(tickAt) || now - tickAt > 20_000) return "Robot check delayed. The last scan did not finish on time; retrying.";
  if (phase) return phase;
  return "Scanning the four pairs.";
}
