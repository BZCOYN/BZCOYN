/**
 * Live COYN robot: five SyntX tools on user-chosen pairs, Tickwire demo execution.
 * 24h, no session/daily/lot locks. SL/TP from strategy rules, re-anchored to fill.
 */
import crypto from "node:crypto";
import {
  tw, tickwireConfig, resolveBrokerSymbol, baseOfBrokerSymbol, type TwCandle, type TwPosition, type TwSpec, type TwPrice,
} from "./tickwire";
import { verifyDemoAccountCached, verifyTradingAccount, getSpecCached, modifyTickwirePosition, closeTickwirePosition } from "./tickwireTrading";
import { cachedLoad, invalidateCache } from "./cache";
import {
  prepContext, pickStructuredSignal, liveHitsOnLastBar, reanchorStops, resampleBars, rewardRisk, STRATEGY_LABELS, STRATEGY_IDS, type Bar, type StrategyId, type SSignal,
} from "./syntxStrategies";
import { pickBestSetup, type RankedSetup } from "./setupPick";
import { gradeFromComment } from "./setupGrade";
import { dailyLossAllows, exposureAllows, tradingAllowed, type AccountRiskSettings } from "./accountRisk";
import { h1Structure, structureAllows } from "./marketStructure";
import { detectCoynStructure, reentryRejection } from "./coynStructure";
import { coynStrategyMode } from "./strategyMode";
import { getPositionsCached } from "./tickwireTrading";
import { PAIR_LABELS } from "./coynTrade";
import {
  BREAK_EVEN_R, COYN_MAGIC, KNOWN_SPECS, brokerMinStopDistance, decideBreakEven,
  isCoynPosition, nextAutoLot, normalizeLot, splitLot, widenStopToBrokerMin,
} from "./coynTrade";
import { TW_SUCCESS_CODES, TickwireError } from "./tickwire";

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
  lastAutoLot: number | null;
  pairStrategies: Record<string, StrategyId[]>;
  multiOrder: boolean;
  risk: AccountRiskSettings;
  dayStartEquity: number;
  equity: number;
  margin: number;
  isDemo: boolean | null;
  onLog: (e: CoynLog) => void;
  onStatus: (base: string, status: string) => void;
  onPhase?: (phase: string) => void;
  onAutoLot: (lot: number) => void;
}

const lastBarByPair = new Map<string, number>();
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
} | null = null;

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

export function resetCoynRuntime() {
  lastBarByPair.clear();
  lastSignalBarByStrat.clear();
  initialRiskByPos.clear();
  strategyByPos.clear();
  gradeByPos.clear();
  missingLogged.clear();
  liveSetup = null;
}

function toBar(c: TwCandle): Bar {
  return { timeMs: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close };
}

function closedOnly(bars: Bar[], spanMs: number, now = Date.now()): Bar[] {
  return bars.filter((b) => Number.isFinite(b.timeMs) && b.timeMs + spanMs <= now - 250).sort((a, b) => a.timeMs - b.timeMs);
}

