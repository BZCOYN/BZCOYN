#!/usr/bin/env python3
"""Dump generate_strategy signals for the five COYN tools. Used by vitest."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from strategies_syntx import generate_strategy, prep_context  # noqa: E402

NAMES = [
    "alchemist_msnr",
    "failure_wave_scalp",
    "crt_candle_range",
    "trendline_break_pocket",
    "liquidity_sweep_trap",
]


def frame(rows):
    df = pd.DataFrame(rows)
    df["time"] = pd.to_datetime(df["timeMs"], unit="ms", utc=True)
    return df.set_index("time")[["open", "high", "low", "close"]]


def main():
    payload = json.loads(sys.stdin.read())
    m5 = frame(payload["m5"])
    m15 = frame(payload["m15"])
    h1 = frame(payload["h1"])
    ctx = prep_context(m5, m15, h1, float(payload.get("spread", 0.2)))
    out = {}
    for name in NAMES:
        sigs = generate_strategy(name, ctx)
        out[name] = [
            {
                "side": s.side,
                "idx": s.idx,
                "entry": s.entry,
                "stop": s.stop,
                "target": s.target,
                "reason": s.reason,
            }
            for s in sigs
        ]
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
