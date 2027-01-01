"""16 distinct mechanical scalping/day-trading strategies distilled from the user's 51 Drive docs.

All run on M5 execution bars with M15 and H1 higher-timeframe context (24/7 Weltrade SyntX,
no session filters). Returns lists of Signal(side, bar_idx, entry, stop, target, reason).
"""
from __future__ import annotations

from dataclasses import dataclass
import numpy as np
import pandas as pd


@dataclass
class SSignal:
    side: str         # "buy" | "sell"
    idx: int          # M5 bar index where signal is known at bar close (enter next bar open)
    entry: float
    stop: float
    target: float
    reason: str


STRATEGY_CATALOG = [
    ("trendline_break_pocket", "Ali Crooks Trendline Break Pocket (21 EMA + 2R)", ["new_ali_crooks_trendline_break.md"]),
    ("break_and_retest", "Break & Retest S/R Polarity Flip", ["new_break_and_retest.md", "old_pabifx_domain2.md"]),
    ("crt_candle_range", "Candle Range Theory (H1 Sweep + M5 OB)", ["new_carles_cluti_crt.md", "old_candle_range_theory.md"]),
    ("amd_power_of_3", "AMD / Power of 3 (Accumulation-Manipulation-Distribution)", ["new_amd.md", "new_wwa.md"]),
    ("fibo_amd", "Fibo + AMD (-0.23/-0.30 Sweep -> 1.618 Target)", ["new_fibo_amd.md", "old_fibonacci_alchemist.md"]),
    ("structure_ote", "Structure & OTE (0.618-0.786 Retracement)", ["new_trader_mayne_structure_ote.md", "new_market_structure.md", "new_market_structure_basic.md", "old_njat_structure_timeframes.md"]),
    ("tradable_order_blocks", "Tradable Order Blocks (Fresh Displacement OB)", ["new_tradable_order_blocks.md", "new_vertex_free_playbook.md", "new_vertex_trade_story.md", "new_smart_money_entry_types.md"]),
    ("supply_demand_flip", "Supply & Demand Flip (WCFX / FREE SD / Structure First)", ["new_free_sd.md", "old_wcfx_snd_basics.md", "old_structure_first.md", "old_lesson2_trading_tactics_2.md", "old_lesson3_trading_tactics_3.md", "old_lesson4_htf_case_study.md"]),
    ("alchemist_msnr", "Alchemist MSNR + LiT Inducement", ["new_alchemist_msnr.md", "old_alchemist_2_00.md", "old_ebook_alchemist_abayfx.md", "old_isc_msnr_optimized.md", "old_mst_50.md"]),
    ("ict_fvg_ifvg", "ICT FVG / IFVG Consequent Encroachment", ["new_ict_snipers.md", "new_ict_advance_structure.md", "new_abraham_perez_nasdaq_ict_scalping.md", "old_fstraders.md"]),
    ("liquidity_sweep_trap", "Liquidity Sweep & Rejection Trap", ["new_liquidity_by_trader_zed.md", "new_marco_trades_liquidity_playbook.md", "new_understanding_liquidity.md", "old_alphafx_price_action_guide.md"]),
    ("engulfing_bar_entry", "Engulfing Bar Value Entry (Lesson 3)", ["old_lesson3_engulfing_bar.md"]),
    ("measured_move_trend", "Marci Silfrain Measured Move Pullback (Little RZY)", ["new_marci_silfrain_measured_move.md", "old_one_pattern_one_million.md"]),
    ("momentum_effort", "RefinedFX Momentum Speed Filter", ["new_momentum.md"]),
    ("failure_wave_scalp", "Failure Wave / Giant Killer M-W Pattern", ["new_rajan_dhall_failure_wave.md", "old_giant_killer_strategy.md"]),
    ("smc_scalper_combined", "Combined SMC-Liquidity Scalper v1 (24/7)", ["SYNTHESIS.md", "new_smart_money_concept.md", "new_smart_money_concept_trading_strategy.md", "old_carlfx_blueprint.md"]),
]

