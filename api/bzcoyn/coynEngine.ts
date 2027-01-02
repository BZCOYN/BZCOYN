/**
 * Live COYN robot: five SyntX tools on user-chosen pairs, Tickwire demo execution.
 * 24h, no session/daily/lot locks. SL/TP from strategy rules, re-anchored to fill.
 */
import {
  tw, tickwireConfig, resolveBrokerSymbol, baseOfBrokerSymbol, type TwCandle, type TwPosition, type TwSpec, type TwPrice,
} from "./tickwire";
import { verifyDemoAccountCached, verifyTradingAccount, getSpecCached, modifyTickwirePosition, closeTickwirePosition, partialCloseTickwirePosition } from "./tickwireTrading";
import { cachedLoad, invalidateCache } from "./cache";
import {
  prepContext, pickStructuredSignal, liveHitsOnLastBar, reanchorStops, resampleBars, rewardRisk, STRATEGY_LABELS, STRATEGY_IDS, type Bar, type StrategyId, type SSignal,
} from "./syntxStrategies";
import { pickBestSetup, type RankedSetup } from "./setupPick";
import { gradeFromComment } from "./setupGrade";
import { correlatedAllows, dailyLossAmountAllows, exposureAllows, profitTargetReached, symbolsAllow, tradingAllowed, type AccountRiskSettings } from "./accountRisk";
import { h1Structure, structureAllows } from "./marketStructure";
import { m1RetestConfirm, pendingRetestSetup, reentryRejection, scanCoynStructure, type StructureSignal } from "./coynStructure";
import { markTp1, rememberDecision, resetDecisions } from "./coynDecision";
import { partialCloseVolume } from "./coynTrendline";
import { coynStrategyMode } from "./strategyMode";
import { getPositionsCached } from "./tickwireTrading";
import { PAIR_LABELS } from "./coynTrade";
import {
  BREAK_EVEN_R, COYN_MAGIC, KNOWN_SPECS, accountProtectLock, brokerMinStopDistance, decideBreakEven, decideProfitLock, tp1Progress,
  isCoynPosition, nextAutoLot, normalizeLot, splitLot, widenStopToBrokerMin,
} from "./coynTrade";
import { maybeAnalyzeOpportunity } from "./coynAiAdvisor";
import { TW_SUCCESS_CODES, TickwireError } from "./tickwire";
import { closedM5IsStale, coynOrderKey, parseTickwireCandleTime } from "./scanHealth";

export interface CoynLog {
  kind: "info" | "trade" | "skip" | "error";
  symbol?: string;
  text: string;
}

export interface CoynTickInput {
  symbols: string[];
  lotSize: number;
  autoLot: boolean;
  orders: number;
  balance: number;
  baselineBalance: number;
  baselineEquity: number;
  lastAutoLot: number | null;
  pairStrategies: Record<string, StrategyId[]>;
  multiOrder: boolean;
  risk: AccountRiskSettings;
  dayStartEquity: number;
  equity: number;
  margin: number;
  dailyLossAmount: number;
  maxSymbols: number;
  lossBaselineEquity: number;
  profitTarget: number;
  profitBaseline: number;
  floatingProfit: number;
  isDemo: boolean | null;
  onLog: (e: CoynLog) => void;
  onStatus: (base: string, status: string) => void;
  onPhase?: (phase: string) => void;
  onAutoLot: (lot: number) => void;
}

const lastBarByPair = new Map<string, number>();
const lastScanStatusByPair = new Map<string, string>();
let lastScanAt: string | null = null;
const lastSignalBarByStrat = new Map<string, number>();
const initialRiskByPos = new Map<string, number>();
const strategyByPos = new Map<string, string>();
const gradeByPos = new Map<string, string>();
const missingLogged = new Set<string>();
let lastSkipLog = "";
let lastSkipAt = 0;
let positionsOutageLogged = false;
let liveSetup: {
  base: string;
  symbol: string;
  side: "buy" | "sell";
  lot: number;
  stop: number;
  target: number;
  zoneLo: number;
  zoneHi: number;
  reentries: number;
  tp1: number;
  tp2: number;
} | null = null;
const waitingByPair = new Map<string, StructureSignal & { symbol: string; base: string }>();
const lastM1ByPair = new Map<string, number>();
const tp1Done = new Set<string>();

export interface PendingSignal {
  base: string;
  symbol: string;
  side: "buy" | "sell";
  grade: string;
  lot: number;
  stop: number;
  target: number;
  zoneLo: number;
  zoneHi: number;
  label: string;
  reason: string;
  createdAt: number;
  idx: number;
}

const pendingByPair = new Map<string, PendingSignal>();
const CONFIRM_MS = 15 * 60_000;

export function publicPendingSignals(): PendingSignal[] {
  return [...pendingByPair.values()];
}

export function denyPendingSignal(base: string): boolean {
  return pendingByPair.delete(base);
}

function logOnce(onLog: (e: CoynLog) => void, text: string, symbol?: string) {
  const now = Date.now();
  if (text === lastSkipLog && now - lastSkipAt < 60_000) return;
  lastSkipLog = text;
  lastSkipAt = now;
  onLog({ kind: "skip", symbol, text });
}

export function strategyForPosition(id: string): string | null {
  return strategyByPos.get(String(id)) ?? null;
}

export function gradeForPosition(id: string, comment?: string | null): string | null {
  return gradeByPos.get(String(id)) ?? gradeFromComment(comment);
}

export function lastCoynScanAt(): string | null {
  return lastScanAt;
}

export function resetCoynRuntime() {
  lastBarByPair.clear();
  lastScanStatusByPair.clear();
  lastScanAt = null;
  lastSignalBarByStrat.clear();
  initialRiskByPos.clear();
  strategyByPos.clear();
  gradeByPos.clear();
  missingLogged.clear();
  liveSetup = null;
  pendingByPair.clear();
  waitingByPair.clear();
  lastM1ByPair.clear();
  tp1Done.clear();
  resetDecisions();
}

function toBar(c: TwCandle): Bar {
  return { timeMs: parseTickwireCandleTime(c.time), open: c.open, high: c.high, low: c.low, close: c.close };
}

