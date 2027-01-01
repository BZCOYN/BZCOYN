/**
 * Live Tickwire bridge for the stop-flip strategy (SCALPING and HFT modes).
 *
 * - Reads broker positions + pending orders (via /snapshot, falling back to individual
 *   endpoints) and fresh prices; broker state is always the source of truth.
 * - Runs pure `planFlipActions` per symbol and executes its actions in safe phases.
 * - Never awaits AI in the tick path; Grok advisor only supplies a cached arming flag.
 * - Handles partial fills, double triggers, hedge overlap, failed orders, reconnects
 *   and restarts by reconciling counts and prices against the broker every loop.
 */
import crypto from "node:crypto";
import { atrSeries, type Candle } from "./indicators";
import {
  tw, tickwireConfig, baseOfBrokerSymbol, type TickwireBase, type TwCandle, type TwPosition, type TwOrder, type TwPrice, type TwSpec,
} from "./tickwire";
import { cachedLoad, invalidateCache } from "./cache";
import { findBlockingNews } from "./risk";
import type { FxNewsEvent } from "./fxapis";
import type { SettingsDTO } from "../../contracts/bzcoyn";
import {
  resolveAllowed, getSpecCached, safeSettings, verifyDemoAccountCached, getTodayDealsCached,
  closeTickwirePosition, modifyTickwirePosition, placeTickwirePendingOrder, placeTickwireOrder,
  modifyTickwirePendingOrder, cancelTickwirePendingOrder, estimateLegMargin, checkFlipSizing,
  type DemoVerification, type TwOrderOutcome,
} from "./tickwireTrading";
import {
  computeFlipDistances, computeBaseMomentum, initialFlipSymbolState, planFlipActions, setGoldStopRange,
  type FlipAction, type FlipMode, type FlipSymbolState, type FlipLegView, type FlipPendingView,
} from "./flipStrategy";
import { getTwDailyLossState, getUsdHighImpactNews, isMetalsRolloverWindow } from "./flipGuards";
import { getFlipAiGate, kickFlipAiBackground } from "./flipAi";
import { ORDER_COMMENT, isBrokerSessionOpen } from "./config";
import { logAudit, getKv } from "./store";
import { computeEagleWayLive } from "./eagleWay";
import { computeSmcLive } from "./smcScalp";

const ALL_BASES: TickwireBase[] = ["XAUUSD", "BTCUSD"];
let goldSl = { min: 25, max: 70, at: 0 };
async function goldStopPoints(): Promise<{ min: number; max: number }> {
  if (Date.now() - goldSl.at < 30_000) return goldSl;
  const v = await getKv<{ min: number; max: number }>("gold_sl_points").catch(() => null);
  goldSl = { min: v?.min ?? 25, max: v?.max ?? 70, at: Date.now() };
  return goldSl;
}
export const FLIP_ORDER_COMMENT = ORDER_COMMENT; // brand comment on the trade
const BOT_CLIENT_PREFIX = "bzf";

export const isBotOwnedPending = (o: Pick<TwOrder, "comment" | "clientId">): boolean =>
  Boolean(o.comment && (o.comment.startsWith("Coyn") || o.comment.startsWith("BZCOYN") || o.comment.startsWith("POWERED") || o.comment.startsWith("bzf"))) || Boolean(o.clientId && o.clientId.startsWith(BOT_CLIENT_PREFIX));

const symbolStates = new Map<string, FlipSymbolState>();
const placeBlock = new Map<string, number>();
const lastFailNote = new Map<string, string>();
const unprotectedFails = new Map<string, number>();
const busyBases = new Set<string>();

export function getFlipSymbolState(base: string): FlipSymbolState {
  const key = `${tickwireConfig().accountId}:${base}`;
  let s = symbolStates.get(key);
  if (!s) { s = initialFlipSymbolState(); symbolStates.set(key, s); }
  return s;
}

export function resetFlipBotRuntime(): void {
  planLogLast.clear();
  symbolStates.clear(); placeBlock.clear(); lastFailNote.clear(); unprotectedFails.clear();
}

function noteSkipLog(key: string, note: string): string | null {
  const k = `${key}:${note}`;
  if (lastFailNote.get(key) === k) return null;
  lastFailNote.set(key, k);
  return note;
}

function clearRecentPlacementFor(st: FlipSymbolState, side: "buy" | "sell", openPrice: number) {
  let best = -1, bestD = Infinity;
  st.recentPlacements.forEach((r, i) => {
    if (r.side !== side) return;
    const d = Math.abs(r.openPrice - openPrice);
    if (d < bestD) { bestD = d; best = i; }
  });
  if (best >= 0 && bestD < 1) st.recentPlacements.splice(best, 1);
}

function mapCandle(c: TwCandle): Candle {
  return { timeMs: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close, spread: c.spread ?? 0 };
}

function getClosedM1(symbol: string): Promise<Candle[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:candles:${id}:${symbol}:1m`, 10_000, () => tw.candles(id, symbol, "1m", 80, 6_000).then((rows) => rows.map(mapCandle).sort((a, b) => a.timeMs - b.timeMs)), { timeoutMs: 7_000, staleForMs: 60_000 })
    .then((all) => all.filter((c) => Number.isFinite(c.timeMs) && c.timeMs + 60_000 <= Date.now() - 250).slice(-70));
}

function getFormingM1(symbol: string): Promise<TwCandle | null> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:forming:${id}:${symbol}:1m`, 2_000, () => tw.currentCandle(id, symbol, "1m", 4_000), { timeoutMs: 4_500, staleForMs: 0 }).catch(() => null);
}