SKIPPED_DOCS = [
    ("new_trader_kane_smt_divergence.md", "Requires two correlated markets diverging; Weltrade SyntX synthetic indices are independent algorithmic feeds with no correlated sibling pair."),
    ("new_andrea_unger_mechanical.md", "Meta-framework for building and walk-forward validating mechanical strategies (applied across the whole backtest rather than as a standalone signal)."),
    ("old_njat_week1_observation.md", "Discretionary candle-by-candle observation drill with no entry, stop, or target rules."),
    ("old_price_order_delivery_fuad.md", "Conceptual 3-page essay on institutional order delivery without codable triggers."),
    ("old_eagle_way_bacardi_fx.md / new_eagle_way_bacardi_fx_docx.md", "Duplicate motivational/screenshot booklet lacking objective mechanical entry/exit rules."),
]


def _ema(arr: np.ndarray, n: int) -> np.ndarray:
    return pd.Series(arr).ewm(span=n, adjust=False).mean().to_numpy()


def _atr(h: np.ndarray, l: np.ndarray, c: np.ndarray, n: int = 14) -> np.ndarray:
    pc = np.roll(c, 1)
    pc[0] = c[0]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    return pd.Series(tr).ewm(alpha=1.0 / n, adjust=False).mean().to_numpy()


def _rsi(c: np.ndarray, n: int = 14) -> np.ndarray:
    d = np.diff(c, prepend=c[0])
    up = pd.Series(np.maximum(d, 0.0)).ewm(alpha=1.0 / n, adjust=False).mean().to_numpy()
    dn = pd.Series(np.maximum(-d, 0.0)).ewm(alpha=1.0 / n, adjust=False).mean().to_numpy()
    rs = np.where(dn > 1e-12, up / dn, 100.0)
    return 100.0 - 100.0 / (1.0 + rs)


def _pivots(h: np.ndarray, l: np.ndarray, left: int = 3, right: int = 3):
    """Zero-lookahead confirmed fractal pivots: pivot at p is only known at bar p + right."""
    n = len(h)
    ph = np.full(n, np.nan)
    pl = np.full(n, np.nan)
    for i in range(left + right, n):
        p = i - right
        if h[p] == np.max(h[p - left : p + right + 1]):
            ph[i] = h[p]
        if l[p] == np.min(l[p - left : p + right + 1]):
            pl[i] = l[p]
    return ph, pl


def _align_htf(m5_index: pd.DatetimeIndex, htf: pd.DataFrame, tf_delta: pd.Timedelta) -> pd.DataFrame:
    """Align closed HTF bars onto M5 timestamps with zero lookahead."""
    hc = htf.copy()
    hc["close_t"] = hc.index + tf_delta
    hc = hc.set_index("close_t")
    aligned = hc.reindex(m5_index, method="ffill")
    return aligned


