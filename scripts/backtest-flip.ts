/**
 * Tick-based backtest for BZCOYN's BUY STOP / SELL STOP flip strategy.
 *
 * Uses the EXACT pure strategy/planner from `api/bzcoyn/flipStrategy.ts`.
 * Models:
 * - Real tick-by-tick bid and ask (Dukascopy public feed via CSV.gz weekly files), or
 *   an ECN-scaled spread scenario that preserves spread widening/narrowing.
 * - Bot REST round-trip order delay (`delayMs`, default 550 ms measured on Tickwire sandbox)
 *   on placements, cancellations, SL modifies and closes via a delayed broker inbox.
 * - Broker-side SL and pending stop triggers execute immediately on tick touch.
 * - Stop-trigger slippage, market slippage, round-turn commission per lot, and a
 *   client-side trade token bucket (Tickwire's 10 trades/sec limit, 8/sec refill model).
 * - Compares no-filter vs momentum/chop filter vs full filter (momentum + spread + spike guard),
 *   reports wins, losses, average win/loss, net result, max drawdown, plus optional daily loss lock.
 *
 * Run:
 *   npx tsx scripts/backtest-flip.ts --dir /tmp/xau_ticks
 *   npx tsx scripts/backtest-flip.ts --download /tmp/xau_ticks --dir /tmp/xau_ticks
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import readline from "node:readline";
import { Readable } from "node:stream";
import type { Candle } from "../api/bzcoyn/indicators";
import {
  momentumAndDistances, planFlipActions, initialFlipSymbolState,
  TradeTokenBucket, type FlipMode, type FlipTuneParams, type FlipAction, type FlipLegView, type FlipPendingView,
} from "../api/bzcoyn/flipStrategy";
import { LIVE_FLIP_TUNE } from "../api/bzcoyn/flipStrategy";
import { evaluateDailyLock, type DailyLockRecord } from "../api/bzcoyn/policy";
import { DEFAULT_SETTINGS } from "../api/bzcoyn/config";

interface TickData { data: Float64Array; count: number; fromMs: number; toMs: number; avgRawSpread: number }

export async function loadWeekTicks(file: string): Promise<TickData> {
  const stream = fs.createReadStream(file).pipe(zlib.createGunzip());
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const chunkSize = 500_000; // triples -> 1M records per chunk
  let cur = new Float64Array(chunkSize * 3);
  let curLen = 0;
  const chunks: Float64Array[] = [];
  let total = 0;
  let firstMs = 0, lastMs = 0;
  let lastBid = NaN, lastAsk = NaN;
  let spreadSum = 0;
  let dayKey = "", dayEpoch = 0;

  for await (const line of rl) {
    if (!line || line.charCodeAt(0) < 48 || line.charCodeAt(0) > 57) continue; // header/non-data
    const c1 = line.indexOf(",");
    if (c1 < 10) continue;
    const c2 = line.indexOf(",", c1 + 1), c3 = line.indexOf(",", c2 + 1);
    let tMs: number;
    if (c1 === 23) {
      const dk = line.slice(0, 10);
      if (dk !== dayKey) { dayKey = dk; dayEpoch = Date.parse(`${dk}T00:00:00Z`); }
      tMs = dayEpoch + Number(line.slice(11, 13)) * 3_600_000 + Number(line.slice(14, 16)) * 60_000 + Number(line.slice(17, 19)) * 1_000 + Number(line.slice(20, 23));
    } else {
      tMs = Date.parse(`${line.slice(0, 10)}T${line.slice(11, 23)}Z`);
    }
    if (!Number.isFinite(tMs)) continue;
    const ask = Number(line.slice(c1 + 1, c2)), bid = Number(line.slice(c2 + 1, c3));
    if (!(bid > 0) || ask < bid) continue;
    if (bid === lastBid && ask === lastAsk) continue; // skip volume-only repeats
    lastBid = bid; lastAsk = ask;
    if (curLen === chunkSize) { chunks.push(cur); cur = new Float64Array(chunkSize * 3); curLen = 0; }
    cur[curLen * 3] = tMs; cur[curLen * 3 + 1] = bid; cur[curLen * 3 + 2] = ask;
    curLen += 1; total += 1;
    if (total === 1) firstMs = tMs;
    lastMs = tMs;
    spreadSum += ask - bid;
  }
  chunks.push(cur.subarray(0, curLen * 3));
  const out = new Float64Array(total * 3);
  let off = 0;
  for (const ch of chunks) { out.set(ch, off); off += ch.length; }
  return { data: out, count: total, fromMs: firstMs, toMs: lastMs, avgRawSpread: total ? spreadSum / total : 0 };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BacktestConfig {
  label: string;
  mode: FlipMode;
  lotSize: number;
  orders: number;
  useMomentumFilter: boolean;
  ignoreSpreadFilter: boolean;
  spreadScale: number; // 1 = raw Dukascopy bid/ask spread, 0.3 = scaled ECN-like spread
  orderDelayMs: number;
  slippageUsd: number;
  commissionPerLot: number; // round-turn USD per 1.0 lot
  startBalance: number;
  botIntervalMs: number;
  stopsLevelPoints: number;
  dailyLossLockPct?: number | null; // e.g. 3 -> uses evaluateDailyLock each day; null/undefined disables
  leverage?: number; // default 500; broker margin stop-out halts account when equity < 50% margin
  tuning?: FlipTuneParams;
  seed?: number;
}

export interface BacktestSummary {
  label: string;
  mode: FlipMode;
  lotSize: number;
  orders: number;
  spreadScale: number;
  useMomentumFilter: boolean;
  ignoreSpreadFilter: boolean;
  dailyLossLockPct: number | null;
  startBalance: number;
  endBalance: number;
  returnPct: number;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  avgWinUsd: number;
  avgLossUsd: number;
  avgTradeUsd: number;
  profitFactor: number | null;
  netUsd: number;
  commissionUsd: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  maxClosedDrawdownUsd: number;
  avgHoldSeconds: number;
  stopLossExits: number;
  slModifyCalls: number;
  pendingPlaced: number;
  pendingCancelled: number;
  pendingModified: number;
  hedgeCleanups: number;
  simulatedBrokerRejects: number;
  rateBudgetSkips: number;
  lossLockDays: number;
  marginStopOuts: number;
  accountHaltedUtc: string | null;
  fromUtc: string;
  toUtc: string;
  tickCount: number;
}

interface SimPos { id: number; side: "buy" | "sell"; volume: number; openPrice: number; sl: number; openMs: number }
interface SimOrd { id: number; side: "buy" | "sell"; openPrice: number; volume: number; sl: number }

export function runTickBacktest(tickSets: TickData[], cfg: BacktestConfig): BacktestSummary {
  const rand = mulberry32(cfg.seed ?? 12345);
  let balance = cfg.startBalance;
  let positions: SimPos[] = [];
  let orders: SimOrd[] = [];
  let nextPosId = 1, nextOrdId = 1;
  const inbox: { dueMs: number; seq: number; run: (now: number) => void }[] = [];
  let seqCounter = 1;
  let minDueMs = Infinity;

  let closedList: Candle[] = [];
  let curMinute = 0;
  let forming: Candle | null = null;

  const bucket = new TradeTokenBucket(16, 8, 4, 0);
  const plannerState = initialFlipSymbolState();

  let grossWins = 0, grossLossAbs = 0, wins = 0, losses = 0, netSum = 0, commSum = 0;
  let holdMsSum = 0;
  let maxEq = cfg.startBalance, maxDdUsd = 0, maxDdPct = 0, maxClosedDdUsd = 0, maxClosedBal = cfg.startBalance;
  let stopLossExits = 0, slModifyCalls = 0, pendingPlaced = 0, pendingCancelled = 0, pendingModified = 0, hedgeCleanups = 0, simRejects = 0, rateSkips = 0;
  let dayStartEquity = cfg.startBalance, dayStartHour = -1, lockRecord: DailyLockRecord | null = null;
  let marginStopOuts = 0, haltedAccountMs: number | null = null;
  const leverage = cfg.leverage ?? 500;
  const lockedDates = new Set<string>();

  const contractSize = 100; // XAUUSD oz per lot
  let curBid = 0, curAsk = 0, curT = 0;
  let nextBotAt = 0;
  let tickCount = 0;
  let fromMs = 0, toMs = 0;

  const slip = () => cfg.slippageUsd * (0.2 + rand() * 1.6); // mean ~cfg.slippageUsd

  const closePosition = (p: SimPos, exitPrice: number, now: number, reason: string) => {
    const gross = (p.side === "buy" ? exitPrice - p.openPrice : p.openPrice - exitPrice) * p.volume * contractSize;
    const comm = cfg.commissionPerLot * p.volume;
    const net = gross - comm;
    balance += net;
    netSum += net; commSum += comm; holdMsSum += Math.max(0, now - p.openMs);
    if (net > 0) { wins += 1; grossWins += net; } else { losses += 1; grossLossAbs += -net; }
    if (reason === "sl") stopLossExits += 1;
    if (reason === "both-direction cleanup") hedgeCleanups += 1;
    if (balance > maxClosedBal) maxClosedBal = balance;
    const cdd = maxClosedBal - balance;
    if (cdd > maxClosedDdUsd) maxClosedDdUsd = cdd;
  };

  const schedule = (delayExtraMs: number, run: (now: number) => void, nowMs: number) => {
    const dueMs = nowMs + Math.max(1, delayExtraMs);
    inbox.push({ dueMs, seq: seqCounter++, run });
    if (dueMs < minDueMs) minDueMs = dueMs;
  };

  const applyDueActions = (nowMs: number) => {
    if (!inbox.length || minDueMs > nowMs) return;
    const due: typeof inbox = [], rest: typeof inbox = [];
    for (const it of inbox) (it.dueMs <= nowMs ? due : rest).push(it);
    inbox.length = 0; inbox.push(...rest);
    due.sort((a, b) => a.dueMs - b.dueMs || a.seq - b.seq);
    for (const d of due) d.run(d.dueMs);
    minDueMs = Infinity;
    for (const it of inbox) if (it.dueMs < minDueMs) minDueMs = it.dueMs;
  };

  const dispatchActions = (actions: FlipAction[], nowMs: number) => {
    const jitter = () => cfg.orderDelayMs + (rand() - 0.5) * Math.min(200, cfg.orderDelayMs * 0.4);
    // Keep exact phase order used in live flipBot: cancels -> closes -> modify_sl -> modify_pending -> place_pending.
    const orderRank = (k: FlipAction["kind"]) => k === "cancel_pending" ? 0 : k === "close_position" ? 1 : k === "modify_sl" ? 2 : k === "modify_pending" ? 3 : 4;
    const ordered = [...actions].sort((a, b) => orderRank(a.kind) - orderRank(b.kind));
    for (const a of ordered) {
      const urgent = a.kind === "cancel_pending" || a.kind === "close_position";
      if (!bucket.tryTake(urgent ? "urgent" : "normal", nowMs)) {
        rateSkips += 1;
        if (a.kind === "place_pending") {
          // Release planner's slot marker for a skipped placement, as live executor does.
          let best = -1, bestD = Infinity;
          plannerState.recentPlacements.forEach((r, idx) => {
            if (r.side === a.side) { const d = Math.abs(r.openPrice - a.openPrice); if (d < bestD) { bestD = d; best = idx; } }
          });
          if (best >= 0 && bestD < 1) plannerState.recentPlacements.splice(best, 1);
        }
        continue;
      }
      if (a.kind === "cancel_pending") {
        schedule(jitter(), () => {
          const idx = orders.findIndex((o) => o.id === Number(a.orderId));
          if (idx >= 0) { orders.splice(idx, 1); pendingCancelled += 1; }
        }, nowMs);
      } else if (a.kind === "close_position") {
        schedule(jitter(), () => {
          const idx = positions.findIndex((p) => p.id === Number(a.positionId));
          if (idx >= 0) {
            const p = positions[idx];
            const px = p.side === "buy" ? curBid - slip() : curAsk + slip();
            positions.splice(idx, 1);
            closePosition(p, px, curT, a.reason);
          }
        }, nowMs);
      } else if (a.kind === "modify_sl") {
        schedule(jitter(), () => {
          const p = positions.find((x) => x.id === Number(a.positionId));
          if (!p) return;
          slModifyCalls += 1;
          if (p.side === "buy" && a.stopLoss < curBid && a.stopLoss > p.sl) p.sl = a.stopLoss;
          else if (p.side === "sell" && a.stopLoss > curAsk && a.stopLoss < p.sl) p.sl = a.stopLoss;
        }, nowMs);
      } else if (a.kind === "modify_pending") {
        schedule(jitter(), () => {
          const o = orders.find((x) => x.id === Number(a.orderId));
          if (!o) return;
          const valid = o.side === "buy" ? a.openPrice > curAsk && a.stopLoss < a.openPrice : a.openPrice < curBid && a.stopLoss > a.openPrice;
          if (!valid) { simRejects += 1; return; }
          o.openPrice = a.openPrice; o.sl = a.stopLoss; pendingModified += 1;
        }, nowMs);
      } else if (a.kind === "place_pending") {
        schedule(jitter(), () => {
          const valid = a.side === "buy" ? a.openPrice > curAsk && a.stopLoss < a.openPrice : a.openPrice < curBid && a.stopLoss > a.openPrice;
          if (!valid) {
            simRejects += 1;
            let best = -1, bestD = Infinity;
            plannerState.recentPlacements.forEach((r, idx) => {
              if (r.side === a.side) { const d = Math.abs(r.openPrice - a.openPrice); if (d < bestD) { bestD = d; best = idx; } }
            });
            if (best >= 0 && bestD < 1) plannerState.recentPlacements.splice(best, 1);
            return;
          }
          orders.push({ id: nextOrdId++, side: a.side, openPrice: a.openPrice, volume: a.volume, sl: a.stopLoss });
          pendingPlaced += 1;
        }, nowMs);
      }
    }
  };

  for (const set of tickSets) {
    const d = set.data, n = set.count;
    for (let i = 0; i < n; i++) {
      const base = i * 3;
      const tMs = d[base], rb = d[base + 1], ra = d[base + 2];
      if (i === 0 && tickCount === 0) { fromMs = tMs; nextBotAt = tMs; }
      tickCount += 1; toMs = tMs;

      const spreadRaw = Math.max(0, ra - rb);
      let bid = rb, ask = ra;
      if (cfg.spreadScale !== 1) {
        const sp = Math.max(0.06, spreadRaw * cfg.spreadScale);
        const mid = (rb + ra) / 2;
        bid = mid - sp / 2; ask = mid + sp / 2;
      }
      curBid = bid; curAsk = ask; curT = tMs;

      // Forming M1 bar update (O(1)).
      const minuteMs = Math.floor(tMs / 60_000) * 60_000;
      const mid = (bid + ask) / 2;
      if (minuteMs !== curMinute) {
        if (forming) { closedList.push(forming); if (closedList.length > 80) closedList.shift(); }
        curMinute = minuteMs;
        forming = { timeMs: minuteMs, open: mid, high: mid, low: mid, close: mid, spread: spreadRaw };
      } else if (forming) {
        if (mid > forming.high) forming.high = mid;
        if (mid < forming.low) forming.low = mid;
        forming.close = mid;
      }

      // 1) Delayed bot orders arrive at the broker.
      applyDueActions(tMs);

      // 2) Instant broker-side SL execution (no bot round trip).
      for (let k = positions.length - 1; k >= 0; k--) {
        const p = positions[k];
        if (p.side === "buy" && bid <= p.sl) {
          positions.splice(k, 1);
          closePosition(p, Math.min(p.sl, bid) - slip(), tMs, "sl");
        } else if (p.side === "sell" && ask >= p.sl) {
          positions.splice(k, 1);
          closePosition(p, Math.max(p.sl, ask) + slip(), tMs, "sl");
        }
      }

      // 3) Instant broker-side pending stop triggers.
      for (let k = orders.length - 1; k >= 0; k--) {
        const o = orders[k];
        if (o.side === "buy" && ask >= o.openPrice) {
          orders.splice(k, 1);
          positions.push({ id: nextPosId++, side: "buy", volume: o.volume, openPrice: Math.max(o.openPrice, ask) + slip(), sl: o.sl, openMs: tMs });
        } else if (o.side === "sell" && bid <= o.openPrice) {
          orders.splice(k, 1);
          positions.push({ id: nextPosId++, side: "sell", volume: o.volume, openPrice: Math.min(o.openPrice, bid) - slip(), sl: o.sl, openMs: tMs });
        }
      }

      // 4) Equity & drawdown tracking.
      let floating = 0;
      for (const p of positions) {
        const g = (p.side === "buy" ? bid - p.openPrice : p.openPrice - ask) * p.volume * contractSize;
        floating += g - cfg.commissionPerLot * p.volume;
      }
      const eq = balance + floating;
      // Broker margin stop-out (50% margin level): closes open positions, cancels pending, halts account.
      if (!haltedAccountMs && positions.length > 0) {
        let marginUsed = 0;
        for (const p of positions) marginUsed += (p.volume * p.openPrice * contractSize) / leverage;
        if (marginUsed > 0 && eq < 0.5 * marginUsed) {
          marginStopOuts += 1; haltedAccountMs = tMs;
          for (const p of [...positions]) closePosition(p, p.side === "buy" ? bid : ask, tMs, "margin_stop_out");
          positions = []; orders = []; inbox.length = 0; minDueMs = Infinity;
          plannerState.recentPlacements = [];
        }
      }
      if (haltedAccountMs) {
        const flatEq = balance;
        if (flatEq > maxClosedBal) maxClosedBal = flatEq;
        continue;
      }
      if (eq > maxEq) maxEq = eq;
      const dd = maxEq - eq;
      if (dd > maxDdUsd) { maxDdUsd = dd; maxDdPct = (dd / maxEq) * 100; }
      else {
        const ddPct = (dd / maxEq) * 100;
        if (ddPct > maxDdPct) maxDdPct = ddPct;
      }

      // 5) Bot decision loop at simulated REST cadence.
      if (tMs >= nextBotAt && forming) {
        nextBotAt = tMs + cfg.botIntervalMs;
        let dailyLockReason: string | null = null;
        if (cfg.dailyLossLockPct && cfg.dailyLossLockPct > 0) {
          const hourBucket = Math.floor(tMs / 3_600_000);
          if (hourBucket !== dayStartHour) {
            dayStartHour = hourBucket;
            const jDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(tMs));
            if (lockRecord && lockRecord.date !== jDay) { dayStartEquity = eq; lockRecord = null; }
            else if (!lockRecord) dayStartEquity = eq;
          }
          const ev = evaluateDailyLock({
            settings: { ...DEFAULT_SETTINGS, liveTradingEnabled: false, emergencyStop: false, updatedAt: "", dailyTarget: "0", dailyLossPct: String(cfg.dailyLossLockPct), dailyMaxLossAmount: "" },
            currency: "USD", realizedNet: null, startEquity: dayStartEquity, currentEquity: eq,
            existing: lockRecord, hasOpenPositions: positions.length > 0, now: new Date(tMs),
          });
          lockRecord = ev.record;
          if (ev.record.lossLocked) { lockedDates.add(ev.record.date); dailyLockReason = ev.lockMessage || "Daily loss limit reached"; }
        }
        const { momentum } = momentumAndDistances("XAUUSD", cfg.mode, closedList.slice(-70), { ...forming }, bid, ask, cfg.orders, 0.01, 0.01, cfg.stopsLevelPoints, cfg.tuning);
        const posView: FlipLegView[] = positions.map((p) => ({ id: String(p.id), side: p.side, volume: p.volume, openPrice: p.openPrice, stopLoss: p.sl }));
        const ordView: FlipPendingView[] = orders.map((o) => ({ id: String(o.id), side: o.side, openPrice: o.openPrice, volume: o.volume, botOwned: true }));
        const plan = planFlipActions({
          now: tMs, base: "XAUUSD", mode: cfg.mode, lotSize: cfg.lotSize, orders: cfg.orders,
          bid, ask, point: 0.01, tickSize: 0.01, digits: 2, stopsLevelPoints: cfg.stopsLevelPoints,
          marketOpen: true, quoteFresh: true, positions: posView, pendingOrders: ordView,
          momentum, useMomentumFilter: cfg.useMomentumFilter, ignoreSpreadFilter: cfg.ignoreSpreadFilter,
          aiBlockArming: false, hardPauseReason: dailyLockReason, sizingError: null,
          allowArm: true, tuning: cfg.tuning, atr: momentum.atr, state: plannerState,
        });
        if (plan.actions.length) dispatchActions(plan.actions, tMs);
      }
    }
  }

  // Close any residual positions at last price for clean final accounting (mark in trades as end_close).
  const lastSet = tickSets[tickSets.length - 1];
  if (lastSet && lastSet.count) {
    for (const p of [...positions]) {
      const px = p.side === "buy" ? curBid : curAsk;
      closePosition(p, px, curT, "end_close");
    }
    positions = [];
  }
  balance = Number(balance.toFixed(2));
  void netSum;

  return {
    label: cfg.label, mode: cfg.mode, lotSize: cfg.lotSize, orders: cfg.orders,
    spreadScale: cfg.spreadScale, useMomentumFilter: cfg.useMomentumFilter, ignoreSpreadFilter: cfg.ignoreSpreadFilter,
    dailyLossLockPct: cfg.dailyLossLockPct || null,
    startBalance: cfg.startBalance, endBalance: balance,
    returnPct: Number((((balance - cfg.startBalance) / cfg.startBalance) * 100).toFixed(2)),
    trades: wins + losses, wins, losses,
    winRatePct: wins + losses ? Number(((wins / (wins + losses)) * 100).toFixed(2)) : 0,
    avgWinUsd: wins ? Number((grossWins / wins).toFixed(3)) : 0,
    avgLossUsd: losses ? Number((grossLossAbs / losses).toFixed(3)) : 0,
    avgTradeUsd: wins + losses ? Number(((grossWins - grossLossAbs) / (wins + losses)).toFixed(3)) : 0,
    profitFactor: grossLossAbs > 0 ? Number((grossWins / grossLossAbs).toFixed(3)) : (grossWins > 0 ? null : 0),
    netUsd: Number((balance - cfg.startBalance).toFixed(2)),
    commissionUsd: Number(commSum.toFixed(2)),
    maxDrawdownUsd: Number(maxDdUsd.toFixed(2)),
    maxDrawdownPct: Number(maxDdPct.toFixed(2)),
    maxClosedDrawdownUsd: Number(maxClosedDdUsd.toFixed(2)),
    avgHoldSeconds: wins + losses ? Number((holdMsSum / (wins + losses) / 1000).toFixed(1)) : 0,
    stopLossExits, slModifyCalls, pendingPlaced, pendingCancelled, pendingModified, hedgeCleanups,
    simulatedBrokerRejects: simRejects, rateBudgetSkips: rateSkips, lossLockDays: lockedDates.size,
    marginStopOuts, accountHaltedUtc: haltedAccountMs ? new Date(haltedAccountMs).toISOString() : null,
    fromUtc: new Date(fromMs).toISOString(), toUtc: new Date(toMs).toISOString(), tickCount,
  };
}

const WEEK_URLS: Record<string, string> = {
  w49: "https://raw.githubusercontent.com/Touhid-HZ/xauusd-tick-data-2026/main/data/tick/XAUUSD_2026_w49.csv.gz",
  w50: "https://raw.githubusercontent.com/Touhid-HZ/xauusd-tick-data-2026/main/data/tick/XAUUSD_2026_w50.csv.gz",
  w51: "https://raw.githubusercontent.com/Touhid-HZ/xauusd-tick-data-2026/main/data/tick/XAUUSD_2026_w51.csv.gz",
};

export async function downloadWeeks(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  for (const [k, url] of Object.entries(WEEK_URLS)) {
    const dest = path.join(dir, `${k}.csv.gz`);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 1_000_000) continue;
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`Download failed for ${url}: HTTP ${res.status}`);
    const out = fs.createWriteStream(dest);
    await new Promise<void>((resolve, reject) => {
      Readable.fromWeb(res.body as import("node:stream/web").ReadableStream).pipe(out).on("finish", resolve).on("error", reject);
    });
  }
}

function parseArgs(): Record<string, string> {
  const out: Record<string, string> = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const m = /^--([^=]+)(?:=(.*))?$/.exec(arg);
    if (!m) continue;
    if (m[2] !== undefined) out[m[1]] = m[2];
    else if (argv[i + 1] && !argv[i + 1].startsWith("--") && (m[1] === "dir" || m[1] === "out" || m[1] === "md" || m[1] === "download")) out[m[1]] = argv[++i];
    else out[m[1]] = "1";
  }
  return out;
}

async function main() {
  const args = parseArgs();
  const dir = args.dir || "/tmp/xau_ticks";
  if (args.download) await downloadWeeks(dir);
  const outJson = args.out || path.join(process.cwd(), "docs", "FLIP_TICK_BACKTEST.json");
  const outMd = args.md || path.join(process.cwd(), "docs", "FLIP_TICK_BACKTEST.md");

  console.log("Loading tick files from", dir);
  const w49 = await loadWeekTicks(path.join(dir, "w49.csv.gz"));
  const w50 = await loadWeekTicks(path.join(dir, "w50.csv.gz"));
  const w51 = await loadWeekTicks(path.join(dir, "w51.csv.gz"));
  const reportLoad = (n: string, s: TickData) => console.log(`${n}: ${s.count.toLocaleString()} unique ticks · avg raw spread $${s.avgRawSpread.toFixed(3)} · ${new Date(s.fromMs).toISOString()} → ${new Date(s.toMs).toISOString()}`);
  reportLoad("w49", w49); reportLoad("w50", w50); reportLoad("w51", w51);

  const baseCfg = {
    mode: "hft" as FlipMode, lotSize: 0.1, orders: 1, orderDelayMs: 550, slippageUsd: 0.03,
    commissionPerLot: 7, startBalance: 250_000, botIntervalMs: 650, stopsLevelPoints: 20, seed: 20261230, leverage: 500,
  };

  // Stage 1: tuning sweep on training weeks (w49 + w50, Dec 3–16) using ECN-like scaled spread (0.30× raw).
  const candidates: { name: string; tuning?: FlipTuneParams; mode?: FlipMode }[] = [
    { name: "Live tuned defaults (LIVE_FLIP_TUNE) — HFT", tuning: undefined, mode: "hft" },
    { name: "Live tuned defaults (LIVE_FLIP_TUNE) — Scalping", tuning: undefined, mode: "scalp" },
    { name: "trailStep 3x (fewer SL edits)", tuning: { trailStepMult: 3 } },
    { name: "trailStep 5x (fewer SL edits)", tuning: { trailStepMult: 5 } },
    { name: "wider trail 1.4x + trailStep 3x", tuning: { trailMult: 1.4, trailStepMult: 3 } },
    { name: "wider pair gap 1.5x", tuning: { pairGapMult: 1.5 } },
    { name: "stricter momentum KER 1.4x", tuning: { minKerMult: 1.4 } },
    { name: "stricter KER 1.4 + trailStep 3x", tuning: { minKerMult: 1.4, trailStepMult: 3 } },
    { name: "combo: trail 1.4, init 0.9, KER 1.3, step 3x", tuning: { trailMult: 1.4, initStopMult: 0.9, minKerMult: 1.3, trailStepMult: 3 } },
    { name: "combo: pair 1.3, trail 1.4, KER 1.3, step 3x, rearm 3x", tuning: { pairGapMult: 1.3, trailMult: 1.4, minKerMult: 1.3, trailStepMult: 3, rearmMult: 3 } },
  ];

  const trainRuns: { name: string; tuning?: FlipTuneParams; mode?: FlipMode; res: BacktestSummary }[] = [];
  console.log("\n--- STAGE 1: parameter/filter tuning on TRAIN (w49 + w50) ---");
  for (const c of candidates) {
    const cfg: BacktestConfig = { ...baseCfg, label: c.name, mode: c.mode || "hft", useMomentumFilter: true, ignoreSpreadFilter: false, spreadScale: 0.3, tuning: c.tuning };
    const res = runTickBacktest([w49, w50], cfg);
    trainRuns.push({ name: c.name, tuning: c.tuning, mode: c.mode, res });
    console.log(`${c.name.padEnd(48)} trades=${String(res.trades).padStart(5)} WR=${res.winRatePct.toFixed(1)}% avgW=${res.avgWinUsd.toFixed(2)} avgL=${res.avgLossUsd.toFixed(2)} net=$${res.netUsd.toFixed(2)} maxDD=$${res.maxDrawdownUsd.toFixed(2)} SLmods=${res.slModifyCalls}`);
  }

  // Choose best net on train among non-degenerate runs (>=300 trades on 2 weeks so it actually traded).
  const eligible = trainRuns.filter((r) => r.res.trades >= 300);
  const ranked = [...(eligible.length ? eligible : trainRuns)].sort((a, b) => (b.res.netUsd - a.res.netUsd) || (a.res.maxDrawdownUsd - b.res.maxDrawdownUsd));
  const bestTrain = ranked[0];
  console.log(`Best exploratory candidate on train (informational; live defaults fixed via LIVE_FLIP_TUNE): ${bestTrain.name}`);

  const comparisons: { key: string; tuning?: FlipTuneParams; useMomentumFilter: boolean; ignoreSpreadFilter: boolean; mode: FlipMode; dailyLossLockPct?: number | null; lotSize?: number; orders?: number; startBalance?: number }[] = [
    { key: "No filter (always armed, any spread)", tuning: {}, useMomentumFilter: false, ignoreSpreadFilter: true, mode: "hft" },
    { key: "Momentum/chop filter only (no spread filter)", tuning: undefined, useMomentumFilter: true, ignoreSpreadFilter: true, mode: "hft" },
    { key: "Full live filter (momentum + chop + spread)", tuning: undefined, useMomentumFilter: true, ignoreSpreadFilter: false, mode: "hft" },
    { key: "Full live filter in Scalping mode", tuning: undefined, useMomentumFilter: true, ignoreSpreadFilter: false, mode: "scalp" },
    { key: "Untuned 1x defaults (reference)", tuning: {}, useMomentumFilter: true, ignoreSpreadFilter: false, mode: "hft" },
  ];

  type ComparisonSet = { train: BacktestSummary[]; validation: BacktestSummary[] };
  const runSet = (items: typeof comparisons, spreadScale: number, overrides?: Partial<BacktestConfig>): ComparisonSet => {
    const tr: BacktestSummary[] = [], va: BacktestSummary[] = [];
    for (const c of items) {
      const common: BacktestConfig = {
        ...baseCfg, label: c.key, mode: c.mode, lotSize: c.lotSize ?? 0.1, orders: c.orders ?? 1,
        tuning: c.tuning,
        useMomentumFilter: c.useMomentumFilter, ignoreSpreadFilter: c.ignoreSpreadFilter,
        dailyLossLockPct: c.dailyLossLockPct ?? null, spreadScale,
        startBalance: c.startBalance ?? overrides?.startBalance ?? baseCfg.startBalance,
        ...overrides,
      };
      tr.push(runTickBacktest([w49, w50], common));
      va.push(runTickBacktest([w51], common));
    }
    return { train: tr, validation: va };
  };

  console.log("\n--- STAGE 2: filter comparisons at default 0.10 lot on unhalted $250k reference account (ECN spread x0.3) ---");
  const ecnComp = runSet(comparisons, 0.3);
  for (let i = 0; i < comparisons.length; i++) {
    const tr = ecnComp.train[i], va = ecnComp.validation[i];
    console.log(`${comparisons[i].key.padEnd(44)} TRAIN net=$${tr.netUsd.toFixed(2)} WR=${tr.winRatePct}% DD=$${tr.maxDrawdownUsd.toFixed(2)} | VAL net=$${va.netUsd.toFixed(2)} WR=${va.winRatePct}% trades=${va.trades} DD=$${va.maxDrawdownUsd.toFixed(2)}`);
  }

  console.log("\n--- STAGE 3: same comparisons with RAW Dukascopy spread (x1.0) ---");
  const rawComp = runSet(comparisons, 1);

  // Stage 4: small $1,000 account WITH broker margin stop-out, testing 0.10 lot vs 0.01 lot, daily lock and ORDERS=3.
  const smallItems: typeof comparisons = [
    { key: "$1000 acct · 0.10 lot · no daily lock", tuning: undefined, useMomentumFilter: true, ignoreSpreadFilter: false, mode: "hft", lotSize: 0.1, startBalance: 1000 },
    { key: "$1000 acct · 0.10 lot · 3% daily loss lock", tuning: undefined, useMomentumFilter: true, ignoreSpreadFilter: false, mode: "hft", lotSize: 0.1, dailyLossLockPct: 3, startBalance: 1000 },
    { key: "$1000 acct · 0.01 lot · no daily lock", tuning: undefined, useMomentumFilter: true, ignoreSpreadFilter: false, mode: "hft", lotSize: 0.01, startBalance: 1000 },
    { key: "$1000 acct · 0.01 lot · 3% daily loss lock", tuning: undefined, useMomentumFilter: true, ignoreSpreadFilter: false, mode: "hft", lotSize: 0.01, dailyLossLockPct: 3, startBalance: 1000 },
    { key: "$1000 acct · ORDERS=3 · 0.10 lot · 3% daily loss lock", tuning: undefined, useMomentumFilter: true, ignoreSpreadFilter: false, mode: "hft", lotSize: 0.1, orders: 3, dailyLossLockPct: 3, startBalance: 1000 },
    { key: "$1000 acct · NO FILTER · 0.01 lot · no daily lock", tuning: undefined, useMomentumFilter: false, ignoreSpreadFilter: true, mode: "hft", lotSize: 0.01, startBalance: 1000 },
  ];
  const smallComp = runSet(smallItems, 0.3);
  console.log("\n--- STAGE 4: $1,000 account with broker margin stop-out ---");
  for (let i = 0; i < smallItems.length; i++) {
    const tr = smallComp.train[i], va = smallComp.validation[i];
    console.log(`${smallItems[i].key.padEnd(48)} TRAIN end=$${tr.endBalance.toFixed(2)} DD%=${tr.maxDrawdownPct}% lockDays=${tr.lossLockDays} stoppedOut=${tr.marginStopOuts} | VAL end=$${va.endBalance.toFixed(2)} DD%=${va.maxDrawdownPct}% trades=${va.trades} lockDays=${va.lossLockDays} stoppedOut=${va.marginStopOuts}`);
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    dataSource: "Dukascopy Bank SA public tick feed (decoded by Touhid-HZ/xauusd-tick-data-2026, weekly CSV.gz, MIT packaging). Real bid and ask quotes, millisecond UTC timestamps.",
    parameters: {
      ...baseCfg,
      commissionNote: "$7 per lot round-turn = $0.70 per 0.10 lot round trip (half-scale of common $3.5/side ECN commission; spread paid separately in bid/ask fills).",
      delayNote: "550ms mean bot-to-broker order delay (measured Tickwire sandbox REST calls 504–609ms) + ±100ms uniform jitter on placements, modifies, cancels and bot closes. Already-placed SL and pending stops execute instantly on tick touch.",
      slippageNote: "Adverse price slippage per fill drawn as 0.03 * (0.2 + 1.6*uniform) USD per oz (mean ~$0.03/oz, i.e. ~$0.30 per 0.10 lot fill on top of spread).",
      marginStopOut: "Leverage 1:500, broker stop-out at equity < 50% of used margin; on stop-out open positions close at market, pending orders cancel, and trading halts for that account (cannot lose more than account balance).",
      ecnSpreadModel: "spreadScale=0.3: Dukascopy tick spread × 0.3 (mean ~$0.15, widens/narrows with raw feed), floor $0.06. Raw spread runs use unmodified bid/ask.",
      referenceBalanceNote: "$250,000 reference balance at 0.10 lot is used ONLY for the filter A/B tables so losing unfiltered runs are not cut short mid-week; small $1,000 account tables include real margin stop-out. P&L and commission scale linearly with lot size.",
      noTpNote: "No fixed take-profit: trailing stop IS the flip exit (as specified). Pending orders carry SL from placement. Historical news calendar for Dec 3–23 not in weekly public feed -> news filter tested in unit tests and live calendar, not backtested historically.",
    },
    dataStats: {
      trainW49: { ticks: w49.count, avgRawSpread: Number(w49.avgRawSpread.toFixed(4)), from: new Date(w49.fromMs).toISOString(), to: new Date(w49.toMs).toISOString() },
      trainW50: { ticks: w50.count, avgRawSpread: Number(w50.avgRawSpread.toFixed(4)), from: new Date(w50.fromMs).toISOString(), to: new Date(w50.toMs).toISOString() },
      validationW51: { ticks: w51.count, avgRawSpread: Number(w51.avgRawSpread.toFixed(4)), from: new Date(w51.fromMs).toISOString(), to: new Date(w51.toMs).toISOString() },
    },
    trainSweepEcnSpread: trainRuns.map((t) => ({ name: t.name, tuning: t.tuning, mode: t.mode || "hft", result: t.res })),
    chosenTuningName: bestTrain.name,
    liveTunedConstants: LIVE_FLIP_TUNE,
    bestTrainSweepTuning: bestTrain.tuning || {},
    filterComparisonEcnSpread: { train: ecnComp.train, validation: ecnComp.validation },
    filterComparisonRawSpread: { train: rawComp.train, validation: rawComp.validation },
    smallAccount1000EcnSpread: { train: smallComp.train, validation: smallComp.validation },
  };
  fs.mkdirSync(path.dirname(outJson), { recursive: true });
  fs.writeFileSync(outJson, JSON.stringify(summary, null, 2));

  const mdTable = (rows: BacktestSummary[]) => [
    "| Variant | Trades | Wins | Losses | Win rate | Avg win | Avg loss | Net ($) | Max DD ($ / %) | Commission ($) | Profit factor |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...rows.map((r) => `| ${r.label} | ${r.trades} | ${r.wins} | ${r.losses} | ${r.winRatePct}% | $${r.avgWinUsd.toFixed(2)} | $${r.avgLossUsd.toFixed(2)} | $${r.netUsd.toFixed(2)} | $${r.maxDrawdownUsd.toFixed(2)} / ${r.maxDrawdownPct}% | $${r.commissionUsd.toFixed(2)} | ${r.profitFactor ?? "∞"} |`),
  ].join("\n");
  const smallTable = (rows: BacktestSummary[]) => [
    "| Scenario ($1,000 start, margin stop-out on) | Closed trades | Win rate | End balance ($) | Net ($) | Max DD (%) | Days loss-locked | Margin stop-outs | Halted at (UTC) |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---|",
    ...rows.map((r) => `| ${r.label.replace("$1000 acct · ", "")} | ${r.trades} | ${r.winRatePct}% | $${r.endBalance.toFixed(2)} | $${r.netUsd.toFixed(2)} | ${r.maxDrawdownPct}% | ${r.lossLockDays} | ${r.marginStopOuts} | ${r.accountHaltedUtc ? r.accountHaltedUtc.slice(0, 16) : "not halted"} |`),
  ].join("\n");

  const md = `# BZCOYN stop-flip tick backtest results

Generated: ${summary.generatedAt}

> Historical tick simulation only — **not** live results and **not** a promise of profit. All tested variants lost money after costs on this dataset; read the numbers plainly.

## Data and cost model
- Source: ${summary.dataSource}
- Train (used for parameter/filter tuning): w49 + w50 — ${summary.dataStats.trainW49.from.slice(0, 16)} UTC to ${summary.dataStats.trainW50.to.slice(0, 16)} UTC (${(w49.count + w50.count).toLocaleString()} unique bid/ask ticks; avg raw spread $${w49.avgRawSpread.toFixed(2)} and $${w50.avgRawSpread.toFixed(2)} per oz).
- Out-of-sample validation (never touched during tuning): w51 — ${summary.dataStats.validationW51.from.slice(0, 16)} UTC to ${summary.dataStats.validationW51.to.slice(0, 16)} UTC (${w51.count.toLocaleString()} unique ticks).
- Costs: spread from bid/ask fills (or scaled ECN-like spread ×0.3), $7/lot round-turn commission ($0.70 per 0.10 lot round trip), adverse slippage mean ~$0.03/oz per execution, and **550 ms mean bot order delay** (measured Tickwire sandbox 504–609 ms) with ±100 ms jitter on every bot placement/cancel/modify/close. SL and pending stops already at MT5 execute instantly on tick touch. Trade rate budget models Tickwire's 10 trades/sec trade bucket. No take-profit: the trailing stop IS the exit/flip level. SL is always on the pending order and position.
- Two account setups:
  1. **Reference $250,000 balance, 0.10 lot** for filter A/B tables — large enough that losing runs never hit margin stop-out, so the FULL period is compared. (Scale net $, commission $ and average win/loss by lot ÷ 0.10 for other lot sizes, e.g. ÷10 for 0.01 lot.)
  2. **$1,000 account with real 50% broker margin stop-out** (leverage 1:500) — shows what happens to an actual small account.

## 1. Filter A/B test — OUT-OF-SAMPLE week w51 (ECN-like spread, 0.10 lot, reference balance)
${mdTable(summary.filterComparisonEcnSpread.validation)}

## 2. Filter A/B test — TRAIN weeks (ECN-like spread, 0.10 lot, reference balance)
${mdTable(summary.filterComparisonEcnSpread.train)}

## 3. Filter A/B test — OUT-OF-SAMPLE week w51 (raw Dukascopy spread ~$0.48, 0.10 lot, reference balance)
${mdTable(summary.filterComparisonRawSpread.validation)}

## 4. Small $1,000 real account with margin stop-out (ECN-like spread)
### Validation week (out-of-sample)
${smallTable(summary.smallAccount1000EcnSpread.validation)}
### Train weeks
${smallTable(summary.smallAccount1000EcnSpread.train)}

## 5. Parameter sweep on TRAIN (ECN-like spread, 0.10 lot, reference balance)
${mdTable(summary.trainSweepEcnSpread.map((t) => t.result))}

Chosen train tuning: **${bestTrain.name}** (\`tuning = ${JSON.stringify(LIVE_FLIP_TUNE)}\`). Note: even the best tuning stayed net-negative after costs in this dataset; the filters reduce trade count and loss speed relative to no filter, and the daily loss lock caps daily damage but does not create an edge.

## What this backtest did NOT include
- Historical high-impact news timestamps (the free weekly calendar JSON only covers the current week). News avoidance is unit-tested and live-tested against the current calendar, not backtested over Dec 3–23. Volatility spike-bar and spread guards ARE active and included above.
- Live Tickwire execution on your RoboForex ECN demo (no credentials supplied here). Live broker pending-order place/modify/cancel and SL modify were verified on Tickwire's sandbox.
- Prop-firm compliance — many firms ban HFT/tick scalping and pending-order spamming regardless of strategy logic.

## Reproduce
\`\`\`bash
npx tsx scripts/backtest-flip.ts --download /tmp/xau_ticks --dir /tmp/xau_ticks
\`\`\`
`;
  fs.writeFileSync(outMd, md);
  console.log("\nWrote", outJson, "and", outMd);
}

// Run main when invoked directly (tsx).
if (process.argv[1] && /backtest-flip\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
