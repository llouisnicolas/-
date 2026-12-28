#!/usr/bin/env python3
"""PNZ Deviation / Reclaim historical validation + 10,000 bootstrap equity paths.

Dataset: Binance public USD-M perpetual 5m monthly kline archives.
This is NOT a TradingView Strategy Tester run. Results are research simulations.
No trades are placed. Requires Python 3 standard library; matplotlib is optional.
"""
from __future__ import annotations

import csv
import io
import json
import math
import os
import random
import statistics
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from collections import Counter

# Fixed universe BEFORE viewing returns: prevents selecting winners post hoc.
SYMBOLS = [
    "BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT",
    "DOGEUSDT", "ADAUSDT", "AVAXUSDT", "LINKUSDT", "SUIUSDT",
    "LTCUSDT", "BCHUSDT", "TRXUSDT", "HBARUSDT", "TONUSDT",
    "AAVEUSDT", "UNIUSDT", "NEARUSDT", "ICPUSDT", "FILUSDT",
    "OPUSDT", "ARBUSDT", "DOTUSDT", "ATOMUSDT", "INJUSDT",
    "PEPEUSDT", "1000SHIBUSDT", "WIFUSDT", "CETUSUSDT",
]
MONTHS = os.environ.get("PNZ_MONTHS", "2026-08,2026-09,2026-10,2026-11").split(",")
BASE = "https://data.binance.vision/data/futures/um/monthly/klines"
MINUTE_MS = 60_000
FEE = 0.0005            # Assumed 5 bps taker fee per side (not exchange-specific tier)
SLIPPAGE = 0.0002       # Assumed 2 bps unfavorable price movement per side
MIN_VOL_RATIO = 1.5
RANGE = 20
SWEEP = 3
TARGET_R = 2.0
MAX_HOLD = 12           # 12 bars: 1h at 5m, 3h at 15m, 6h at 30m
RISK_FRACTION = 0.01
SIMULATIONS = 10_000
TRADES_PER_PATH = 100
SEED = 20261228
OUT = Path("results/backtest")
OUT.mkdir(parents=True, exist_ok=True)


def normalize_ms(raw):
    t = int(raw)
    return t // 1000 if t > 10**14 else t


def read_archive(symbol, month):
    url = f"{BASE}/{symbol}/5m/{symbol}-5m-{month}.zip"
    req = urllib.request.Request(url, headers={"User-Agent": "PNZ-terminal-validation/1.0"})
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=55) as response:
                payload = response.read()
            with zipfile.ZipFile(io.BytesIO(payload)) as zipped:
                csvnames = [n for n in zipped.namelist() if n.lower().endswith(".csv")]
                if not csvnames:
                    return symbol, month, [], "zip missing CSV"
                with zipped.open(csvnames[0]) as handle:
                    rows = []
                    for raw in csv.reader(io.TextIOWrapper(handle, encoding="utf-8-sig")):
                        if not raw or raw[0].lower() in ("open_time", "open time"):
                            continue
                        try:
                            # t, open, high, low, close, quote volume
                            t = normalize_ms(raw[0])
                            o, h, l, c, q = map(float, (raw[1], raw[2], raw[3], raw[4], raw[7]))
                            if min(o, h, l, c) <= 0 or q < 0:
                                continue
                            rows.append((t, o, h, l, c, q))
                        except (ValueError, IndexError):
                            continue
                    return symbol, month, rows, None
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return symbol, month, [], "archive 404"
            err = f"HTTP {exc.code}"
        except Exception as exc:
            err = str(exc)
        if attempt == 1:
            return symbol, month, [], err


def resample(bars, factor):
    if factor == 1:
        return bars
    grouped = []
    size_ms = factor * 5 * MINUTE_MS
    buf = []
    bucket = None
    for bar in bars:
        b = bar[0] // size_ms
        if bucket is None or b != bucket:
            if len(buf) == factor and all(buf[k + 1][0] - buf[k][0] == 5 * MINUTE_MS for k in range(factor - 1)):
                grouped.append((buf[0][0], buf[0][1], max(x[2] for x in buf), min(x[3] for x in buf), buf[-1][4], sum(x[5] for x in buf)))
            bucket = b
            buf = []
        buf.append(bar)
    if len(buf) == factor and all(buf[k + 1][0] - buf[k][0] == 5 * MINUTE_MS for k in range(factor - 1)):
        grouped.append((buf[0][0], buf[0][1], max(x[2] for x in buf), min(x[3] for x in buf), buf[-1][4], sum(x[5] for x in buf)))
    return grouped