function closedOnly(bars: Bar[], spanMs: number, now = Date.now()): Bar[] {
  return bars.filter((b) => Number.isFinite(b.timeMs) && b.timeMs + spanMs <= now - 250).sort((a, b) => a.timeMs - b.timeMs);
}

async function loadClosed(symbol: string, tf: "1m" | "5m" | "15m" | "1h", limit: number, fresh = false): Promise<Bar[]> {
  const id = tickwireConfig().accountId;
  const span = tf === "1m" ? 60_000 : tf === "5m" ? 300_000 : tf === "15m" ? 900_000 : 3_600_000;
  const key = `tw:candles:${id}:${symbol}:${tf}:${limit}`;
  if (fresh) invalidateCache(key);
  const rows = await cachedLoad(
    key,
    8_000,
    () => tw.candles(id, symbol, tf, limit, 8_000).then((r) => r.map(toBar)),
    { timeoutMs: 9_000, staleForMs: 60_000 },
  );
  return closedOnly(rows, span).slice(-limit);
}

async function brokerSymbolList(): Promise<string[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:symbols:${id}`, 5 * 60_000, () => tw.symbols(id, 8_000), { timeoutMs: 9_000, staleForMs: 30 * 60_000 });
}

export async function resolveAccountSymbol(base: string): Promise<string | null> {
  const list = await brokerSymbolList().catch(() => [] as string[]);
  return resolveBrokerSymbol(base, list);
}

function specOrKnown(base: string, spec: TwSpec | null): { minVolume: number; volumeStep: number; maxVolume: number; digits: number; point: number; tickSize: number; stopsLevel: number | null } {
  const known = KNOWN_SPECS[base];
  return {
    minVolume: spec?.minVolume || known?.minVolume || 0.01,
    volumeStep: spec?.volumeStep || known?.volumeStep || 0.01,
    maxVolume: spec?.maxVolume || known?.maxVolume || 100,
    digits: spec?.digits ?? 2,
    point: spec?.point || (spec?.digits != null ? 10 ** -spec.digits : 0.01),
    tickSize: spec?.tickSize || spec?.point || 0.01,
    stopsLevel: spec?.stopsLevel ?? null,
  };
}

async function sendMarket(body: Record<string, unknown>, key: string): Promise<{ ok: boolean; price: number | null; positionId: string | null; message: string }> {
  const id = tickwireConfig().accountId;
  try {
    const r = await tw.trade(id, body, key, "COYN market order", 20_000);
    const ok = TW_SUCCESS_CODES.has(r.numericCode) && r.outcome !== "rejected" && r.outcome !== "unknown";
    if (ok) {
      invalidateCache(`tw:positions:${id}`);
      invalidateCache("desk:");
    }
    return { ok, price: r.price ?? null, positionId: r.positionId ?? null, message: r.message || r.stringCode };
  } catch (e) {
    const te = e instanceof TickwireError ? e : null;
    return { ok: false, price: null, positionId: null, message: te ? te.message : (e instanceof Error ? e.message : "order error") };
  }
}

function roundPx(px: number, digits: number): number {
  return Number(px.toFixed(digits));
}

async function syncManualStops(positions: TwPosition[], onLog: (e: CoynLog) => void) {
  const bySymbol = new Map<string, TwPosition[]>();
  for (const p of positions) {
    const list = bySymbol.get(p.symbol) || [];
    list.push(p);
    bySymbol.set(p.symbol, list);
  }
  for (const [symbol, list] of bySymbol) {
    const donor = list.find((p) => isCoynPosition(p) && p.stopLoss != null && p.stopLoss > 0);
    if (!donor || donor.stopLoss == null) continue;
    for (const p of list) {
      if (isCoynPosition(p)) continue;
      const side: "buy" | "sell" = String(p.type).toUpperCase().includes("SELL") ? "sell" : "buy";
      const donorSide: "buy" | "sell" = String(donor.type).toUpperCase().includes("SELL") ? "sell" : "buy";
      if (side !== donorSide) continue;
      if (p.stopLoss != null && Math.abs(p.stopLoss - donor.stopLoss) < 1e-8) continue;
      const r = await modifyTickwirePosition(String(p.id), donor.stopLoss, p.takeProfit ?? donor.takeProfit ?? null, `coyn-sync-sl-${p.id}-${Math.floor(Date.now() / 30_000)}`);
      if (r.ok) onLog({ kind: "trade", symbol, text: `Manual ${symbol} #${p.id} got the same SL ${donor.stopLoss} as the other ${symbol} trade.` });
    }
  }
}

async function maybeAutoBreakEven(positions: TwPosition[], onLog: (e: CoynLog) => void, baselineEquity: number, equity: number) {
  for (const p of positions) {
    if (!isCoynPosition(p)) continue;
    const side: "buy" | "sell" = String(p.type).toUpperCase().includes("SELL") ? "sell" : "buy";
    let spec: TwSpec | null = null;
    try { spec = await getSpecCached(p.symbol); } catch { spec = null; }
    const point = spec?.point || 0.01;
    const tick = spec?.tickSize || point;
    let spread = 0;
    let price = p.currentPrice ?? null;
    try {
      const q = await tw.price(tickwireConfig().accountId, p.symbol, 4_000);
      spread = Math.max(0, q.ask - q.bid);
      price = side === "buy" ? q.bid : q.ask;
    } catch { /* use position price */ }
    const minDist = brokerMinStopDistance(point, tick, spec?.stopsLevel, spread);
    const pos = { id: String(p.id), side, openPrice: p.openPrice, currentPrice: price, stopLoss: p.stopLoss ?? null, takeProfit: p.takeProfit ?? null };
    const setupTp1 = liveSetup && (baseOfBrokerSymbol(p.symbol) || p.symbol) === liveSetup.base ? liveSetup.tp1 : null;
    const progress = tp1Progress(side, p.openPrice, price, setupTp1);
    const protect = accountProtectLock({ baselineEquity, equity, travelledToTp1: progress });
    const locked = protect.active && protect.lockFrac > 0 ? decideProfitLock(pos, { spread, minStopDist: minDist, lockFrac: protect.lockFrac }) : null;
    const risk = initialRiskByPos.get(String(p.id)) ?? (p.stopLoss != null ? Math.abs(p.openPrice - p.stopLoss) : null);
    const beReady = progress != null && progress >= 0.5;
    const be = decideBreakEven(pos, { spread, minStopDist: minDist, requireR: beReady ? 0 : BREAK_EVEN_R, initialRisk: risk });
    const d = locked?.action === "move" ? locked : be;
    if (d.action !== "move" || d.stopLoss == null) continue;
    const sl = roundPx(d.stopLoss, spec?.digits ?? 2);
    const r = await modifyTickwirePosition(String(p.id), sl, p.takeProfit ?? null, `coyn-be-${p.id}-${Math.floor(Date.now() / 15_000)}`);
    if (r.ok) onLog({ kind: "trade", symbol: p.symbol, text: `${d.reason === "profit lock" ? `Profit lock · ${protect.reason}` : beReady ? "Break even · halfway to TP1" : `Break even +${BREAK_EVEN_R}R`} on ${p.symbol} #${p.id}: SL ${sl}` });
  }
}