def prep_context(m5: pd.DataFrame, m15: pd.DataFrame, h1: pd.DataFrame, spread: float) -> dict:
    o = m5["open"].to_numpy(float)
    h = m5["high"].to_numpy(float)
    l = m5["low"].to_numpy(float)
    c = m5["close"].to_numpy(float)
    atr5 = _atr(h, l, c, 14)
    ema21 = _ema(c, 21)
    ema50 = _ema(c, 50)
    rsi14 = _rsi(c, 14)
    ph5, pl5 = _pivots(h, l, 3, 3)

    # H1 bias (EMA 20 vs 50 on closed H1 bars)
    h1c = h1["close"].to_numpy(float)
    h1_df = h1.copy()
    h1_df["ema20"] = _ema(h1c, 20)
    h1_df["ema50"] = _ema(h1c, 50)
    h1_df["prev_h"] = h1_df["high"].shift(1)
    h1_df["prev_l"] = h1_df["low"].shift(1)
    h1_df["crt_bull"] = (h1_df["low"] < h1_df["prev_l"]) & (h1_df["close"] > h1_df["prev_l"])
    h1_df["crt_bear"] = (h1_df["high"] > h1_df["prev_h"]) & (h1_df["close"] < h1_df["prev_h"])
    h1_al = _align_htf(m5.index, h1_df, pd.Timedelta(hours=1))
    h1_bias = np.where(h1_al["ema20"].to_numpy(float) > h1_al["ema50"].to_numpy(float), 1, -1)

    # M15 context
    m15_df = m15.copy()
    m15_df["atr15"] = _atr(m15["high"].to_numpy(float), m15["low"].to_numpy(float), m15["close"].to_numpy(float), 14)
    m15_df["roll_hi"] = m15_df["high"].rolling(20, min_periods=5).max()
    m15_df["roll_lo"] = m15_df["low"].rolling(20, min_periods=5).min()
    m15_al = _align_htf(m5.index, m15_df, pd.Timedelta(minutes=15))

    return {
        "o": o, "h": h, "l": l, "c": c, "n": len(c), "idx": m5.index,
        "atr5": atr5, "ema21": ema21, "ema50": ema50, "rsi14": rsi14,
        "ph5": ph5, "pl5": pl5, "spread": spread,
        "h1_bias": h1_bias,
        "h1_high": h1_al["high"].to_numpy(float), "h1_low": h1_al["low"].to_numpy(float),
        "h1_prev_h": h1_al["prev_h"].to_numpy(float), "h1_prev_l": h1_al["prev_l"].to_numpy(float),
        "crt_bull": h1_al["crt_bull"].fillna(False).to_numpy(bool),
        "crt_bear": h1_al["crt_bear"].fillna(False).to_numpy(bool),
        "atr15": m15_al["atr15"].bfill().to_numpy(float),
        "m15_hi": m15_al["roll_hi"].bfill().to_numpy(float),
        "m15_lo": m15_al["roll_lo"].bfill().to_numpy(float),
    }


def _valid_sl(entry: float, stop: float, atr: float, spread: float) -> bool:
    d = abs(entry - stop)
    min_d = max(spread * 2.5, atr * 0.6)
    max_d = atr * 4.5
    return min_d <= d <= max_d


