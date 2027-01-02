/**
 * Decision context for CP Structure trades.
 * Memory is the source of truth on the live Render desk, which has no MySQL.
 * KV is mirrored when the database is reachable and ignored when it is not.
 */
import { getKv, setKv } from "./store";

export interface DecisionContext {
  id: string;
  base: string;
  symbol: string;
  side: "buy" | "sell";
  grade: "A+" | "A";
  trigger: string;
  confirmations: string[];
  missing: string[];
  conflicts: string[];
  entryType: "market" | "buy-limit" | "sell-limit";
  entryReason: string;
  stop: number;
  tp1: number;
  tp2: number;
  stopReason: string;
  targetReason: string;
  lot: number;
  barTimeMs: number;
  openedAt: string;
  tp1Hit: boolean;
  tp1PartialDone: boolean;
  closeReason: string | null;
  text: string;
}

const byId = new Map<string, DecisionContext>();
const byBase = new Map<string, DecisionContext>();

function kvKey(id: string): string {
  return `coyn_decision:${id}`;
}

export function rememberDecision(ctx: DecisionContext): void {
  byId.set(ctx.id, ctx);
  byBase.set(ctx.base, ctx);
  void setKv(kvKey(ctx.id), ctx).catch(() => undefined);
}

export function decisionForPosition(id: string): DecisionContext | null {
  return byId.get(String(id)) ?? null;
}

export function decisionForBase(base: string): DecisionContext | null {
  return byBase.get(base) ?? null;
}

export function markTp1(id: string, partialDone: boolean): void {
  const cur = byId.get(String(id));
  if (!cur) return;
  const next = { ...cur, tp1Hit: true, tp1PartialDone: partialDone };
  rememberDecision(next);
}

export function markClosed(id: string, reason: string): void {
  const cur = byId.get(String(id));
  if (!cur) return;
  rememberDecision({ ...cur, closeReason: reason });
}

export async function loadDecision(id: string): Promise<DecisionContext | null> {
  const mem = byId.get(String(id));
  if (mem) return mem;
  const saved = await getKv<DecisionContext>(kvKey(id)).catch(() => null);
  if (saved && saved.id) {
    byId.set(saved.id, saved);
    byBase.set(saved.base, saved);
    return saved;
  }
  return null;
}

export function publicDecision(ctx: DecisionContext | null): Record<string, unknown> | null {
  if (!ctx) return null;
  return {
    grade: ctx.grade,
    trigger: ctx.trigger,
    confirmations: ctx.confirmations,
    missing: ctx.missing,
    conflicts: ctx.conflicts,
    entryType: ctx.entryType,
    entryReason: ctx.entryReason,
    stopReason: ctx.stopReason,
    targetReason: ctx.targetReason,
    tp1: ctx.tp1,
    tp2: ctx.tp2,
    tp1Hit: ctx.tp1Hit,
    closeReason: ctx.closeReason,
    text: ctx.text,
  };
}

export function resetDecisions(): void {
  byId.clear();
  byBase.clear();
}

export function bindDecisionId(tempId: string, positionId: string): void {
  const cur = byId.get(tempId) || [...byId.values()].find((d) => d.id === tempId);
  if (!cur) return;
  byId.delete(tempId);
  rememberDecision({ ...cur, id: positionId });
}