function getClosedM5(symbol: string): Promise<Candle[]> {
  const id = tickwireConfig().accountId;
  return cachedLoad(`tw:candles:${id}:${symbol}:5m`, 20_000, () => tw.candles(id, symbol, "5m", 40, 6_000).then((rows) => rows.map(mapCandle).sort((a, b) => a.timeMs - b.timeMs)), { timeoutMs: 7_000, staleForMs: 60_000 })
    .then((all) => all.filter((c) => Number.isFinite(c.timeMs)).slice(-30))
    .catch(() => [] as Candle[]);
}

const zoneCache = new Map<string, { at: number; demand: number; supply: number }>();
/** True when price is reacting off a recent M5 demand (buy) or supply (sell) zone. Never blocks the tick. */
function zoneAgrees(symbol: string, side: "buy" | "sell", price: number, atr: number): boolean {
  const hit = zoneCache.get(symbol);
  if (!hit || Date.now() - hit.at > 20_000) {
    void getClosedM5(symbol).then((bars) => {
      if (bars.length < 8) return;
      let demand = Infinity, supply = -Infinity;
      for (let i = 2; i < bars.length - 1; i++) {
        const b = bars[i];
        if (b.low <= bars[i - 1].low && b.low <= bars[i + 1].low) demand = Math.min(demand, b.low);
        if (b.high >= bars[i - 1].high && b.high >= bars[i + 1].high) supply = Math.max(supply, b.high);
      }
      zoneCache.set(symbol, { at: Date.now(), demand, supply });
    }).catch(() => undefined);
    return true;
  }
  const band = Math.max(atr, 0.3);
  if (side === "buy") return hit.demand < Infinity && price - hit.demand <= band * 2 && price >= hit.demand - band;
  return hit.supply > -Infinity && hit.supply - price <= band * 2 && price <= hit.supply + band;
}

function orderSideOf(o: TwOrder): "buy" | "sell" | null {
  if (o.type === "ORDER_TYPE_BUY_STOP" || o.type === "ORDER_TYPE_BUY_LIMIT" || o.type === "ORDER_TYPE_BUY") return "buy";
  if (o.type === "ORDER_TYPE_SELL_STOP" || o.type === "ORDER_TYPE_SELL_LIMIT" || o.type === "ORDER_TYPE_SELL") return "sell";
  return null;
}

async function estimateSizingForBase(base: TickwireBase, symbol: string, spec: TwSpec, price: TwPrice, info: NonNullable<DemoVerification["info"]>, lotSize: number, orders: number, atr: number, limitOrders?: number | null): Promise<string | null> {
  const spreadPrice = Math.max(0, price.ask - price.bid);
  const dist = computeFlipDistances({ base, mode: "scalp", atr, point: spec.point, tickSize: spec.tickSize, stopsLevelPoints: spec.stopsLevel, spreadPrice, orders });
  const [mBuy, mSell] = await Promise.all([
    estimateLegMargin(symbol, "buy", lotSize, price.ask, info.leverage, spec.contractSize),
    estimateLegMargin(symbol, "sell", lotSize, price.bid, info.leverage, spec.contractSize),
  ]);
  const marginPerLeg = mBuy != null && mSell != null ? Math.max(mBuy, mSell) : (mBuy ?? mSell);
  const chk = await checkFlipSizing({ symbol, base, spec, price, info, lotSize, orders, initStopDist: dist.initStopDist, marginPerLeg, limitOrders });
  return chk.ok ? null : (chk.error || "Sizing rejected.");
}