def backtest(bars, symbol, timeframe_min):
    """Closed-candle signal, next bar open fill; stop priority on ambiguous OHLC candle."""
    size_ms = timeframe_min * MINUTE_MS
    # Discontinuity prefix: a gap anywhere in the 23-candle lookback invalidates the signal.
    gap_prefix = [0] * len(bars)
    for j in range(1, len(bars)):
        gap_prefix[j] = gap_prefix[j - 1] + int(bars[j][0] - bars[j - 1][0] != size_ms)
    trades = []
    i = RANGE + SWEEP - 1
    while i + 1 < len(bars):
        if gap_prefix[i + 1] != gap_prefix[i - RANGE - SWEEP + 1]:
            i += 1
            continue
        prior = bars[i - RANGE - SWEEP + 1:i - SWEEP + 1]
        recent = bars[i - SWEEP + 1:i + 1]
        if len(prior) != RANGE or len(recent) != SWEEP:
            i += 1
            continue
        range_low = min(b[3] for b in prior)
        if range_low <= 0 or recent[-1][4] <= range_low:
            i += 1
            continue
        swept = next((j for j, b in enumerate(recent) if b[3] < range_low), None)
        if swept is None:
            i += 1
            continue
        after = recent[swept:]
        peak_q = max(b[5] for b in after)
        baseline = sum(b[5] for b in prior) / RANGE
        if baseline <= 0 or peak_q / baseline < MIN_VOL_RATIO:
            i += 1
            continue
        stop = min(b[3] for b in after)
        entry = bars[i + 1][1] * (1 + SLIPPAGE)
        if entry <= stop:
            i += 1
            continue
        stop_fill = stop * (1 - SLIPPAGE)
        stop_cost_unit = entry - stop_fill + FEE * (entry + stop_fill)
        if stop_cost_unit <= 0:
            i += 1
            continue
        # Price target at 2 times entry-to-stop distance; net realized R includes all costs.
        target = entry + TARGET_R * (entry - stop)
        exit_j = None
        reason = None
        fill = None
        for j in range(i + 1, min(len(bars), i + 1 + MAX_HOLD)):
            b = bars[j]
            if j > i + 1 and bars[j][0] - bars[j - 1][0] != size_ms:
                exit_j, reason, fill = j - 1, "data-gap", bars[j - 1][4] * (1 - SLIPPAGE)
                break
            if b[1] < stop:
                exit_j, reason, fill = j, "gap-stop", b[1] * (1 - SLIPPAGE)
                break
            if b[3] <= stop:
                exit_j, reason, fill = j, "stop", stop_fill
                break
            if b[2] >= target:
                exit_j, reason, fill = j, "target", target * (1 - SLIPPAGE)
                break
        if exit_j is None:
            exit_j = min(len(bars) - 1, i + MAX_HOLD)
            reason = "time"
            fill = bars[exit_j][4] * (1 - SLIPPAGE)
        net_pnl_unit = fill - entry - FEE * (entry + fill)
        r = net_pnl_unit / stop_cost_unit
        if not math.isfinite(r):
            i += 1
            continue
        trades.append({
            "symbol": symbol, "timeframe": f"{timeframe_min}m",
            "signal_time_ms": bars[i][0] + size_ms - 1,
            "entry_time_ms": bars[i + 1][0],
            "exit_time_ms": bars[exit_j][0],
            "entry": round(entry, 12), "stop": round(stop, 12),
            "exit": round(fill, 12), "reason": reason,
            "volume_ratio": round(peak_q / baseline, 4),
            "net_r": round(r, 8),
            "stop_distance_pct": round((entry - stop) / entry * 100, 5),
            "required_notional_to_equity": round(RISK_FRACTION * entry / stop_cost_unit, 5),
        })
        # No overlapping positions within the SAME pair and timeframe.
        i = exit_j + 1
    return trades


def percentile(vals, p):
    if not vals:
        return None
    v = sorted(vals)
    q = (len(v) - 1) * p
    lo = int(q)
    hi = min(lo + 1, len(v) - 1)
    return v[lo] + (v[hi] - v[lo]) * (q - lo)


