import type { Bar } from "./types";

export const BUILD_END = "2020-01-01";
export const TEST_END = "2026-12-31";

export interface SplitLock {
  locked: boolean;
  buildFrom: string;
  buildTo: string;
  testFrom: string;
  testTo: string;
  paramHash: string | null;
  lockedAt: string | null;
  audit: string[];
}

export function createSplitLock(): SplitLock {
  return {
    locked: true,
    buildFrom: "2010-01-01",
    buildTo: BUILD_END,
    testFrom: BUILD_END,
    testTo: TEST_END,
    paramHash: null,
    lockedAt: new Date().toISOString(),
    audit: ["split created locked"],
  };
}

export function barsInBuild(bars: Bar[], lock: SplitLock): Bar[] {
  const end = Date.parse(lock.buildTo);
  return bars.filter((b) => b.timeMs < end);
}

export function barsInTest(bars: Bar[], lock: SplitLock): Bar[] {
  if (lock.locked) return [];
  const start = Date.parse(lock.testFrom);
  const end = Date.parse(lock.testTo);
  return bars.filter((b) => b.timeMs >= start && b.timeMs <= end);
}

export function unlockTest(lock: SplitLock, paramHash: string): SplitLock {
  lock.locked = false;
  lock.paramHash = paramHash;
  lock.audit.push(`unlocked at ${new Date().toISOString()} hash ${paramHash}`);
  return lock;
}