/** Pre-Start validation so invalid lot/orders are rejected immediately with plain reasons on the desk. */
export async function preflightFlipStart(symbolBases: TickwireBase[], lotSize: number, orders: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const v = await verifyDemoAccountCached(12_000);
  if (!v.ok || !v.info) return { ok: false, error: v.reasons.join(" ") || "Demo account verification failed." };
  const first = symbolBases[0] || "XAUUSD";
  const symbol = await resolveAllowed(first);
  if (!symbol) return { ok: false, error: `${first} is not available on this broker account's symbol list (check TICKWIRE_SYMBOLS and broker symbols).` };
  try {
    const [spec, price] = await Promise.all([getSpecCached(symbol), tw.price(tickwireConfig().accountId, symbol, 5_000)]);
    const closed = await getClosedM1(symbol).catch(() => [] as Candle[]);
    const atr = atrSeries(closed, 14).at(-1) || Math.max((price.ask - price.bid) * 4, 0.8);
    const err = await estimateSizingForBase(first, symbol, spec, price, v.info, lotSize, orders, atr);
    if (err) return { ok: false, error: err };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Could not verify broker limits/margin for ${symbol}: ${e instanceof Error ? e.message : "broker read failed"}.` };
  }
}

/** Cancel all BZCOYN-owned pending orders on allowed symbols (never touches manual pending orders). */
export async function cancelAllBotPendingOrders(): Promise<number> {
  const id = tickwireConfig().accountId;
  let orders: TwOrder[] = [];
  try { orders = await tw.orders(id, 6_000); } catch { return 0; }
  const mine = orders.filter((o) => baseOfBrokerSymbol(o.symbol) !== null && isBotOwnedPending(o) && orderSideOf(o) !== null);
  const results = await Promise.all(mine.map((o, i) => cancelTickwirePendingOrder(o.id, `bzf-can-stop-${o.id}-${Math.floor(Date.now() / 60_000)}-${i}`).catch(() => null)));
  const okCount = results.filter((r) => r?.ok).length;
  if (okCount) invalidateCache(`tw:orders:${id}`);
  return okCount;
}

/** Cancel pending orders for one base symbol only (used by daily locks / spread / momentum disarm). */
async function executePlanActions(base: TickwireBase, symbol: string, actions: FlipAction[], st: FlipSymbolState, legsById: Map<string, FlipLegView>, onLog: (kind: "info" | "trade" | "skip" | "error", text: string) => void): Promise<void> {
  const id = tickwireConfig().accountId;
  const fp8 = crypto.createHash("sha1").update(`${id}:${base}`).digest("hex").slice(0, 6);
  const nonce = () => crypto.randomBytes(5).toString("hex");
  const cancels = actions.filter((a) => a.kind === "cancel_pending");
  const closes = actions.filter((a) => a.kind === "close_position");
  const slMods = actions.filter((a) => a.kind === "modify_sl");
  const pendMods = actions.filter((a) => a.kind === "modify_pending");
  const places = actions.filter((a) => a.kind === "place_pending");

  // Phase 1: cancels (parallel; risk-reducing).
  if (cancels.length) {
    await Promise.all(cancels.map(async (a) => {
      if (a.kind !== "cancel_pending") return;
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 350));
        const r = await cancelTickwirePendingOrder(a.orderId, `bzf-c-${fp8}-${a.orderId}-${nonce()}`).catch(() => null);
        if (r?.ok || r?.code === "ORDER_NOT_FOUND") ok = true;
      }
      if (ok) invalidateCache(`tw:orders:${id}`);
    }));
  }
  // Phase 2: closes (parallel; hedge cleanup / protective close).
  const closeLogs: string[] = [];
  if (closes.length) {
    const closeFailed: string[] = [];
    await Promise.all(closes.map(async (a) => {
      if (a.kind !== "close_position") return;
      let ok = false, lastMsg = "";
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 350 * attempt));
        const r = await closeTickwirePosition(a.positionId, `bzf-x-${fp8}-${a.positionId}-${attempt}-${nonce()}`).catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : "error", code: "ERR" }));
        if (r?.ok || r?.code === "POSITION_NOT_FOUND") ok = true;
        else lastMsg = r?.message || r?.code || "close failed";
      }
      if (ok) closeLogs.push(a.reason);
      else closeFailed.push(`${a.positionId}: ${lastMsg}`);
    }));
    if (closeLogs.length) onLog("trade", `Closed ${closeLogs.length} position(s) on ${base} (${closeLogs[0]}).`);
    if (closeFailed.length) onLog("error", `WARNING: ${closeFailed.length} ${base} position(s) could not be closed yet (${closeFailed[0].slice(0, 120)}) — retrying on next tick.`);
  }
  // Phase 3: position SL trailing (parallel; SL mandatory).
  const slFailReasons: string[] = [];
  let slMoved = 0;
  await Promise.all(slMods.map(async (a) => {
    if (a.kind !== "modify_sl") return;
    const r = await modifyTickwirePosition(a.positionId, a.stopLoss, null, `bzf-sl-${fp8}-${a.positionId}-${a.stopLoss}-${Math.floor(Date.now() / 10_000)}`).catch(() => null);
    if (r?.ok) { slMoved += 1; unprotectedFails.delete(a.positionId); }
    else {
      slFailReasons.push(r?.message || "SL modify failed");
      const leg = legsById.get(a.positionId);
      if (leg && (leg.stopLoss == null || leg.stopLoss <= 0)) {
        const fails = (unprotectedFails.get(a.positionId) || 0) + 1;
        unprotectedFails.set(a.positionId, fails);
        if (fails >= 3) {
          const c = await closeTickwirePosition(a.positionId, `bzf-naked-${a.positionId}-${nonce()}`).catch(() => null);
          if (c?.ok) onLog("error", `Closed an unprotected ${base} position because broker rejected its SL three times.`);
        }
      }
    }
  }));
  if (slMoved) onLog("trade", `Trailed stop loss on ${slMoved} ${base} position(s).`);
  if (slFailReasons.length) {
    const msg = slFailReasons[0].slice(0, 110);
    if (noteSkipLog(`${base}:sl`, msg)) onLog("skip", `SL update skipped: ${msg}`);
  }

  // Phase 4: pending order price/SL alignment (direction inferred from SL side vs openPrice).
  await Promise.all(pendMods.map(async (a) => {
    if (a.kind !== "modify_pending") return;
    const side: "buy" | "sell" = a.stopLoss < a.openPrice ? "buy" : "sell";
    await modifyTickwirePendingOrder(a.orderId, side, a.openPrice, a.stopLoss, `bzf-pm-${fp8}-${a.orderId}-${a.openPrice}-${nonce()}`).catch(() => null);
  }));

  // Phase 5: new pending stops for empty slots.
  if (places.length) {
    const placedBySide: Record<"buy" | "sell", number[]> = { buy: [], sell: [] };
    await Promise.all(places.map(async (a, i) => {
      if (a.kind !== "place_pending") return;
      const blockUntil = placeBlock.get(`${base}:${a.side}`) || 0;
      if (Date.now() < blockUntil) { clearRecentPlacementFor(st, a.side, a.openPrice); return; }
      const r: TwOrderOutcome = await placeTickwirePendingOrder({
        base, side: a.side, volume: String(a.volume), openPrice: a.openPrice, stopLoss: a.stopLoss,
        idempotencyKey: `bzf-${fp8}-${a.generation}-${a.side}-${a.slot}-${a.openPrice}-${nonce()}`.slice(0, 120),
        comment: FLIP_ORDER_COMMENT,
        prefetched: undefined,
      }).catch(() => ({ ok: false, state: "unknown", code: "ERR", message: "order error" } as TwOrderOutcome));
      if (r.ok) {
        placedBySide[a.side].push(a.openPrice);
        invalidateCache(`tw:orders:${id}`);
      } else {
        clearRecentPlacementFor(st, a.side, a.openPrice);
        if (r.code !== "LOCAL_RATE_BUDGET") {
          placeBlock.set(`${base}:${a.side}`, Date.now() + (r.code === "STOP_TOO_CLOSE" ? 1500 : 2_500));
        }
        onLog("error", `${a.side === "buy" ? "BUY STOP" : "SELL STOP"} not on MT5: ${r.code || "rejected"} · ${(r.message || "no broker reason").slice(0, 140)}`);
      }
      // On "unknown" timeout: leave recent marker for its short window; next tick reconciles via broker /orders.
      void i;
    }));
    if (placedBySide.buy.length) onLog("trade", `Placed ${placedBySide.buy.length} BUY STOP at ${placedBySide.buy.map((x) => x.toFixed(2)).join(", ")}.`);
    if (placedBySide.sell.length) onLog("trade", `Placed ${placedBySide.sell.length} SELL STOP at ${placedBySide.sell.map((x) => x.toFixed(2)).join(", ")}.`);
  }
}

export interface FlipLoopContext {
  mode: FlipMode;
  settings: SettingsDTO;
  verification: DemoVerification;
  useAi: boolean;
  /** Defaults to true; false arms pairs without waiting for M1 momentum (comparison/testing). */
  useMomentumFilter?: boolean;
  lotSize: string;
  orders: number;
  basket: number;
  overall: number;
  selectedSymbols: TickwireBase[];
  onStatus: (base: string, status: string) => void;
  onLog: (e: { kind: "info" | "trade" | "skip" | "error"; symbol?: string; text: string }) => void;
  onFloating: (positions: TwPosition[]) => void;
}

const planLogLast = new Map<string, number>();
let snapFlight: { at: number; promise: Promise<Awaited<ReturnType<typeof tw.snapshot>>> } | null = null;
function loadSnapshotSingleFlight(id: string): Promise<Awaited<ReturnType<typeof tw.snapshot>>> {
  const now = Date.now();
  if (snapFlight && now - snapFlight.at < 250) return snapFlight.promise;
  const promise = tw.snapshot(id, 4_500).catch((e) => { if (snapFlight?.promise === promise) snapFlight = null; throw e; });
  snapFlight = { at: now, promise };
  return promise;
}

/** Run one full flip tick across all managed bases. Concurrent calls for the same base are skipped. */
export async function runFlipTick(ctx: FlipLoopContext): Promise<void> {
  const id = tickwireConfig().accountId;
  const v = ctx.verification;
  const info = v.info;
  if (!v.ok || !info) {
    for (const b of ALL_BASES) ctx.onStatus(b, `Account check: ${(v.reasons[0] || "not verified demo").slice(0, 80)}`);
    return;
  }

  // Shared account view: /snapshot gives positions + pending orders + health in ONE read.
  let positions: TwPosition[] = [];
  let orders: TwOrder[] = [];
  let snapshotOk = false;
  let limitOrders: number | null = null;
  let pricesLive: boolean | null = null;
  try {
    const snap = await loadSnapshotSingleFlight(id);
    const posOk = snap.positions?.status === "ok" && Array.isArray(snap.positions.data);
    const ordOk = snap.orders?.status === "ok" && Array.isArray(snap.orders.data);
    if (snap.terminal_connected === true && posOk && ordOk) {
      positions = snap.positions!.data!;
      orders = snap.orders!.data!;
      snapshotOk = true;
      pricesLive = snap.health?.data?.prices_live ?? null;
      const rawInfo = snap.account_information?.data as unknown as { limitOrders?: number } | null | undefined;
      if (rawInfo && typeof rawInfo.limitOrders === "number") limitOrders = rawInfo.limitOrders;
    }
  } catch { snapshotOk = false; }

  if (!snapshotOk) {
    const [pr, or] = await Promise.allSettled([tw.positions(id, 4_500), tw.orders(id, 4_500)]);
    if (pr.status !== "fulfilled") {
      for (const b of ctx.selectedSymbols) ctx.onStatus(b, "Reading broker positions (retrying)…");
      return;
    }
    positions = pr.value;
    orders = or.status === "fulfilled" ? or.value : [];
  }
  invalidateCache(`tw:positions:${id}`);
  ctx.onFloating(positions);
  const netOf = (p: TwPosition) => (p.profit ?? 0) + (p.swap ?? 0) + (p.commission ?? 0);
  if (positions.length) {
    const total = positions.reduce((s, p) => s + netOf(p), 0);
    const overallHit = ctx.overall > 0 && total >= ctx.overall;
    const oneHit = ctx.basket > 0 && positions.some((p) => netOf(p) >= ctx.basket || (p.unrealizedProfit ?? 0) >= ctx.basket);
    if (overallHit || oneHit) {
      await Promise.all(positions.map((p) => closeTickwirePosition(p.id, `bzf-bask-${p.id}-${Math.floor(Date.now() / 1000)}`).catch(() => null)));
      ctx.onLog({ kind: "trade", text: overallHit ? `Overall $${ctx.overall} hit. Closed all open trades.` : `Per trade $${ctx.basket} hit. Closed all open trades.` });
      return;
    }
    // Lock winners. Once a trade is in profit, move the stop to break-even, then trail tight so it cannot give it all back.
    const lockAmt = Math.max(0.5, Math.min(ctx.basket > 0 ? ctx.basket * 0.4 : 1.5, 3));
    await Promise.all(positions.map(async (p) => {
      const net = netOf(p);
      if (net < lockAmt) return;
      const isBuy = p.type === "POSITION_TYPE_BUY" || p.type === "buy";
      const entry = Number(p.openPrice);
      if (!Number.isFinite(entry) || entry <= 0) return;
      const cur = Number(p.currentPrice ?? (isBuy ? p.openPrice : p.openPrice));
      const point = Math.max(0.00001, Math.abs(cur - entry) * 0.001 || 0.01);
      // Trail to keep roughly 60% of the open profit, but never below break-even.
      const keep = Math.max(point * 5, Math.abs(cur - entry) * 0.4);
      const desired = isBuy ? Math.max(entry + point, cur - keep) : Math.min(entry - point, cur + keep);
      const have = Number(p.stopLoss ?? 0);
      const better = isBuy ? desired > have + point : (have <= 0 || desired < have - point);
      if (better && Number.isFinite(desired) && desired > 0) {
        await modifyTickwirePosition(p.id, Number(desired.toFixed(5)), null, `bzf-lock-${p.id}-${Math.floor(Date.now() / 5000)}`).catch(() => null);
      }
    }));
  }

  const [newsInfo, deals] = await Promise.all([
    ctx.settings.skipNews ? getUsdHighImpactNews() : Promise.resolve({ events: [] as FxNewsEvent[], fresh: true }),
    getTodayDealsCached(20_000).catch(() => null),
  ]);
  const dailyLoss = getTwDailyLossState(ctx.settings, info, positions, deals);
  const emergency = ctx.settings.emergencyStop;

  const managedBases = new Set<TickwireBase>(ALL_BASES);
  await Promise.all([...managedBases].map(async (base) => {
    if (busyBases.has(`${id}:${base}`)) return;
    busyBases.add(`${id}:${base}`);
    try {
      await runFlipBaseTick(base, ctx, { id, positions, orders, info, news: newsInfo.events, dailyLossReason: dailyLoss.halted ? (dailyLoss.reason || "Daily loss limit lock active.") : null, emergency, limitOrders, pricesLive, hardForceFlat: dailyLoss.halted || emergency });
    } finally {
      busyBases.delete(`${id}:${base}`);
    }
  }));
}

async function runFlipBaseTick(
  base: TickwireBase,
  ctx: FlipLoopContext,
  sh: {
    id: string; positions: TwPosition[]; orders: TwOrder[]; info: NonNullable<DemoVerification["info"]>;
    news: FxNewsEvent[]; dailyLossReason: string | null; emergency: boolean; limitOrders: number | null; pricesLive: boolean | null;
    hardForceFlat: boolean;
  },
): Promise<void> {
  const selected = ctx.selectedSymbols.includes(base);
  const sessionOpen = isBrokerSessionOpen(base);
  const posHere = sh.positions.filter((p) => baseOfBrokerSymbol(p.symbol) === base);
  const pendHere = sh.orders.filter((o) => baseOfBrokerSymbol(o.symbol) === base && orderSideOf(o) !== null);

  // Cheap exit for unselected pair with nothing to manage.
  if (!selected && posHere.length === 0 && !pendHere.some((o) => isBotOwnedPending(o))) {
    ctx.onStatus(base, "Not selected");
    return;
  }

  const symbol = await resolveAllowed(base);
  if (!symbol) {
    ctx.onStatus(base, `${base} not found in broker symbols (suffix auto-detect found none)`);
    return;
  }

  let price: TwPrice | null = null, spec: TwSpec | null = null;
  try {
    const [pr, sr, c1, forming] = await Promise.all([
      tw.price(sh.id, symbol, 3_800),
      getSpecCached(symbol),
      getClosedM1(symbol).catch(() => [] as Candle[]),
      getFormingM1(symbol).catch(() => null),
    ]);
    price = pr; spec = sr;
    const point = spec.point || 10 ** -spec.digits;
    const tickSize = spec.tickSize || point;
    const now = Date.now();
    const priceTimeMs = Date.parse(price.time);
    const quoteFresh = Number.isFinite(priceTimeMs) && now - priceTimeMs <= 30_000 && sh.pricesLive !== false;
    const spreadPrice = Math.max(0, price.ask - price.bid);
    const atrQuick = atrSeries(c1, 14).at(-1) || Math.max(spreadPrice * 4, 0.5);
    const lotNum = Number(ctx.lotSize), orders = ctx.orders;
    if (base === "XAUUSD") { const g = await goldStopPoints(); setGoldStopRange(g.min, g.max); }
    const dist = computeFlipDistances({ base, mode: ctx.mode, atr: atrQuick, point, tickSize, stopsLevelPoints: spec.stopsLevel, spreadPrice, orders });
    // Basket is a real take-profit. $5 means the position closes at +$5 on MT5.
    if (ctx.basket > 0 && posHere.length) {
      const tickValue = price.profitTickValue ?? price.lossTickValue ?? 0;
      if (tickValue > 0 && tickSize > 0) {
        for (const pos of posHere) {
          const isBuy = pos.type === "POSITION_TYPE_BUY" || pos.type === "buy";
          const dist = (ctx.basket / (tickValue * Math.max(pos.volume, 0.01))) * tickSize;
          const tp = isBuy ? pos.openPrice + dist : pos.openPrice - dist;
          const have = pos.takeProfit ?? 0;
          if (Math.abs(have - tp) > tickSize * 2) {
            await modifyTickwirePosition(pos.id, pos.stopLoss && pos.stopLoss > 0 ? pos.stopLoss : (isBuy ? pos.openPrice - dist : pos.openPrice + dist), Number(tp.toFixed(spec.digits)), `bzf-tp-${pos.id}-${ctx.basket}`).catch(() => null);
          }
        }
      }
    }
    // Drop pending orders above the count the user set, so they do not pile up.
    const cap = Math.max(1, ctx.orders) * 2;
    if (pendHere.length > cap) {
      for (const o of pendHere.slice(cap)) {
        await cancelTickwirePendingOrder(o.id, `bzf-cap-${o.id}`).catch(() => null);
      }
      ctx.onLog({ kind: "info", symbol: base, text: `${base} · cleared ${pendHere.length - cap} extra pending orders.` });
    }
    const midQuote = (price.bid + price.ask) / 2;
    const formingCandle: Candle | null = forming ? { timeMs: Date.parse(forming.time), open: forming.open, high: Math.max(forming.high, midQuote), low: Math.min(forming.low, midQuote), close: midQuote, spread: forming.spread ?? 0 } : null;
    const momentum = computeBaseMomentum(base, ctx.mode, c1, formingCandle, price.bid, price.ask, orders, point, tickSize, spec.stopsLevel);
    if (momentum.direction) {
      const ok = zoneAgrees(symbol, momentum.direction, (price.bid + price.ask) / 2, momentum.atr || atrQuick);
      if (!ok) momentum.reason = `${momentum.reason} · zone not aligned`;
    }

    // Sizing check against broker limits & free margin.
    let sizingError: string | null = null;
    if (sessionOpen && quoteFresh) {
      const [mBuy, mSell] = await Promise.all([
        estimateLegMargin(symbol, "buy", lotNum, price.ask, sh.info.leverage, spec.contractSize),
        estimateLegMargin(symbol, "sell", lotNum, price.bid, sh.info.leverage, spec.contractSize),
      ]);
      const marginPerLeg = mBuy != null && mSell != null ? Math.max(mBuy, mSell) : (mBuy ?? mSell);
      const chk = await checkFlipSizing({ symbol, base, spec, price, info: sh.info, lotSize: lotNum, orders, initStopDist: dist.initStopDist, marginPerLeg, limitOrders: sh.limitOrders });
      if (!chk.ok) sizingError = chk.error || "Lot/orders sizing rejected.";
    } else if (!Number.isInteger(orders) || orders < 1 || lotNum <= 0) {
      sizingError = "Invalid lot size or orders count.";
    }

    let hardPauseReason: string | null = null;
    if (sh.emergency || ctx.settings.emergencyStop) hardPauseReason = "Emergency stop active — new trades blocked";
    else if (sh.dailyLossReason) hardPauseReason = sh.dailyLossReason;
    else if (sh.news.length && ctx.settings.skipNews) {
      const ev = findBlockingNews(sh.news, symbol, now, 20, 10);
      if (ev) hardPauseReason = `Major US news window (${ev.title}) — stop pair paused`;
    }
    if (!hardPauseReason && !posHere.length && isMetalsRolloverWindow(base, new Date(now))) {
      hardPauseReason = "Daily settlement/rollover window (spread spike risk) — new pairs paused";
    }

    const aiGate = ctx.useAi ? getFlipAiGate(base) : { blockArming: false, label: "rules only", fresh: false };
    if (ctx.useAi && selected && !sh.hardForceFlat && sessionOpen && quoteFresh) {
      const aiCtx = {
        nowIso: new Date(now).toISOString(), bid: price.bid, ask: price.ask, spreadPrice, atr: momentum.atr,
        forming: forming ? { open: forming.open, high: forming.high, low: forming.low, close: forming.close } : null,
        closedM1: c1.slice(-16).map((c) => ({ o: c.open, h: c.high, l: c.low, c: c.close })),
        positionState: posHere.length ? posHere.map((p) => `${p.type} ${p.volume} SL ${p.stopLoss ?? "none"}`).join("; ") : "flat (no open positions)",
        momentumReason: momentum.reason,
      };
      kickFlipAiBackground(base, async () => aiCtx, ctx.settings.monthlyAiBudgetUsd);
    }

    const positionsView: FlipLegView[] = posHere.map((p) => ({
      id: String(p.id), side: p.type === "POSITION_TYPE_SELL" ? "sell" : "buy", volume: Number(p.volume),
      openPrice: Number(p.openPrice), stopLoss: p.stopLoss != null ? Number(p.stopLoss) : null,
    }));
    const pendView: FlipPendingView[] = [];
    for (const o of pendHere) {
      const side = orderSideOf(o);
      if (!side) continue;
      pendView.push({ id: String(o.id), side, openPrice: Number(o.openPrice), volume: Number(o.volume), botOwned: isBotOwnedPending(o) });
    }

    const st = getFlipSymbolState(base);
    st.placeBlockUntil = Math.max(placeBlock.get(`${base}:buy`) || 0, placeBlock.get(`${base}:sell`) || 0);

    // Optional prop-firm lockClosePositions behavior: on daily loss / emergency lock close open legs too.
    const closeActions: FlipAction[] = sh.hardForceFlat && ctx.settings.lockClosePositions
      ? positionsView.map((p) => ({ kind: "close_position" as const, positionId: p.id, reason: "risk lock close" }))
      : [];

    // SMC stack: 15M bias + 5M sweep + 1M FVG / 9-21. Limit at FVG, market if already in it.
    if (selected && positionsView.length === 0 && !sh.hardForceFlat) {
      try {
        const sig = await computeSmcLive(symbol, price.bid, price.ask, tickSize, spec.digits);
        if (sig.direction && sig.limitPrice && sig.stopLoss) {
          const already = pendView.some((o) => o.botOwned && o.side === sig.direction && Math.abs(o.openPrice - sig.limitPrice!) < Math.max(tickSize * 5, (price.ask - price.bid) * 2));
          const line = [
            `SMC ${sig.inZone ? (sig.direction === "buy" ? "BUY NOW" : "SELL NOW") : (sig.direction === "buy" ? "BUY LIMIT" : "SELL LIMIT")}`,
            `fvg ${sig.limitPrice.toFixed(spec.digits)}`,
            `stop ${sig.stopLoss.toFixed(spec.digits)}`,
            sig.takeProfit ? `tp ${sig.takeProfit.toFixed(spec.digits)}` : "",
            sig.reason,
          ].filter(Boolean).join(" | ");
          if (sig.inZone) {
            const r = await placeTickwireOrder({
              base, side: sig.direction, volume: String(lotNum),
              stopLoss: String(sig.stopLoss),
              takeProfit: sig.takeProfit ? String(sig.takeProfit) : undefined,
              idempotencyKey: `bzf-smc-mkt-${base}-${sig.direction}-${Math.floor(now / 30_000)}`.slice(0, 120),
              source: "engine", comment: FLIP_ORDER_COMMENT, prefetched: { price, spec, at: now },
            }).catch(() => null);
            if (r?.ok) { ctx.onLog({ kind: "trade", symbol: base, text: line }); ctx.onStatus(base, `SMC executed · ${sig.direction}`); }
            else if (r && noteSkipLog(base, r.message || r.code || "smc")) ctx.onLog({ kind: "skip", symbol: base, text: `SMC market not sent: ${(r.message || r.code || "").slice(0, 120)}` });
            return;
          }
          if (!already) {
            const r = await placeTickwirePendingOrder({
              base, side: sig.direction, volume: String(lotNum), openPrice: sig.limitPrice, stopLoss: sig.stopLoss,
              kind: "limit",
              idempotencyKey: `bzf-smc-${base}-${sig.direction}-${sig.limitPrice}-${Math.floor(now / 60_000)}`.slice(0, 120),
              comment: FLIP_ORDER_COMMENT, prefetched: { price, spec, at: now },
            }).catch(() => null);
            if (r?.ok) { ctx.onLog({ kind: "trade", symbol: base, text: line }); ctx.onStatus(base, `SMC waiting FVG · ${sig.direction}`); return; }
            if (r && noteSkipLog(base, r.message || r.code || "smc")) ctx.onLog({ kind: "skip", symbol: base, text: `SMC limit not placed: ${(r.message || r.code || "").slice(0, 120)}` });
          } else {
            ctx.onStatus(base, `SMC limit already set · ${sig.direction}`);
            return;
          }
        } else if (sig.reason && noteSkipLog(base, sig.reason)) {
          ctx.onLog({ kind: "skip", symbol: base, text: sig.reason });
          ctx.onStatus(base, sig.reason.slice(0, 80));
        }
      } catch (e) {
        ctx.onLog({ kind: "error", symbol: base, text: `SMC error: ${(e instanceof Error ? e.message : "error").slice(0, 80)}` });
      }
      return;
    }
    if (false && ctx.mode === "scalp" && selected && positionsView.length === 0 && !sh.hardForceFlat) {
      try {
        const sig = await computeEagleWayLive(symbol, price.bid, price.ask, point, tickSize, spec.digits, spec.stopsLevel);
        if (sig.direction && sig.limitPrice && sig.stopLoss) {
          const zone = sig.zone?.price ?? sig.limitPrice;
          const near = Math.max((sig.atr || 0) * 0.25, (price.ask - price.bid) * 3, tickSize * 20);
          const inZone = sig.direction === "buy"
            ? price.ask <= zone + near
            : price.bid >= zone - near;
          const already = pendView.some((o) => o.botOwned && o.side === sig.direction && Math.abs(o.openPrice - sig.limitPrice!) < Math.max(tickSize * 5, (price.ask - price.bid) * 2));
          if (inZone) {
            const r = await placeTickwireOrder({
              base, side: sig.direction, volume: String(lotNum),
              stopLoss: String(sig.stopLoss),
              takeProfit: sig.takeProfit ? String(sig.takeProfit) : undefined,
              idempotencyKey: `bzf-eagle-mkt-${base}-${sig.direction}-${Math.floor(now / 30_000)}`.slice(0, 120),
              source: "engine",
              comment: FLIP_ORDER_COMMENT,
              prefetched: { price, spec, at: now },
            }).catch(() => null);
            const line = [
              `Eagle Way ${sig.direction === "buy" ? "BUY NOW" : "SELL NOW"} (already in zone)`,
              `zone ${zone.toFixed(spec.digits)}`,
              `stop ${sig.stopLoss.toFixed(spec.digits)}`,
              sig.takeProfit ? `tp ${sig.takeProfit.toFixed(spec.digits)}` : "",
              sig.reason,
            ].filter(Boolean).join(" | ");
            if (r?.ok) {
              ctx.onLog({ kind: "trade", symbol: base, text: line });
              ctx.onStatus(base, `Eagle Way executed in zone · ${sig.direction}`);
            } else if (r && noteSkipLog(base, r.message || r.code || "eagle-mkt")) {
              ctx.onLog({ kind: "skip", symbol: base, text: `Eagle Way market not sent: ${(r.message || r.code || "").slice(0, 120)}` });
            }
            return;
          }
          if (!already) {
            const r = await placeTickwirePendingOrder({
              base, side: sig.direction, volume: String(lotNum), openPrice: sig.limitPrice, stopLoss: sig.stopLoss,
              kind: "limit",
              idempotencyKey: `bzf-eagle-${base}-${sig.direction}-${sig.limitPrice}-${Math.floor(now / 60_000)}`.slice(0, 120),
              comment: FLIP_ORDER_COMMENT,
              prefetched: { price, spec, at: now },
            }).catch(() => null);
            if (r?.ok) {
              const line = [
                `Eagle Way ${sig.direction === "buy" ? "BUY LIMIT" : "SELL LIMIT"}`,
                `zone ${zone.toFixed(spec.digits)}`,
                `limit ${sig.limitPrice.toFixed(spec.digits)}`,
                `stop ${sig.stopLoss.toFixed(spec.digits)}`,
                sig.takeProfit ? `tp ${sig.takeProfit.toFixed(spec.digits)}` : "",
                sig.reason,
              ].filter(Boolean).join(" | ");
              ctx.onLog({ kind: "trade", symbol: base, text: line });
              ctx.onStatus(base, `Eagle Way waiting for retest · ${sig.direction}`);
              return;
            } else if (r && noteSkipLog(base, r.message || r.code || "eagle")) {
              ctx.onLog({ kind: "skip", symbol: base, text: `Eagle Way not placed: ${(r.message || r.code || "").slice(0, 120)}` });
            }
          } else {
            ctx.onStatus(base, `Eagle Way limit already set · ${sig.direction}`);
            return;
          }
        } else if (sig.reason && noteSkipLog(base, sig.reason)) {
          ctx.onLog({ kind: "skip", symbol: base, text: sig.reason });
          ctx.onStatus(base, sig.reason.slice(0, 80));
        }
      } catch (e) {
        ctx.onLog({ kind: "error", symbol: base, text: `Eagle Way error: ${(e instanceof Error ? e.message : "error").slice(0, 80)}` });
      }
      // Scalp mode never falls back to stop-flip arming.
      return;
    }

    const plan = planFlipActions({
      now, base, mode: ctx.mode, lotSize: lotNum, orders, bid: price.bid, ask: price.ask,
      point, tickSize, digits: spec.digits, stopsLevelPoints: spec.stopsLevel,
      marketOpen: sessionOpen && price !== null, quoteFresh, positions: positionsView, pendingOrders: pendView,
      momentum, useMomentumFilter: ctx.useMomentumFilter !== false, aiBlockArming: ctx.useAi && aiGate.blockArming,
      hardPauseReason, sizingError, allowArm: selected, atr: momentum.atr || atrQuick, state: st,
    });
    if (plan.logText && plan.logKind) {
      const key = `${base}:${plan.logText.slice(0, 90)}`;
      const prevAt = planLogLast.get(key) || 0;
      if (now - prevAt >= (plan.logKind === "error" ? 10_000 : 20_000)) {
        planLogLast.set(key, now);
        ctx.onLog({ kind: plan.logKind, symbol: base, text: plan.logText });
      }
    }
    const allActions = closeActions.length ? [...plan.actions, ...closeActions] : plan.actions;
    if (allActions.length) {
      const legsById = new Map(positionsView.map((l) => [l.id, l]));
      const source = ctx.useAi && aiGate.fresh ? "Grok" : "Robot";
      await executePlanActions(base, symbol, allActions, st, legsById, (kind, text) => ctx.onLog({ kind, symbol, text }));
    }

    const status = selected && sh.hardForceFlat && closeActions.length ? `${plan.status} · closing on risk lock` : plan.status;
    ctx.onStatus(base, status);
    if (!allActions.length && (status.startsWith("Waiting") || status.startsWith("Paused"))) {
      const stamp = Math.floor(now / 30_000);
if (noteSkipLog(base, `${status}|${stamp}`)) ctx.onLog({ kind: "skip", symbol, text: status });
    }
  } catch (e) {
    ctx.onStatus(base, `Reconnecting broker feed… (${(e instanceof Error ? e.message : "error").slice(0, 40)})`);
  }
}