def summary(trades):
    n = len(trades)
    if not n:
        return {"n": 0, "win_pct": None, "loss_pct": None}
    rr = [r["net_r"] for r in trades]
    wins = sum(r > 0 for r in rr)
    return {
        "n": n, "wins": wins, "losses": n - wins,
        "win_pct": round(wins / n * 100, 3),
        "loss_pct": round((n - wins) / n * 100, 3),
        "average_net_r": round(statistics.mean(rr), 5),
        "median_net_r": round(statistics.median(rr), 5),
        "net_r_sum": round(sum(rr), 4),
        "stop_count": sum(t["reason"] in ("stop", "gap-stop") for t in trades),
        "target_count": sum(t["reason"] == "target" for t in trades),
        "time_count": sum(t["reason"] == "time" for t in trades),
        "data_gap_exits": sum(t["reason"] == "data-gap" for t in trades),
        "trades_requiring_more_than_10x_notional": sum(t["required_notional_to_equity"] > 10 for t in trades),
    }


def bootstrap(trades):
    pool = [t["net_r"] for t in trades]
    if not pool:
        return None
    rng = random.Random(SEED)
    xs = list(range(0, TRADES_PER_PATH + 1, 10))
    bands = {n: [] for n in xs}
    end_returns = []
    max_drawdowns = []
    for _ in range(SIMULATIONS):
        equity = 100.0
        peak = 100.0
        worst_dd = 0.0
        bands[0].append(equity)
        for i in range(1, TRADES_PER_PATH + 1):
            equity *= max(0, 1 + RISK_FRACTION * rng.choice(pool))
            peak = max(peak, equity)
            worst_dd = max(worst_dd, 1 - equity / peak)
            if i % 10 == 0:
                bands[i].append(equity)
        end_returns.append(equity - 100)
        max_drawdowns.append(worst_dd * 100)
    limits = [-math.inf, -50, -30, -20, -10, 0, 10, 20, 30, 50, math.inf]
    labels = ["<-50%", "-50..-30%", "-30..-20%", "-20..-10%", "-10..0%",
              "0..10%", "10..20%", "20..30%", "30..50%", ">=50%"]
    hist = [sum(limits[i] <= x < limits[i + 1] for x in end_returns) for i in range(len(labels))]
    band_rows = [{
        "trades": n, "p05": round(percentile(bands[n], 0.05), 3),
        "p50": round(percentile(bands[n], 0.5), 3),
        "p95": round(percentile(bands[n], 0.95), 3),
    } for n in xs]
    return {
        "count": SIMULATIONS, "trades_per_path": TRADES_PER_PATH,
        "initial_equity": 100, "risk_per_trade_pct": 1, "seed": SEED,
        "profitable_path_pct": round(100 * sum(x > 0 for x in end_returns) / SIMULATIONS, 2),
        "loss_path_pct": round(100 * sum(x < 0 for x in end_returns) / SIMULATIONS, 2),
        "median_return_pct": round(percentile(end_returns, 0.5), 2),
        "p05_return_pct": round(percentile(end_returns, 0.05), 2),
        "p95_return_pct": round(percentile(end_returns, 0.95), 2),
        "p95_max_drawdown_pct": round(percentile(max_drawdowns, 0.95), 2),
        "histogram": [{"range": a, "paths": b} for a, b in zip(labels, hist)],
        "bands": band_rows,
        "interpretation": "Bootstrap resamples observed historical trades with replacement. NOT 10000 independent historical setups or a future-win probability.",
    }


def write_chart(sim):
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        return "matplotlib not installed"
    xs = [x["trades"] for x in sim["bands"]]
    lo = [x["p05"] for x in sim["bands"]]
    med = [x["p50"] for x in sim["bands"]]
    hi = [x["p95"] for x in sim["bands"]]
    fig, ax = plt.subplots(figsize=(11, 5.7))
    ax.fill_between(xs, lo, hi, alpha=0.22, label="5th–95th percentile")
    ax.plot(xs, med, linewidth=2, label="Median capital")
    ax.axhline(100, linestyle="--", linewidth=1, label="Starting capital")
    ax.set_title("10,000 historical-trade bootstrap paths | 100 trades/path | risk 1%")
    ax.set_xlabel("Trades completed")
    ax.set_ylabel("Equity index (start = 100)")
    ax.legend()
    fig.tight_layout()
    fig.savefig(OUT / "equity_distribution.png", dpi=160)
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(11, 5.7))
    ax.bar([x["range"] for x in sim["histogram"]], [x["paths"] for x in sim["histogram"]])
    ax.set_title("Distribution of returns after 100 trades | 10,000 bootstrap paths")
    ax.set_xlabel("Return on starting capital")
    ax.set_ylabel("Simulation paths")
    ax.tick_params(axis="x", labelrotation=35)
    fig.tight_layout()
    fig.savefig(OUT / "profit_loss_histogram.png", dpi=160)
    plt.close(fig)
    return "charts written"