async function loadClosed(symbol: string, tf: "5m" | "15m" | "1h", limit: number): Promise<Bar[]> {
  const id = tickwireConfig().accountId;
  const span = tf === "5m" ? 300_000 : tf === "15m" ? 900_000 : 3_600_000;
  const rows = await cachedLoad(
    `tw:candles:${id}:${symbol}:${tf}:${limit}`,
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

async function maybeAutoBreakEven(positions: TwPosition[], onLog: (e: CoynLog) => void) {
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
    const risk = initialRiskByPos.get(String(p.id)) ?? (p.stopLoss != null ? Math.abs(p.openPrice - p.stopLoss) : null);
    const d = decideBreakEven(
      { id: String(p.id), side, openPrice: p.openPrice, currentPrice: price, stopLoss: p.stopLoss ?? null, takeProfit: p.takeProfit ?? null },
      { spread, minStopDist: minDist, requireR: BREAK_EVEN_R, initialRisk: risk },
    );
    if (d.action !== "move" || d.stopLoss == null) continue;
    const sl = roundPx(d.stopLoss, spec?.digits ?? 2);
    const r = await modifyTickwirePosition(String(p.id), sl, p.takeProfit ?? null, `coyn-be-${p.id}-${Math.floor(Date.now() / 15_000)}`);
    if (r.ok) onLog({ kind: "trade", symbol: p.symbol, text: `Break even +${BREAK_EVEN_R}R on ${p.symbol} #${p.id}: SL ${sl}` });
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
  const key = `coyn-reentry-${setup.base}-${bar.timeMs}-${crypto.randomUUID().slice(0, 8)}`;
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
    logOnce(input.onLog, `Account check: ${(v.reasons[0] || "not verified").slice(0, 120)}`);
    return;
  }
  const gate = tradingAllowed({ isDemo: v.isDemo, liveEnabled: input.risk.liveEnabled, emergencyStop: input.risk.emergencyStop });
  if (!gate.ok) {
    logOnce(input.onLog, gate.reason);
    return;
  }
  const day = dailyLossAllows({ startEquity: input.dayStartEquity, equity: input.equity, maxDailyLossPct: input.risk.maxDailyLossPct });
  if (!day.ok) {
    logOnce(input.onLog, day.reason);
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
  await maybeAutoBreakEven(positions, input.onLog);

  const openCount = positions.length;
  const openLots = positions.reduce((s, p) => s + (Number(p.volume) || 0), 0);
  const openBases = [...new Set(positions.map((p) => baseOfBrokerSymbol(p.symbol) || p.symbol))];
  if (openBases.length > 1) {
    input.onPhase?.(`In trade on ${openBases.join(", ")}. Other pairs stay closed until this pair is flat.`);
    for (const base of input.symbols) {
      input.onStatus(base, openBases.includes(base) ? "In trade · one pair at a time" : "Scanning paused · another pair is open");
    }
    return;
  }
  if (liveSetup && (openBases.length === 0 || openBases[0] === liveSetup.base) && liveSetup.reentries < 1) {
    const opened = await tryReentry(liveSetup, positions, input);
    if (opened || openBases.length > 0) {
      input.onPhase?.(`In trade on ${liveSetup.base}. Watching for one re-entry on the same zone.`);
      for (const base of input.symbols) {
        input.onStatus(base, base === liveSetup.base ? "In trade · one re-entry allowed on the same zone" : "Scanning paused · another pair is open");
      }
      return;
    }
  } else if (openBases.length > 0) {
    input.onPhase?.(`In trade on ${openBases.join(", ")}. Other pairs stay closed until this pair is flat.`);
    for (const base of input.symbols) {
      input.onStatus(base, openBases.includes(base) ? "In trade · one pair at a time" : "Scanning paused · another pair is open");
    }
    return;
  }
  input.onPhase?.("Scanning all four pairs for one high-probability setup.");

  type Candidate = RankedSetup & {
    symbol: string;
    sig: SSignal;
    fill: number;
    stop: number;
    target: number;
    lot: number;
    lastTime: number;
    structureNote: string;
    label: string;
    zoneLo?: number;
    zoneHi?: number;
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
    if (m15.length < 20) m15 = resampleBars(m5, 900_000);
    if (h1.length < 10) h1 = resampleBars(m5, 3_600_000);
    const m30 = resampleBars(m5, 1_800_000);

    const last = m5[m5.length - 1];
    const prevSeen = lastBarByPair.get(base);
    if (prevSeen === last.timeMs) {
      input.onStatus(base, "Scanning · waiting for next M5 close");
      continue;
    }
    scannedFresh = true;

    const spread = Math.max(0, price.ask - price.bid);
    lastBarByPair.set(base, last.timeMs);
    if (coynStrategyMode() === "structure") {
      const found = detectCoynStructure(m5, m15, h1, spread, PAIR_LABELS[base] || base, m30);
      if (!found) {
        input.onStatus(base, "Scanning · no COYN Structure setup");
        continue;
      }
      const gapKeyS = `${base}:coyn_structure`;
      const lastSigS = lastSignalBarByStrat.get(gapKeyS);
      if (lastSigS != null && found.idx - lastSigS < 6) {
        input.onStatus(base, "COYN Structure too soon on this pair");
        continue;
      }
      const fillS = found.side === "buy" ? price.ask : price.bid;
      const spS = specOrKnown(base, spec);
      const minDistS = brokerMinStopDistance(spS.point, spS.tickSize, spS.stopsLevel, spread);
      let stopS = widenStopToBrokerMin(found.side, fillS, found.stop, minDistS);
      stopS = roundPx(stopS, spS.digits);
      const targetS = roundPx(found.target, spS.digits);
      const requestedS = input.autoLot
        ? nextAutoLot({ baseLot: input.lotSize, balance: input.balance, baselineBalance: input.baselineBalance, lastAutoLot: input.lastAutoLot, minVolume: spS.minVolume, step: spS.volumeStep })
        : input.lotSize;
      if (requestedS + 1e-12 < spS.minVolume || normalizeLot(requestedS, spS.minVolume, spS.volumeStep) > requestedS + 1e-9) {
        logOnce(input.onLog, `Skip ${base}: lot ${requestedS} would be changed by the broker minimum. Lot was not raised.`, base);
        continue;
      }
      const lotS = normalizeLot(requestedS, spS.minVolume, spS.volumeStep);
      if (input.autoLot) input.onAutoLot(lotS);
      input.onStatus(base, `COYN Structure · ${found.side} · score ${found.score}`);
      candidates.push({
        base, symbol, sig: { side: found.side, idx: found.idx, entry: found.entry, stop: stopS, target: targetS, reason: found.reason, strategy: "coyn_structure" },
        fill: fillS, stop: stopS, target: targetS, lot: lotS, lastTime: last.timeMs, structureNote: found.reason, label: `COYN Structure ${found.grade}`,
        side: found.side, strategy: "coyn_structure", msnr: false, agreeCount: found.score, rr: found.score, structureOk: true,
        zoneLo: found.zoneLo, zoneHi: found.zoneHi,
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
  if (!best) {
    input.onPhase?.(scannedFresh ? (structureMode ? "Scanning · no COYN Structure setup on this M5 close." : "Scanning · no high-probability setup on this M5 close.") : "Scanning · waiting for the next M5 close.");
    if (scannedFresh) logOnce(input.onLog, structureMode ? "Scanning FX Vol 20, FX Vol 60, FlipX 4, FlipX 5 for COYN Structure. One pair at a time." : "Scanning FX Vol 20, FX Vol 60, FlipX 4, FlipX 5. No high-probability setup yet. One pair at a time.");
    return;
  }

  input.onPhase?.(`Best setup: ${best.base} ${best.sig.side} · ${best.label}. Opening one order on this pair only.`);
  for (const other of candidates) {
    if (other.base !== best.base) input.onStatus(other.base, `Skipped · ${best.base} had the stronger setup`);
  }

  const room = exposureAllows({
    openLots, addLots: best.lot, maxOpenLots: input.risk.maxOpenLots,
    margin: input.margin, equity: input.equity, maxMarginUsagePct: input.risk.maxMarginUsagePct,
    openCount, maxPositions: liveSetup && liveSetup.base === best.base ? 2 : 1,
  });
  if (!room.ok) {
    logOnce(input.onLog, room.reason, best.base);
    return;
  }

  input.onLog({
    kind: "trade",
    symbol: best.base,
    text: structureMode ? `${best.structureNote} Lot ${best.lot}. SL ${best.stop}. TP ${best.target}.` : `${best.sig.side === "buy" ? "Buy" : "Sell"} ${best.symbol} because ${best.label} is the strongest high-probability setup and ${best.structureNote}. One pair, one order, lot ${best.lot}, SL ${best.stop}, TP ${best.target}.`,
  });

  const spec = await getSpecCached(best.symbol).catch(() => null);
  const sp = specOrKnown(best.base, spec);
  const sized = splitLot(best.lot, sp.maxVolume, sp.minVolume, sp.volumeStep);
  for (const chunk of sized) {
    const key = `coyn-${best.base}-${best.sig.strategy}-${best.lastTime}-${chunk}-${crypto.randomUUID().slice(0, 8)}`;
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
      if (sent.positionId) {
        initialRiskByPos.set(String(sent.positionId), Math.abs(best.fill - best.stop));
        strategyByPos.set(String(sent.positionId), best.label);
      }
      input.onLog({
        kind: "trade",
        symbol: best.base,
        text: `Filled ${best.sig.side.toUpperCase()} ${chunk} ${best.symbol} @ ${sent.price ?? best.fill} SL ${best.stop} TP ${best.target} · ${best.label}`,
      });
      input.onStatus(best.base, `In trade · ${best.label} ${best.sig.side}`);
      input.onPhase?.(`In trade on ${best.base}. Other pairs stay closed until this pair is flat.`);
      if (structureMode) {
        liveSetup = {
          base: best.base, symbol: best.symbol, side: best.sig.side, lot: best.lot,
          stop: best.stop, target: best.target,
          zoneLo: best.zoneLo ?? Math.min(best.fill, best.stop), zoneHi: best.zoneHi ?? Math.max(best.fill, best.stop),
          reentries: 0,
        };
      }
      break;
    }
    input.onLog({ kind: "error", symbol: best.base, text: `Order not filled: ${sent.message.slice(0, 140)}` });
  }
}