export async function applyBreakEvenAll(): Promise<{ moved: string[]; skipped: Array<{ id: string; symbol: string; reason: string }> }> {
  const v = await verifyDemoAccountCached(10_000);
  if (!v.ok) throw new Error(v.reasons.join(" ") || "Demo account is not verified.");
  const positions = await tw.positions(tickwireConfig().accountId, 6_000);
  const moved: string[] = [];
  const skipped: Array<{ id: string; symbol: string; reason: string }> = [];
  for (const p of positions) {
    const side: "buy" | "sell" = String(p.type).toUpperCase().includes("SELL") ? "sell" : "buy";
    let spec: TwSpec | null = null;
    try { spec = await getSpecCached(p.symbol); } catch { spec = null; }
    let spread = 0;
    let price = p.currentPrice ?? null;
    try {
      const q = await tw.price(tickwireConfig().accountId, p.symbol, 4_000);
      spread = Math.max(0, q.ask - q.bid);
      price = side === "buy" ? q.bid : q.ask;
    } catch { /* keep */ }
    const minDist = brokerMinStopDistance(spec?.point || 0.01, spec?.tickSize || spec?.point || 0.01, spec?.stopsLevel, spread);
    const d = decideBreakEven(
      { id: String(p.id), side, openPrice: p.openPrice, currentPrice: price, stopLoss: p.stopLoss ?? null, takeProfit: p.takeProfit ?? null },
      { spread, minStopDist: minDist },
    );
    if (d.action !== "move" || d.stopLoss == null) {
      skipped.push({ id: String(p.id), symbol: p.symbol, reason: d.reason });
      continue;
    }
    const sl = roundPx(d.stopLoss, spec?.digits ?? 2);
    const r = await modifyTickwirePosition(String(p.id), sl, p.takeProfit ?? null, `coyn-be-btn-${p.id}-${Date.now()}`);
    if (r.ok) moved.push(`${p.symbol} #${p.id} SL ${sl}`);
    else skipped.push({ id: String(p.id), symbol: p.symbol, reason: r.message || "modify failed" });
  }
  invalidateCache("tw:positions");
  invalidateCache("desk:");
  return { moved, skipped };
}

export async function closeCoynPositions(): Promise<number> {
  const positions = await tw.positions(tickwireConfig().accountId, 6_000).catch(() => [] as TwPosition[]);
  let n = 0;
  for (const p of positions) {
    if (!isCoynPosition(p) && !strategyByPos.has(String(p.id))) continue;
    const r = await closeTickwirePosition(String(p.id), `coyn-estop-${p.id}-${Date.now()}`).catch(() => null);
    if (r?.ok) n += 1;
  }
  invalidateCache("tw:positions");
  invalidateCache("desk:");
  return n;
}

async function manageTp1(positions: TwPosition[], onLog: (e: CoynLog) => void) {
  for (const p of positions) {
    if (!isCoynPosition(p) && !strategyByPos.has(String(p.id))) continue;
    if (tp1Done.has(String(p.id))) continue;
    const setup = liveSetup;
    const tp1 = setup && (baseOfBrokerSymbol(p.symbol) || p.symbol) === setup.base ? setup.tp1 : null;
    if (tp1 == null || !(tp1 > 0)) continue;
    const side: "buy" | "sell" = String(p.type).toUpperCase().includes("SELL") ? "sell" : "buy";
    let price = p.currentPrice ?? null;
    try {
      const q = await tw.price(tickwireConfig().accountId, p.symbol, 4_000);
      price = side === "buy" ? q.bid : q.ask;
    } catch { /* use position price */ }
    if (price == null) continue;
    const hit = side === "buy" ? price >= tp1 : price <= tp1;
    if (!hit) continue;
    let spec: TwSpec | null = null;
    try { spec = await getSpecCached(p.symbol); } catch { spec = null; }
    const base = baseOfBrokerSymbol(p.symbol) || p.symbol;
    const sp = specOrKnown(base, spec);
    const vol = partialCloseVolume(Number(p.volume) || 0, sp.minVolume, sp.volumeStep);
    if (vol == null) {
      tp1Done.add(String(p.id));
      markTp1(String(p.id), false);
      onLog({ kind: "trade", symbol: p.symbol, text: `TP1 ${tp1} reached on ${p.symbol} #${p.id}. Lot ${p.volume} is at the broker minimum, so the full position stays open toward TP2.` });
      continue;
    }
    const r = await partialCloseTickwirePosition(String(p.id), vol, `coyn-tp1-${p.id}-${Math.floor(tp1 * 100)}`);
    if (r.ok) {
      tp1Done.add(String(p.id));
      markTp1(String(p.id), true);
      onLog({ kind: "trade", symbol: p.symbol, text: `TP1 ${tp1} hit on ${p.symbol} #${p.id}. Closed ${vol} lot. Remainder stays open toward TP2.` });
    } else {
      onLog({ kind: "error", symbol: p.symbol, text: `TP1 partial close failed on ${p.symbol} #${p.id}: ${(r.message || "rejected").slice(0, 120)}` });
    }
  }
}