def main():
    inputs = [(s, m) for s in SYMBOLS for m in MONTHS]
    data = {s: [] for s in SYMBOLS}
    errors = []
    print(f"PNZ starting {len(inputs)} archive requests; all selected symbols fixed before outcome checks", flush=True)
    with ThreadPoolExecutor(max_workers=8) as executor:
        futures = {executor.submit(read_archive, s, m): (s, m) for s, m in inputs}
        for future in as_completed(futures):
            symbol, month, bars, error = future.result()
            if error:
                errors.append({"symbol": symbol, "month": month, "error": error})
            data[symbol].extend(bars)
    trades = []
    coverage = []
    for symbol in SYMBOLS:
        source = sorted(set(data[symbol]), key=lambda x: x[0])
        for factor in (1, 3, 6):
            tf = factor * 5
            series = resample(source, factor)
            ts = [series[j + 1][0] - series[j][0] for j in range(len(series) - 1)]
            gaps = sum(delta != tf * MINUTE_MS for delta in ts)
            found = backtest(series, symbol, tf)
            trades.extend(found)
            coverage.append({
                "symbol": symbol, "timeframe": f"{tf}m", "candles": len(series),
                "gaps": gaps, "signals": len(found),
                "first_time_ms": series[0][0] if series else None,
                "last_time_ms": series[-1][0] if series else None,
            })
        print(f"PNZ source {symbol}: {len(source)} 5m candles, total trades {sum(t['symbol']==symbol for t in trades)}", flush=True)
    if len(trades) < 20:
        raise RuntimeError(f"Only {len(trades)} usable historical trades; do NOT report 10,000 Monte Carlo outcomes as meaningful. Archive failures: {errors[:8]}")
    breakdown = {tf: summary([t for t in trades if t["timeframe"] == tf]) for tf in ("5m", "15m", "30m")}
    sim = bootstrap(trades)
    report = {
        "method": "BINANCE_ARCHIVE_NOT_TRADINGVIEW",
        "source": "Binance official USD-M futures monthly 5m kline archives, aggregated 5/15/30m",
        "months_requested": MONTHS, "symbols_requested": SYMBOLS,
        "symbols_with_data": sum(bool(data[s]) for s in SYMBOLS),
        "missing_archives": errors,
        "total_observed_trades": len(trades),
        "observed": summary(trades),
        "by_timeframe": breakdown, "coverage": coverage,
        "bootstrap": sim,
        "rules": {
            "range_bars": RANGE, "sweep_bars": SWEEP, "min_volume_ratio": MIN_VOL_RATIO,
            "entry": "next full candle open (long) after closed-candle reclaim",
            "stop": "lowest sweep low", "target_reward_r": TARGET_R,
            "max_hold_bars": MAX_HOLD, "exit_same_bar_stop_first": True,
            "fee_per_side_pct": FEE * 100, "slippage_per_side_pct": SLIPPAGE * 100,
            "only_one_position_per_symbol_timeframe": True,
            "market_gap_guard": True,
            "cross_symbol_cross_timeframe_independence": False,
            "funding_ignored": True,
            "capital_constraints_not_enforced": True,
        },
        "limitations": [
            "No TradingView account access; TradingView Strategy Tester results NOT claimed.",
            "The future is NOT drawn randomly from an independent identical trade distribution.",
            "Risk is 1 percent of current capital AT THE STOP including assumed execution costs; gaps can lose more.",
            "Cross-coin/timeframe trades can overlap and are not independent.",
            "Missing monthly archives and missing candles are excluded; selection and survivorship bias remain.",
            "Funding, liquidation, exchange-specific minimums, and executable order-book liquidity are NOT modeled.",
            "Bootstrap 10000 paths does not create 10000 independent historical signals.",
            "No walk-forward/out-of-sample optimization was attempted.",
        ],
    }
    with (OUT / "report.json").open("w") as f:
        json.dump(report, f, indent=2)
    with (OUT / "trades.csv").open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(trades[0]))
        w.writeheader()
        w.writerows(trades)
    print("PNZ CHART STATUS:", write_chart(sim), flush=True)
    concise = {k: report[k] for k in ("method", "months_requested", "symbols_with_data", "total_observed_trades", "observed", "by_timeframe", "bootstrap")}
    print("PNZ_BACKTEST_RESULT=" + json.dumps(concise, separators=(",", ":")), flush=True)
    print("PNZ_ARCHIVE_FAILURES=" + json.dumps(errors[:20]), flush=True)


if __name__ == "__main__":
    main()
