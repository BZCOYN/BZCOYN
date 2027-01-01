/**
 * Chooses one pair from the scan. Does not change strategy entry, SL, or TP.
 * A setup is high probability only when H1 structure agrees and at least one of:
 * MSNR fired, two tools agree on the same side, or reward is at least twice the risk.
 */
export interface RankedSetup {
  base: string;
  side: "buy" | "sell";
  strategy: string;
  msnr: boolean;
  agreeCount: number;
  rr: number;
  structureOk: boolean;
}

export function isHighProbability(setup: RankedSetup): boolean {
  if (!setup.structureOk) return false;
  return setup.msnr || setup.agreeCount >= 2 || setup.rr >= 2;
}

export function setupScore(setup: RankedSetup): number {
  if (!isHighProbability(setup)) return -1;
  return (setup.msnr ? 100 : 0) + setup.agreeCount * 10 + setup.rr;
}

export function pickBestSetup<T extends RankedSetup>(setups: T[]): T | null {
  const ranked = setups.filter(isHighProbability).sort((a, b) => setupScore(b) - setupScore(a) || b.rr - a.rr);
  return ranked[0] ?? null;
}