type EngineCandidate = {
  base: string;
  symbol: string;
  sig: SSignal;
  fill: number;
  stop: number;
  target: number;
  tp1?: number;
  tp2?: number;
  lot: number;
  lastTime: number;
  structureNote: string;
  label: string;
  zoneLo?: number;
  zoneHi?: number;
  confirmations?: string[];
  missing?: string[];
  trigger?: string;
  stopReason?: string;
  targetReason?: string;
  side: "buy" | "sell";
  strategy: string;
  msnr: boolean;
  agreeCount: number;
  rr: number;
  structureOk: boolean;
};

async function confirmWaitingOnM1(
  base: string,
  symbol: string,
  held: StructureSignal & { symbol: string; base: string },
  price: TwPrice,
  spec: TwSpec | null,
  input: CoynTickInput,
): Promise<EngineCandidate | null> {
  let m1: Bar[] = [];
  try { m1 = await loadClosed(symbol, "1m", 80); } catch { m1 = []; }
  if (m1.length < 2) {
    input.onStatus(base, "Waiting · M1 candles delayed. M5 structure is held.");
    return null;
  }
  const bar = m1[m1.length - 1];
  if (lastM1ByPair.get(base) === bar.timeMs) {
    input.onStatus(base, `Waiting · ${held.grade} ${held.side} zone held. Watching the next M1 close.`);
    return null;
  }
  lastM1ByPair.set(base, bar.timeMs);
  lastScanAt = new Date().toISOString();
  if (!m1RetestConfirm(bar, held.side, held.zoneLo, held.zoneHi)) {
    input.onStatus(base, `Waiting · ${held.side.toUpperCase()} zone ${held.zoneLo.toFixed(2)}-${held.zoneHi.toFixed(2)}. M1 has not rejected yet.`);
    return null;
  }
  const fill = held.side === "buy" ? price.ask : price.bid;
  const spread = Math.max(0, price.ask - price.bid);
  const spS = specOrKnown(base, spec);
  const minDistS = brokerMinStopDistance(spS.point, spS.tickSize, spS.stopsLevel, spread);
  let stopS = widenStopToBrokerMin(held.side, fill, held.stop, minDistS);
  stopS = roundPx(stopS, spS.digits);
  const targetS = roundPx(held.tp2, spS.digits);
  const requestedS = input.autoLot
    ? nextAutoLot({ baseLot: input.lotSize, balance: input.balance, baselineBalance: input.baselineBalance, lastAutoLot: input.lastAutoLot, minVolume: spS.minVolume, step: spS.volumeStep })
    : input.lotSize;
  if (requestedS + 1e-12 < spS.minVolume || normalizeLot(requestedS, spS.minVolume, spS.volumeStep) > requestedS + 1e-9) {
    logOnce(input.onLog, `Skip ${base}: lot ${requestedS} would be changed by the broker minimum. Lot was not raised.`, base);
    return null;
  }
  const lotS = normalizeLot(requestedS, spS.minVolume, spS.volumeStep);
  waitingByPair.delete(base);
  input.onStatus(base, `CP Structure · ${held.side} · ${held.grade} · M1 rejection`);
  input.onLog({ kind: "info", symbol: base, text: `${held.reason} M1 closed back through the zone, so the robot is not waiting for the next M5 close.` });
  return {
    base, symbol, sig: { side: held.side, idx: held.idx, entry: held.entry, stop: stopS, target: targetS, reason: held.reason, strategy: "coyn_structure" },
    fill, stop: stopS, target: targetS, tp1: roundPx(held.tp1, spS.digits), tp2: targetS, lot: lotS, lastTime: bar.timeMs,
    structureNote: `${held.reason} Entry confirmed on the closed M1 rejection.`, label: `CP Structure ${held.grade}`,
    side: held.side, strategy: "coyn_structure", msnr: false, agreeCount: held.score, rr: held.score, structureOk: true,
    zoneLo: held.zoneLo, zoneHi: held.zoneHi, confirmations: held.confirmations, missing: held.missing, trigger: held.trigger,
    stopReason: held.stopReason, targetReason: held.targetReason,
  };
}

async function tryReentry(
  setup: NonNullable<typeof liveSetup>,
  positions: TwPosition[],
  input: CoynTickInput,
): Promise<boolean> {
  let m5: Bar[] = [];
  let price: TwPrice;
  try {
    const [c5, px] = await Promise.all([
      loadClosed(setup.symbol, "5m", 80),
      tw.price(tickwireConfig().accountId, setup.symbol, 4_000),
    ]);
    m5 = c5;
    price = px;
  } catch {
    return false;
  }
  if (m5.length < 2) return false;
  const bar = m5[m5.length - 1];
  const lastPx = setup.side === "sell" ? price.ask : price.bid;
  const hitStop = setup.side === "sell" ? lastPx >= setup.stop : lastPx <= setup.stop;
  const hitTarget = setup.side === "sell" ? lastPx <= setup.target : lastPx >= setup.target;
  if (hitStop || hitTarget) {
    liveSetup = null;
    return false;
  }
  if (!reentryRejection(bar, setup.side, setup.zoneLo, setup.zoneHi)) return false;
  const samePair = positions.filter((p) => (baseOfBrokerSymbol(p.symbol) || p.symbol) === setup.base);
  if (samePair.length >= 2) return false;
  const key = coynOrderKey({ kind: "reentry", base: setup.base, strategy: "coyn_structure", barTimeMs: bar.timeMs, chunk: setup.lot });
  const sent = await sendMarket({
    actionType: setup.side === "buy" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL",
    symbol: setup.symbol,
    volume: setup.lot,
    stopLoss: setup.stop,
    takeProfit: setup.target,
    comment: "COYN POWER 1.0",
    magic: COYN_MAGIC,
    fillingModes: ["ORDER_FILLING_FOK"],
  }, key);
  if (!sent.ok) {
    input.onLog({ kind: "error", symbol: setup.base, text: `Re-entry not filled: ${sent.message.slice(0, 140)}` });
    return false;
  }
  setup.reentries = 1;
  input.onLog({
    kind: "trade",
    symbol: setup.base,
    text: `${setup.side.toUpperCase()} ${PAIR_LABELS[setup.base] || setup.base}: one re-entry, same lot ${setup.lot}, same SL ${setup.stop}, same TP ${setup.target}. Price rejected the same zone again.`,
  });
  return true;
}