def generate_strategy(name: str, ctx: dict) -> list[SSignal]:
    o, h, l, c, n = ctx["o"], ctx["h"], ctx["l"], ctx["c"], ctx["n"]
    atr, ema21, ema50, rsi = ctx["atr5"], ctx["ema21"], ctx["ema50"], ctx["rsi14"]
    ph, pl, sp, h1b = ctx["ph5"], ctx["pl5"], ctx["spread"], ctx["h1_bias"]
    sigs: list[SSignal] = []
    min_gap = 6  # avoid duplicate triggers on consecutive M5 bars
    last_i = -100

    def emit(i: int, side: str, stop: float, rr: float = 2.0, tp_override: float | None = None, reason: str = ""):
        nonlocal last_i
        if i - last_i < min_gap or i >= n - 2:
            return
        entry = c[i]
        if side == "buy" and stop >= entry:
            return
        if side == "sell" and stop <= entry:
            return
        if not _valid_sl(entry, stop, atr[i], sp):
            return
        dist = abs(entry - stop)
        tp = tp_override if tp_override is not None else (entry + rr * dist if side == "buy" else entry - rr * dist)
        if side == "buy" and tp <= entry + 1.2 * dist:
            tp = entry + rr * dist
        if side == "sell" and tp >= entry - 1.2 * dist:
            tp = entry - rr * dist
        sigs.append(SSignal(side, i, entry, stop, tp, reason or name))
        last_i = i

    if name == "trendline_break_pocket":
        # Ali Crooks: trendline break + momentum shift (final LH/HL break) + 21 EMA pullback + fixed 2R
        sh_pts: list[tuple[int, float]] = []
        sl_pts: list[tuple[int, float]] = []
        pending: dict | None = None  # {"side", "target", "exp"}
        for i in range(30, n - 2):
            if not np.isnan(ph[i]):
                sh_pts.append((i - 3, ph[i]))
                sh_pts = sh_pts[-5:]
            if not np.isnan(pl[i]):
                sl_pts.append((i - 3, pl[i]))
                sl_pts = sl_pts[-5:]
            # Detect falling trendline break + final LH break -> bullish momentum shift
            if len(sh_pts) >= 2 and sh_pts[-1][1] < sh_pts[-2][1]:
                x1, y1 = sh_pts[-2]
                x2, y2 = sh_pts[-1]
                if x2 > x1:
                    tl_now = y2 + (y2 - y1) * (i - x2) / (x2 - x1)
                    if c[i] > tl_now and c[i] > y2 and c[i - 1] <= y2:
                        pending = {"side": "buy", "target": float(np.max(h[max(0, i - 3):i + 1])), "exp": i + 18}
            if len(sl_pts) >= 2 and sl_pts[-1][1] > sl_pts[-2][1]:
                x1, y1 = sl_pts[-2]
                x2, y2 = sl_pts[-1]
                if x2 > x1:
                    tl_now = y2 + (y2 - y1) * (i - x2) / (x2 - x1)
                    if c[i] < tl_now and c[i] < y2 and c[i - 1] >= y2:
                        pending = {"side": "sell", "target": float(np.min(l[max(0, i - 3):i + 1])), "exp": i + 18}
            if pending is not None:
                if i > pending["exp"]:
                    pending = None
                    continue
                if pending["side"] == "buy":
                    pending["target"] = max(pending["target"], h[i])
                    # Pullback touch of 21 EMA with bullish close
                    if l[i] <= ema21[i] * 1.0005 and c[i] > o[i] and c[i] >= ema21[i] * 0.9995:
                        tp_dist = pending["target"] - c[i]
                        # Clean-air check: enough room to target
                        if tp_dist >= max(atr[i] * 1.4, sp * 5):
                            sl_px = c[i] - 0.5 * tp_dist  # exact 2:1 R:R per Ali Crooks
                            emit(i, "buy", sl_px, rr=2.0, tp_override=pending["target"], reason="ali_crooks_tl_21ema")
                            pending = None
                else:
                    pending["target"] = min(pending["target"], l[i])
                    if h[i] >= ema21[i] * 0.9995 and c[i] < o[i] and c[i] <= ema21[i] * 1.0005:
                        tp_dist = c[i] - pending["target"]
                        if tp_dist >= max(atr[i] * 1.4, sp * 5):
                            sl_px = c[i] + 0.5 * tp_dist
                            emit(i, "sell", sl_px, rr=2.0, tp_override=pending["target"], reason="ali_crooks_tl_21ema")
                            pending = None

    elif name == "break_and_retest":
        last_sh = last_sl = np.nan
        broken = None  # ("buy"|"sell", level, exp)
        for i in range(25, n - 2):
            if not np.isnan(ph[i]):
                last_sh = ph[i]
            if not np.isnan(pl[i]):
                last_sl = pl[i]
            if not np.isnan(last_sh) and c[i] > last_sh + 0.3 * atr[i] and c[i - 1] <= last_sh + 0.3 * atr[i]:
                broken = ("buy", last_sh, i + 15)
            elif not np.isnan(last_sl) and c[i] < last_sl - 0.3 * atr[i] and c[i - 1] >= last_sl - 0.3 * atr[i]:
                broken = ("sell", last_sl, i + 15)
            if broken is not None:
                side, lvl, exp = broken
                if i > exp:
                    broken = None
                    continue
                if side == "buy" and l[i] <= lvl + 0.35 * atr[i] and c[i] > lvl and c[i] > o[i]:
                    emit(i, "buy", min(l[i], lvl) - 0.3 * atr[i], rr=2.0, reason="break_retest_sup")
                    broken = None
                elif side == "sell" and h[i] >= lvl - 0.35 * atr[i] and c[i] < lvl and c[i] < o[i]:
                    emit(i, "sell", max(h[i], lvl) + 0.3 * atr[i], rr=2.0, reason="break_retest_res")
                    broken = None

    elif name == "crt_candle_range":
        cb, cs = ctx["crt_bull"], ctx["crt_bear"]
        h1h, h1l = ctx["h1_high"], ctx["h1_low"]
        for i in range(25, n - 2):
            if cb[i] and c[i] > o[i] and (c[i] - o[i]) >= 0.6 * atr[i]:
                sl_px = min(l[i], l[i - 1]) - 0.25 * atr[i]
                tp_px = h1h[i] if not np.isnan(h1h[i]) and h1h[i] > c[i] + 1.5 * (c[i] - sl_px) else None
                emit(i, "buy", sl_px, rr=2.0, tp_override=tp_px, reason="crt_h1_bull_sweep")
            elif cs[i] and c[i] < o[i] and (o[i] - c[i]) >= 0.6 * atr[i]:
                sl_px = max(h[i], h[i - 1]) + 0.25 * atr[i]
                tp_px = h1l[i] if not np.isnan(h1l[i]) and h1l[i] < c[i] - 1.5 * (sl_px - c[i]) else None
                emit(i, "sell", sl_px, rr=2.0, tp_override=tp_px, reason="crt_h1_bear_sweep")

    elif name == "amd_power_of_3":
        for i in range(25, n - 2):
            acc_h = np.max(h[i - 13 : i - 1])
            acc_l = np.min(l[i - 13 : i - 1])
            rng = acc_h - acc_l
            if rng <= 0 or rng > 2.2 * ctx["atr15"][i]:
                continue
            # Manipulation below accumulation low + distribution close back inside
            if l[i] < acc_l and c[i] > acc_l and c[i] > o[i]:
                emit(i, "buy", l[i] - 0.25 * atr[i], rr=2.0, reason="amd_bull_manip")
            elif h[i] > acc_h and c[i] < acc_h and c[i] < o[i]:
                emit(i, "sell", h[i] + 0.25 * atr[i], rr=2.0, reason="amd_bear_manip")

    elif name == "fibo_amd":
        for i in range(25, n - 2):
            acc_h = np.max(h[i - 15 : i - 2])
            acc_l = np.min(l[i - 15 : i - 2])
            rng = acc_h - acc_l
            if rng < 0.8 * atr[i] or rng > 2.5 * ctx["atr15"][i]:
                continue
            # Sweep into -0.23..-0.40 Fib extension and snap back inside
            if l[i] <= acc_l - 0.23 * rng and l[i] >= acc_l - 0.55 * rng and c[i] > acc_l:
                tp_fib = acc_l + 1.618 * rng
                emit(i, "buy", l[i] - 0.2 * atr[i], rr=2.0, tp_override=tp_fib, reason="fibo_amd_bull")
            elif h[i] >= acc_h + 0.23 * rng and h[i] <= acc_h + 0.55 * rng and c[i] < acc_h:
                tp_fib = acc_h - 1.618 * rng
                emit(i, "sell", h[i] + 0.2 * atr[i], rr=2.0, tp_override=tp_fib, reason="fibo_amd_bear")

    elif name == "structure_ote":
        m15h, m15l = ctx["m15_hi"], ctx["m15_lo"]
        for i in range(30, n - 2):
            rng = m15h[i] - m15l[i]
            if rng <= atr[i] * 2.0:
                continue
            if h1b[i] == 1:
                ote_hi = m15h[i] - 0.618 * rng
                ote_lo = m15h[i] - 0.786 * rng
                if ote_lo <= l[i] <= ote_hi and c[i] > o[i] and c[i] > ema21[i] * 0.998:
                    emit(i, "buy", m15l[i] - 0.15 * atr[i], rr=2.0, reason="ote_bull_618_786")
            else:
                ote_lo = m15l[i] + 0.618 * rng
                ote_hi = m15l[i] + 0.786 * rng
                if ote_lo <= h[i] <= ote_hi and c[i] < o[i] and c[i] < ema21[i] * 1.002:
                    emit(i, "sell", m15h[i] + 0.15 * atr[i], rr=2.0, reason="ote_bear_618_786")

    elif name == "tradable_order_blocks":
        bull_ob = bear_ob = None  # (lo, hi, exp)
        for i in range(25, n - 2):
            body = abs(c[i] - o[i])
            if body >= 1.5 * atr[i]:
                if c[i] > o[i] and c[i - 1] < o[i - 1]:
                    bull_ob = (l[i - 1], h[i - 1], i + 36)
                elif c[i] < o[i] and c[i - 1] > o[i - 1]:
                    bear_ob = (l[i - 1], h[i - 1], i + 36)
            if bull_ob is not None:
                lo_z, hi_z, exp = bull_ob
                if i > exp or c[i] < lo_z:
                    bull_ob = None
                elif h1b[i] == 1 and l[i] <= hi_z and c[i] > o[i] and c[i] > lo_z:
                    emit(i, "buy", lo_z - 0.25 * atr[i], rr=2.0, reason="tradable_ob_bull")
                    bull_ob = None
            if bear_ob is not None:
                lo_z, hi_z, exp = bear_ob
                if i > exp or c[i] > hi_z:
                    bear_ob = None
                elif h1b[i] == -1 and h[i] >= lo_z and c[i] < o[i] and c[i] < hi_z:
                    emit(i, "sell", hi_z + 0.25 * atr[i], rr=2.0, reason="tradable_ob_bear")
                    bear_ob = None

    elif name == "supply_demand_flip":
        # DBR / RBD base followed by strong departure (> 1.8 ATR over 2 bars), then retest
        dem = sup = None
        for i in range(25, n - 2):
            base_rng = h[i - 2] - l[i - 2]
            if base_rng <= 1.1 * atr[i]:
                if (c[i] - o[i - 1]) >= 1.8 * atr[i] and c[i] > h[i - 2]:
                    dem = (l[i - 2], h[i - 2], i + 30)
                elif (o[i - 1] - c[i]) >= 1.8 * atr[i] and c[i] < l[i - 2]:
                    sup = (l[i - 2], h[i - 2], i + 30)
            if dem is not None:
                lo_z, hi_z, exp = dem
                if i > exp or c[i] < lo_z:
                    dem = None
                elif l[i] <= hi_z and c[i] > o[i]:
                    emit(i, "buy", lo_z - 0.25 * atr[i], rr=2.0, reason="sd_dbr_retest")
                    dem = None
            if sup is not None:
                lo_z, hi_z, exp = sup
                if i > exp or c[i] > hi_z:
                    sup = None
                elif h[i] >= lo_z and c[i] < o[i]:
                    emit(i, "sell", hi_z + 0.25 * atr[i], rr=2.0, reason="sd_rbd_retest")
                    sup = None

    elif name == "alchemist_msnr":
        # Malaysian SNR A/V pivot + internal inducement sweep before tapping key SNR
        sh_list: list[float] = []
        sl_list: list[float] = []
        for i in range(30, n - 2):
            if not np.isnan(ph[i]):
                sh_list.append(ph[i])
                sh_list = sh_list[-4:]
            if not np.isnan(pl[i]):
                sl_list.append(pl[i])
                sl_list = sl_list[-4:]
            # Bullish MSNR: recent inducement low swept while tapping deeper SNR low
            if len(sl_list) >= 2 and sl_list[-1] > sl_list[-2]:
                idm, snr = sl_list[-1], sl_list[-2]
                if l[i] < idm and l[i] <= snr + 0.4 * atr[i] and c[i] > snr and c[i] > o[i]:
                    emit(i, "buy", min(l[i], snr) - 0.25 * atr[i], rr=2.0, reason="msnr_lit_bull")
            if len(sh_list) >= 2 and sh_list[-1] < sh_list[-2]:
                idm, snr = sh_list[-1], sh_list[-2]
                if h[i] > idm and h[i] >= snr - 0.4 * atr[i] and c[i] < snr and c[i] < o[i]:
                    emit(i, "sell", max(h[i], snr) + 0.25 * atr[i], rr=2.0, reason="msnr_lit_bear")

    elif name == "ict_fvg_ifvg":
        bfvg = sfvg = None  # (lo, hi, exp)
        for i in range(25, n - 2):
            if l[i] > h[i - 2] and (l[i] - h[i - 2]) >= 0.35 * atr[i] and c[i - 1] > o[i - 1]:
                bfvg = (h[i - 2], l[i], i + 24)
            if h[i] < l[i - 2] and (l[i - 2] - h[i]) >= 0.35 * atr[i] and c[i - 1] < o[i - 1]:
                sfvg = (h[i], l[i - 2], i + 24)
            if bfvg is not None:
                lo_z, hi_z, exp = bfvg
                ce = 0.5 * (lo_z + hi_z)
                if i > exp:
                    bfvg = None
                elif c[i] < lo_z:  # Inverse FVG flip to bearish!
                    if h1b[i] == -1:
                        emit(i, "sell", hi_z + 0.25 * atr[i], rr=2.0, reason="ifvg_bear_flip")
                    bfvg = None
                elif h1b[i] == 1 and l[i] <= ce and c[i] > o[i] and c[i] > lo_z:
                    emit(i, "buy", lo_z - 0.25 * atr[i], rr=2.0, reason="fvg_ce_bull")
                    bfvg = None
            if sfvg is not None:
                lo_z, hi_z, exp = sfvg
                ce = 0.5 * (lo_z + hi_z)
                if i > exp:
                    sfvg = None
                elif c[i] > hi_z:  # Inverse FVG flip to bullish!
                    if h1b[i] == 1:
                        emit(i, "buy", lo_z - 0.25 * atr[i], rr=2.0, reason="ifvg_bull_flip")
                    sfvg = None
                elif h1b[i] == -1 and h[i] >= ce and c[i] < o[i] and c[i] < hi_z:
                    emit(i, "sell", hi_z + 0.25 * atr[i], rr=2.0, reason="fvg_ce_bear")
                    sfvg = None

    elif name == "liquidity_sweep_trap":
        for i in range(25, n - 2):
            prev_hi = np.max(h[i - 20 : i])
            prev_lo = np.min(l[i - 20 : i])
            bar_rng = max(h[i] - l[i], 1e-9)
            lo_wick = min(o[i], c[i]) - l[i]
            hi_wick = h[i] - max(o[i], c[i])
            if l[i] < prev_lo and c[i] > prev_lo and lo_wick / bar_rng >= 0.45:
                emit(i, "buy", l[i] - 0.25 * atr[i], rr=2.0, reason="liq_sweep_bull")
            elif h[i] > prev_hi and c[i] < prev_hi and hi_wick / bar_rng >= 0.45:
                emit(i, "sell", h[i] + 0.25 * atr[i], rr=2.0, reason="liq_sweep_bear")

    elif name == "engulfing_bar_entry":
        for i in range(25, n - 2):
            body = abs(c[i] - o[i])
            pbody = abs(c[i - 1] - o[i - 1])
            if body < 1.0 * atr[i] or body <= pbody:
                continue
            if h1b[i] == 1 and c[i] > o[i] and c[i - 1] < o[i - 1] and c[i] >= o[i - 1] and o[i] <= c[i - 1] and rsi[i - 1] < 48:
                emit(i, "buy", min(l[i], l[i - 1]) - 0.2 * atr[i], rr=2.0, reason="engulf_bull_htf")
            elif h1b[i] == -1 and c[i] < o[i] and c[i - 1] > o[i - 1] and c[i] <= o[i - 1] and o[i] >= c[i - 1] and rsi[i - 1] > 52:
                emit(i, "sell", max(h[i], h[i - 1]) + 0.2 * atr[i], rr=2.0, reason="engulf_bear_htf")

    elif name == "measured_move_trend":
        for i in range(30, n - 2):
            # Trend confirmed by EMA21 vs EMA50 + H1 bias
            if h1b[i] == 1 and ema21[i] > ema50[i]:
                # Impulse leg over [i-14..i-6], pullback over [i-6..i-1], breakout above pullback high
                imp = np.max(h[i - 14 : i - 5]) - np.min(l[i - 14 : i - 5])
                pb_hi = np.max(h[i - 6 : i])
                pb_lo = np.min(l[i - 6 : i])
                if imp >= 2.2 * atr[i] and c[i] > pb_hi and pb_lo <= ema21[i] * 1.001:
                    emit(i, "buy", pb_lo - 0.2 * atr[i], rr=2.2, reason="measured_move_bull")
            elif h1b[i] == -1 and ema21[i] < ema50[i]:
                imp = np.max(h[i - 14 : i - 5]) - np.min(l[i - 14 : i - 5])
                pb_hi = np.max(h[i - 6 : i])
                pb_lo = np.min(l[i - 6 : i])
                if imp >= 2.2 * atr[i] and c[i] < pb_lo and pb_hi >= ema21[i] * 0.999:
                    emit(i, "sell", pb_hi + 0.2 * atr[i], rr=2.2, reason="measured_move_bear")

    elif name == "momentum_effort":
        # Fast 3-bar impulse vs slower 6-bar corrective pullback (slope ratio < 0.65)
        for i in range(25, n - 2):
            imp_move = c[i - 6] - c[i - 9]
            pb_move = c[i - 1] - c[i - 6]
            imp_slope = abs(imp_move) / 3.0
            pb_slope = abs(pb_move) / 5.0
            if imp_slope < 0.65 * atr[i]:
                continue
            if imp_move > 0 and pb_move < 0 and pb_slope < 0.65 * imp_slope and c[i] > h[i - 1]:
                emit(i, "buy", np.min(l[i - 6 : i + 1]) - 0.2 * atr[i], rr=2.0, reason="momentum_bull")
            elif imp_move < 0 and pb_move > 0 and pb_slope < 0.65 * imp_slope and c[i] < l[i - 1]:
                emit(i, "sell", np.max(h[i - 6 : i + 1]) + 0.2 * atr[i], rr=2.0, reason="momentum_bear")

    elif name == "failure_wave_scalp":
        # M-pattern / W-pattern failure wave at 4h (48-bar) high/low
        for i in range(55, n - 2):
            hi_4h = np.max(h[i - 48 : i - 6])
            lo_4h = np.min(l[i - 48 : i - 6])
            # Second push into 4h high that sweeps/tests and fails with bearish close
            if h[i - 1] >= hi_4h - 0.3 * atr[i] and c[i] < o[i] and c[i] < l[i - 1] and c[i] < hi_4h:
                emit(i, "sell", max(h[i], h[i - 1], hi_4h) + 0.25 * atr[i], rr=2.0, reason="failure_wave_m_top")
            elif l[i - 1] <= lo_4h + 0.3 * atr[i] and c[i] > o[i] and c[i] > h[i - 1] and c[i] > lo_4h:
                emit(i, "buy", min(l[i], l[i - 1], lo_4h) - 0.25 * atr[i], rr=2.0, reason="failure_wave_w_bot")

    elif name == "smc_scalper_combined":
        # Combined SMC-Liquidity Scalper v1 (24/7): H1 bias + discount/premium + sweep + displacement FVG/OB
        m15h, m15l = ctx["m15_hi"], ctx["m15_lo"]
        for i in range(30, n - 2):
            mid = 0.5 * (m15h[i] + m15l[i])
            prev_hi = np.max(h[i - 15 : i - 1])
            prev_lo = np.min(l[i - 15 : i - 1])
            # Bullish: H1 up + discount (< mid) + sweep of recent low + bullish displacement bar
            if h1b[i] == 1 and c[i] < mid and (l[i - 1] < prev_lo or l[i] < prev_lo) and c[i] > o[i] and (c[i] - o[i]) >= 1.1 * atr[i]:
                emit(i, "buy", min(l[i], l[i - 1]) - 0.25 * atr[i], rr=2.0, reason="smc_v1_bull_247")
            elif h1b[i] == -1 and c[i] > mid and (h[i - 1] > prev_hi or h[i] > prev_hi) and c[i] < o[i] and (o[i] - c[i]) >= 1.1 * atr[i]:
                emit(i, "sell", max(h[i], h[i - 1]) + 0.25 * atr[i], rr=2.0, reason="smc_v1_bear_247")

    return sigs