export async function runCoynTick(input: CoynTickInput): Promise<void> {
  const v = await verifyTradingAccount(input.risk.liveEnabled);
  if (!v.ok) {
    const msg = `Account check: ${(v.reasons[0] || "not verified").slice(0, 120)}`;
    input.onPhase?.(msg);
    for (const base of input.symbols) input.onStatus(base, msg);
    logOnce(input.onLog, msg);
    return;
  }
  const gate = tradingAllowed({ isDemo: v.isDemo, liveEnabled: input.risk.liveEnabled, emergencyStop: input.risk.emergencyStop });
  if (!gate.ok) {
    logOnce(input.onLog, gate.reason);
    return;
  }
  let positions: TwPosition[] = [];
  try {
    positions = await getPositionsCached(1_500);
    if (!Array.isArray(positions)) throw new Error("positions");
    positionsOutageLogged = false;
  } catch {
    try {
      positions = await tw.positions(tickwireConfig().accountId, 10_000);
      if (!Array.isArray(positions)) throw new Error("positions");
      positionsOutageLogged = false;
    } catch {
      input.onPhase?.("Waiting · broker positions did not answer. Retrying quietly.");
      if (!positionsOutageLogged) {
        positionsOutageLogged = true;
        input.onLog({ kind: "skip", text: "Broker positions did not answer. The robot will retry and will not open a new trade until the list is read." });
      }
      return;
    }
  }

  await syncManualStops(positions, input.onLog);
  await maybeAutoBreakEven(positions, input.onLog, input.baselineEquity || input.baselineBalance, input.equity);
  await manageTp1(positions, input.onLog);

  const day = dailyLossAmountAllows({ baselineEquity: input.lossBaselineEquity || input.dayStartEquity, equity: input.equity, amount: input.dailyLossAmount });
  if (!day.ok) {
    pendingByPair.clear();
    input.onPhase?.(day.reason);
    logOnce(input.onLog, day.reason);
    return;
  }
  if (profitTargetReached({ baselineProfit: input.profitBaseline, profit: input.equity, target: input.profitTarget })) {
    const msg = "Profit target reached - set a new amount to continue";
    pendingByPair.clear();
    input.onPhase?.(msg);
    logOnce(input.onLog, msg);
    return;
  }

  const openCount = positions.length;
  const openLots = positions.reduce((s, p) => s + (Number(p.volume) || 0), 0);
  const openBases = [...new Set(positions.map((p) => baseOfBrokerSymbol(p.symbol) || p.symbol))];
  if (liveSetup && openBases.includes(liveSetup.base) && liveSetup.reentries < 1) {
    await tryReentry(liveSetup, positions, input);
  }
  await refreshPendingSignals(input);
  if (openCount === 0 && pendingByPair.size > 0) {
    const opened = await openBestPendingWhenFlat(input);
    if (opened) return;
  }
  input.onPhase?.(openBases.length ? `In trade on ${openBases.join(", ")}. Scanning the other pairs.` : "Scanning all four pairs for a CP Structure setup.");

  type Candidate = RankedSetup & {
    symbol: string;
    sig: SSignal;
    fill: number;
    stop: number;
    target: number;
    tp1?: number;
    tp2?: number;
    lot: number;
    lastTime: number;
    structureNote: string;
    label: string;
    zoneLo?: number;
    zoneHi?: number;
    confirmations?: string[];
    missing?: string[];
    trigger?: string;
    stopReason?: string;
    targetReason?: string;
  };
  const candidates: Candidate[] = [];
  let scannedFresh = false;

  for (const base of input.symbols) {
    const symbol = await resolveAccountSymbol(base);
    if (!symbol) {
      input.onStatus(base, `${base} is not on this account — skipped`);
      if (!missingLogged.has(base)) {
        missingLogged.add(base);
        input.onLog({ kind: "skip", symbol: base, text: `${base} is not on this Tickwire account symbol list; skipped.` });
      }
      continue;
    }

    let m5: Bar[] = [], m15: Bar[] = [], h1: Bar[] = [];
    let price: TwPrice, spec: TwSpec | null = null;
    try {
      const [c5, c15, c1h, px, sp] = await Promise.all([
        loadClosed(symbol, "5m", 400),
        loadClosed(symbol, "15m", 200).catch(() => [] as Bar[]),
        loadClosed(symbol, "1h", 120).catch(() => [] as Bar[]),
        tw.price(tickwireConfig().accountId, symbol, 4_000),
        getSpecCached(symbol).catch(() => null),
      ]);
      m5 = c5; m15 = c15; h1 = c1h; price = px; spec = sp;
    } catch (e) {
      input.onStatus(base, `Market data delayed: ${(e instanceof Error ? e.message : "error").slice(0, 80)}`);
      continue;
    }

    if (m5.length < 60) {
      input.onStatus(base, `Need more M5 history (${m5.length} bars)`);
      continue;
    }
    if (closedM5IsStale(m5[m5.length - 1].timeMs)) {
      try {
        m5 = await loadClosed(symbol, "5m", 400, true);
      } catch { /* keep the delayed status below if the fresh read also fails */ }
      if (m5.length < 60 || closedM5IsStale(m5[m5.length - 1].timeMs)) {
        input.onStatus(base, "M5 candles delayed");
        input.onPhase?.("M5 candles delayed. Retrying the closed-bar read.");
        continue;
      }
    }
    if (m15.length < 20) m15 = resampleBars(m5, 900_000);
    if (h1.length < 10) h1 = resampleBars(m5, 3_600_000);
    const m30 = resampleBars(m5, 1_800_000);

    const last = m5[m5.length - 1];
    const prevSeen = lastBarByPair.get(base);
    const spread = Math.max(0, price.ask - price.bid);
    if (prevSeen === last.timeMs) {
      const pending = pendingByPair.get(base);
      const kept = lastScanStatusByPair.get(base);
      if (coynStrategyMode() === "structure" && waitingByPair.has(base) && !openBases.includes(base)) {
        const confirmed = await confirmWaitingOnM1(base, symbol, waitingByPair.get(base)!, price, spec, input);
        if (confirmed) candidates.push(confirmed);
        continue;
      }
      input.onStatus(base, pending ? `Allow or Deny · ${pending.grade} ${pending.side.toUpperCase()}` : openBases.includes(base) ? "In trade" : (kept || "Scanning · M5 structure held. Watching M1 for a retest close."));
      continue;
    }
    scannedFresh = true;
    lastScanAt = new Date().toISOString();

    lastBarByPair.set(base, last.timeMs);
    if (coynStrategyMode() === "structure") {
      const scan = scanCoynStructure(m5, m15, h1, spread, PAIR_LABELS[base] || base, m30);
      const found = scan.signal;
      if (!found) {
        pendingByPair.delete(base);
        if (scan.waiting) {
          const held = pendingRetestSetup(m5, m15, h1, spread, PAIR_LABELS[base] || base, m30);
          if (held) waitingByPair.set(base, { ...held, symbol, base });
          const waitText = scan.waiting;
          lastScanStatusByPair.set(base, waitText);
          input.onStatus(base, waitText);
          continue;
        }
        waitingByPair.delete(base);
        const miss = openBases.includes(base) ? "In trade" : (scan.rejectReason || "Scanning · no CP Structure setup");
        lastScanStatusByPair.set(base, miss);
        input.onStatus(base, miss);
        if (scan.rejectReason) logOnce(input.onLog, scan.rejectReason, base);
        continue;
      }
      waitingByPair.delete(base);
      const gapKeyS = `${base}:coyn_structure`;
      const lastSigS = lastSignalBarByStrat.get(gapKeyS);
      if (lastSigS != null && found.idx - lastSigS < 6) {
        input.onStatus(base, "CP Structure too soon on this pair");
        continue;
      }
      const fillS = found.side === "buy" ? price.ask : price.bid;
      const spS = specOrKnown(base, spec);
      const minDistS = brokerMinStopDistance(spS.point, spS.tickSize, spS.stopsLevel, spread);
      let stopS = widenStopToBrokerMin(found.side, fillS, found.stop, minDistS);
      stopS = roundPx(stopS, spS.digits);
      const targetS = roundPx(found.tp2, spS.digits);
      const tp1S = roundPx(found.tp1, spS.digits);
      const requestedS = input.autoLot
        ? nextAutoLot({ baseLot: input.lotSize, balance: input.balance, baselineBalance: input.baselineBalance, lastAutoLot: input.lastAutoLot, minVolume: spS.minVolume, step: spS.volumeStep })
        : input.lotSize;
      if (requestedS + 1e-12 < spS.minVolume || normalizeLot(requestedS, spS.minVolume, spS.volumeStep) > requestedS + 1e-9) {
        logOnce(input.onLog, `Skip ${base}: lot ${requestedS} would be changed by the broker minimum. Lot was not raised.`, base);
        continue;
      }
      const lotS = normalizeLot(requestedS, spS.minVolume, spS.volumeStep);
      if (input.autoLot) input.onAutoLot(lotS);
      const hit = `CP Structure · ${found.side} · ${found.grade}`;
      lastScanStatusByPair.set(base, hit);
      input.onStatus(base, hit);
      maybeAnalyzeOpportunity({ key: `${base}:${last.timeMs}:${found.side}`, pair: PAIR_LABELS[base] || base, side: found.side, grade: found.grade, reason: found.reason });
      candidates.push({
        base, symbol, sig: { side: found.side, idx: found.idx, entry: found.entry, stop: stopS, target: targetS, reason: found.reason, strategy: "coyn_structure" },
        fill: fillS, stop: stopS, target: targetS, tp1: tp1S, tp2: targetS, lot: lotS, lastTime: last.timeMs, structureNote: found.reason, label: `CP Structure ${found.grade}`,
        side: found.side, strategy: "coyn_structure", msnr: false, agreeCount: found.score, rr: found.score, structureOk: true,
        zoneLo: found.zoneLo, zoneHi: found.zoneHi, confirmations: found.confirmations, missing: found.missing, trigger: found.trigger,
        stopReason: found.stopReason, targetReason: found.targetReason,
      });
      continue;
    }
    const ctx = prepContext(m5, m15, h1, spread);
    const enabled = (input.pairStrategies[base] || ["alchemist_msnr", "trendline_break_pocket", "failure_wave_scalp", "crt_candle_range"]).filter((id): id is StrategyId => (STRATEGY_IDS as readonly string[]).includes(id) && id !== "liquidity_sweep_trap");
    const hits = liveHitsOnLastBar(ctx, enabled);
    const sig = pickStructuredSignal(ctx, enabled);

    if (!sig) {
      input.onStatus(base, "Scanning · no setup on last M5 close");
      continue;
    }
    if (base === "XAUUSD" || base === "BTCUSD") continue;

    const gapKey = `${base}:${sig.strategy}`;
    const lastSigBar = lastSignalBarByStrat.get(gapKey);
    if (lastSigBar != null && sig.idx - lastSigBar < 6) {
      input.onStatus(base, `${STRATEGY_LABELS[sig.strategy as StrategyId]} too soon on this pair`);
      continue;
    }

    const structure = h1Structure(h1);
    if (!structureAllows(sig.side, structure.bias)) {
      input.onStatus(base, `Not high probability · ${structure.note}`);
      logOnce(input.onLog, `Skip ${base}: ${sig.side} blocked. ${structure.note}.`, base);
      continue;
    }

    const fill = sig.side === "buy" ? price.ask : price.bid;
    const anchored = reanchorStops(sig, fill);
    const sp = specOrKnown(base, spec);
    const minDist = brokerMinStopDistance(sp.point, sp.tickSize, sp.stopsLevel, spread);
    let stop = widenStopToBrokerMin(sig.side, fill, anchored.stop, minDist);
    let target = anchored.target;
    stop = roundPx(stop, sp.digits);
    target = roundPx(target, sp.digits);

    const requested = input.autoLot
      ? nextAutoLot({
          baseLot: input.lotSize,
          balance: input.balance,
          baselineBalance: input.baselineBalance,
          lastAutoLot: input.lastAutoLot,
          minVolume: sp.minVolume,
          step: sp.volumeStep,
        })
      : input.lotSize;
    if (requested + 1e-12 < sp.minVolume) {
      logOnce(input.onLog, `Skip ${base}: lot ${requested} is below broker minimum ${sp.minVolume}. Lot was not raised.`, base);
      continue;
    }
    const lot = normalizeLot(requested, sp.minVolume, sp.volumeStep);
    if (lot > requested + 1e-9) {
      logOnce(input.onLog, `Skip ${base}: broker minimum would raise lot from ${requested} to ${lot}.`, base);
      continue;
    }
    if (input.autoLot) input.onAutoLot(lot);

    const label = STRATEGY_LABELS[sig.strategy as StrategyId] || sig.strategy;
    const agreeCount = hits.filter((h) => h.side === sig.side).length;
    const rr = Math.abs(fill - stop) > 0 ? Math.abs(target - fill) / Math.abs(fill - stop) : rewardRisk(sig);
    const ranked: Candidate = {
      base, symbol, sig, fill, stop, target, lot, lastTime: last.timeMs, structureNote: structure.note, label,
      side: sig.side, strategy: sig.strategy, msnr: sig.strategy === "alchemist_msnr" || hits.some((h) => h.strategy === "alchemist_msnr" && h.side === sig.side),
      agreeCount, rr, structureOk: true,
    };
    if (!pickBestSetup([ranked])) {
      input.onStatus(base, `Setup found, not high probability · ${label} ${sig.side} · R:R ${rr.toFixed(2)}`);
      continue;
    }
    input.onStatus(base, `High probability · ${label} ${sig.side} · R:R ${rr.toFixed(2)}`);
    candidates.push(ranked);
  }

  const structureMode = coynStrategyMode() === "structure";
  const best = structureMode
    ? [...candidates].sort((a, b) => b.agreeCount - a.agreeCount)[0] ?? null
    : pickBestSetup(candidates);
  if (openBases.length > 0) {
    for (const cand of candidates) {
      if (openBases.includes(cand.base)) {
        input.onStatus(cand.base, `In trade · ${cand.label}`);
        continue;
      }
      const grade = cand.label.includes("A+") ? "A+" : cand.label.endsWith(" A") || cand.label.includes(" A ") ? "A" : cand.label.split(" ").pop() || "";
      if (grade !== "A+" && grade !== "A") {
        input.onStatus(cand.base, `${cand.label} ${cand.sig.side} · waiting, only A+ and A can be allowed while another pair is open`);
        continue;
      }
      pendingByPair.set(cand.base, {
        base: cand.base, symbol: cand.symbol, side: cand.sig.side, grade, lot: cand.lot,
        stop: cand.stop, target: cand.target,
        zoneLo: cand.zoneLo ?? Math.min(cand.fill, cand.stop), zoneHi: cand.zoneHi ?? Math.max(cand.fill, cand.stop),
        label: cand.label, reason: cand.structureNote, createdAt: Date.now(), idx: cand.sig.idx,
      });
      input.onStatus(cand.base, `Allow or Deny · ${grade} ${cand.sig.side.toUpperCase()}`);
    }
    input.onPhase?.(`In trade on ${openBases.join(", ")}. A new A+ or A on another pair waits for Allow.`);
    return;
  }

  if (!best) {
    input.onPhase?.(scannedFresh ? (structureMode ? "Scanning · H1 context, M5 structure, M1 confirmation. No A or A+ setup yet." : "Scanning · no high-probability setup on this M5 close.") : (lastScanAt ? "Scanning · holding the last structure read and watching M1 closes." : "Scanning · waiting for the first structure read."));
    if (scannedFresh) logOnce(input.onLog, structureMode ? "Scanning FX Vol 20, FX Vol 60, FlipX 4, FlipX 5 for CP Structure." : "Scanning FX Vol 20, FX Vol 60, FlipX 4, FlipX 5. No high-probability setup yet.");
    return;
  }

  input.onPhase?.(`Best setup: ${best.base} ${best.sig.side} · ${best.label}. Opening one order.`);
  for (const other of candidates) {
    if (other.base !== best.base) input.onStatus(other.base, `Skipped · ${best.base} had the stronger setup`);
  }

  const room = exposureAllows({
    openLots, addLots: best.lot, maxOpenLots: input.risk.maxOpenLots,
    margin: input.margin, equity: input.equity, maxMarginUsagePct: input.risk.maxMarginUsagePct,
    openCount, maxPositions: Math.max(input.risk.maxPositions, 8),
  });
  if (!room.ok) {
    logOnce(input.onLog, room.reason, best.base);
    return;
  }
  const symbolsRoom = symbolsAllow({
    openBases,
    pendingBases: [...pendingByPair.keys()],
    nextBase: best.base,
    maxSymbols: input.maxSymbols || 4,
  });
  if (!symbolsRoom.ok) {
    logOnce(input.onLog, symbolsRoom.reason, best.base);
    return;
  }
  const corr = correlatedAllows({
    nextBase: best.base,
    nextSide: best.sig.side,
    open: positions.map((p) => ({
      base: baseOfBrokerSymbol(p.symbol) || p.symbol,
      side: String(p.type).toUpperCase().includes("SELL") ? "sell" as const : "buy" as const,
    })),
    grade: best.label.includes("A+") ? "A+" : "A",
  });
  if (!corr.ok) {
    logOnce(input.onLog, corr.reason, best.base);
    return;
  }

  input.onLog({
    kind: "trade",
    symbol: best.base,
      text: structureMode ? `${best.structureNote} Lot ${best.lot}. SL ${best.stop}. TP ${best.target}.` : `${best.sig.side === "buy" ? "Buy" : "Sell"} ${best.symbol} because ${best.label} is the strongest high-probability setup and ${best.structureNote}. Lot ${best.lot}, SL ${best.stop}, TP ${best.target}.`,
  });

  const spec = await getSpecCached(best.symbol).catch(() => null);
  const sp = specOrKnown(best.base, spec);
  const sized = splitLot(best.lot, sp.maxVolume, sp.minVolume, sp.volumeStep);
  for (const chunk of sized) {
    const key = coynOrderKey({ kind: "entry", base: best.base, strategy: best.sig.strategy, barTimeMs: best.lastTime, chunk });
    const body: Record<string, unknown> = {
      actionType: best.sig.side === "buy" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL",
      symbol: best.symbol,
      volume: chunk,
      stopLoss: best.stop,
      takeProfit: best.target,
      comment: "COYN POWER 1.0",
      magic: COYN_MAGIC,
      fillingModes: ["ORDER_FILLING_FOK"],
    };
    const sent = await sendMarket(body, key);
    if (sent.ok) {
      lastSignalBarByStrat.set(`${best.base}:${best.sig.strategy}`, best.sig.idx);
      const grade = best.label.includes("A+") ? "A+" : "A";
      if (sent.positionId) {
        initialRiskByPos.set(String(sent.positionId), Math.abs(best.fill - best.stop));
        strategyByPos.set(String(sent.positionId), best.label);
        gradeByPos.set(String(sent.positionId), grade);
        rememberDecision({
          id: String(sent.positionId), base: best.base, symbol: best.symbol, side: best.sig.side, grade,
          trigger: best.trigger || best.sig.strategy, confirmations: best.confirmations || [], missing: best.missing || [], conflicts: [],
          entryType: "market", entryReason: "Market order after a closed rejection in the entry zone.",
          stop: best.stop, tp1: best.tp1 ?? best.target, tp2: best.tp2 ?? best.target, lot: chunk, barTimeMs: best.lastTime,
          stopReason: best.stopReason || "SL beyond the nearest retested zone.", targetReason: best.targetReason || `TP2 ${best.target}.`,
          openedAt: new Date().toISOString(), tp1Hit: false, tp1PartialDone: false, closeReason: null, text: best.structureNote,
        });
      }
      input.onLog({
        kind: "trade",
        symbol: best.base,
        text: `Filled ${best.sig.side.toUpperCase()} ${chunk} ${best.symbol} @ ${sent.price ?? best.fill} SL ${best.stop} TP1 ${best.tp1 ?? "—"} TP2 ${best.target} · ${best.label}`,
      });
      input.onStatus(best.base, `In trade · ${best.label} ${best.sig.side}`);
      input.onPhase?.(`In trade on ${best.base}. Other pairs keep scanning.`);
      if (structureMode) {
        liveSetup = {
          base: best.base, symbol: best.symbol, side: best.sig.side, lot: best.lot,
          stop: best.stop, target: best.target, tp1: best.tp1 ?? best.target, tp2: best.tp2 ?? best.target,
          zoneLo: best.zoneLo ?? Math.min(best.fill, best.stop), zoneHi: best.zoneHi ?? Math.max(best.fill, best.stop),
          reentries: 0,
        };
      }
      break;
    }
    input.onLog({ kind: "error", symbol: best.base, text: `Order not filled: ${sent.message.slice(0, 140)}` });
  }
}

async function refreshPendingSignals(input: CoynTickInput) {
  const now = Date.now();
  for (const [base, pending] of [...pendingByPair.entries()]) {
    if (now - pending.createdAt > CONFIRM_MS) {
      pendingByPair.delete(base);
      input.onStatus(base, "Signal expired");
      continue;
    }
    try {
      const px = await tw.price(tickwireConfig().accountId, pending.symbol, 4_000);
      const price = pending.side === "buy" ? px.ask : px.bid;
      if (!(price >= pending.zoneLo && price <= pending.zoneHi)) {
        pendingByPair.delete(base);
        input.onStatus(base, "Signal removed · price left the entry zone");
      } else {
        input.onStatus(base, `Allow or Deny · ${pending.grade} ${pending.side.toUpperCase()}`);
      }
    } catch {
      input.onStatus(base, `Allow or Deny · ${pending.grade} ${pending.side.toUpperCase()}`);
    }
  }
}

async function openBestPendingWhenFlat(input: CoynTickInput): Promise<boolean> {
  const waiting = [...pendingByPair.values()].sort((a, b) => (a.grade === "A+" ? 0 : 1) - (b.grade === "A+" ? 0 : 1));
  const best = waiting[0];
  if (!best) return false;
  const result = await allowPendingSignal(best.base);
  input.onLog({ kind: result.ok ? "trade" : "skip", symbol: best.base, text: result.message });
  if (result.ok) {
    for (const extra of waiting.slice(1)) pendingByPair.delete(extra.base);
    input.onStatus(best.base, `In trade · ${best.label} ${best.side}`);
    input.onPhase?.(`In trade on ${best.base}. Other pairs keep scanning.`);
  }
  return result.ok;
}

export async function allowPendingSignal(base: string): Promise<{ ok: boolean; message: string }> {
  const pending = pendingByPair.get(base);
  if (!pending) return { ok: false, message: "That signal is no longer waiting." };
  if (Date.now() - pending.createdAt > CONFIRM_MS) {
    pendingByPair.delete(base);
    return { ok: false, message: "That signal expired." };
  }
  const px = await tw.price(tickwireConfig().accountId, pending.symbol, 4_000);
  const fill = pending.side === "buy" ? px.ask : px.bid;
  if (!(fill >= pending.zoneLo && fill <= pending.zoneHi)) {
    pendingByPair.delete(base);
    return { ok: false, message: "Price already left the entry zone. Signal skipped." };
  }
  const key = coynOrderKey({ kind: "allow", base: pending.base, strategy: "coyn_structure", barTimeMs: pending.idx, chunk: pending.lot });
  const sent = await sendMarket({
    actionType: pending.side === "buy" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL",
    symbol: pending.symbol,
    volume: pending.lot,
    stopLoss: pending.stop,
    takeProfit: pending.target,
    comment: "COYN POWER 1.0",
    magic: COYN_MAGIC,
    fillingModes: ["ORDER_FILLING_FOK"],
  }, key);
  if (!sent.ok) return { ok: false, message: sent.message || "Order was not filled." };
  pendingByPair.delete(base);
  lastSignalBarByStrat.set(`${pending.base}:coyn_structure`, pending.idx);
  if (sent.positionId) {
    initialRiskByPos.set(String(sent.positionId), Math.abs(fill - pending.stop));
    strategyByPos.set(String(sent.positionId), pending.label);
  }
  return { ok: true, message: `Allowed ${pending.side.toUpperCase()} ${pending.base} at ${sent.price ?? fill}.` };
}
