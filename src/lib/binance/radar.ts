import {volumeBurst,type Burst} from "./burst";
import { fmtUsd } from "@/lib/format";
import type { Kline, OiPoint } from "./parse";

// Early Momentum Radar: pure maths. Every value comes from CLOSED candles; nothing here is a probability.

const MIN = 60_000;
export type RadarWindowId = "5m" | "15m" | "30m";
export interface RadarWindow {
  id: RadarWindowId;
  ms: number;
}
export const RADAR_WINDOWS: RadarWindow[] = [
  { id: "5m", ms: 5 * MIN },
  { id: "15m", ms: 15 * MIN },
  { id: "30m", ms: 30 * MIN },
];
export function radarWindow(id: string): RadarWindow {
  return RADAR_WINDOWS.find((w) => w.id === id) ?? (RADAR_WINDOWS[0] as RadarWindow);
}

/** RVOL baseline: the 20 closed candles before the last closed candle. */
export const BASELINE_BARS = 20;
export const RADAR_KLINE_LIMIT = 30;
/** "Already expanded" when the last 3 closed candles moved this many average candle ranges. */
export const EXPANDED_MULT = 4;

export interface RadarMetrics {
  burst?:Burst|null;
  candleOpen: number;
  candleClose: number;
  /** Close of the last closed candle. */
  price: number;
  lastVolume: number;
  /** Mean quote volume of the 20 closed candles before the last closed one. */
  baselineVolume: number;
  /** lastVolume / baselineVolume. Null when the baseline is zero. */
  rvol: number | null;
  /** Last closed candle volume vs the candle before it, %. */
  volGrowthPct: number | null;
  /** The same growth one candle earlier, %. */
  volGrowthPrevPct: number | null;
  /** volGrowthPct − volGrowthPrevPct, percentage points. */
  volAccelPp: number | null;
  /** Signed open→close move of the last closed candle, %. */
  movePct: number;
  /** Signed move across the last 3 closed candles, %. */
  move3Pct: number;
  /** Mean candle range (high−low)/close of the 20 baseline candles, %. */
  baseRangePct: number;
  /** Mean range of the 5 candles before the last one ÷ mean range of the 15 before those. Below 1 = compressed. */
  compression: number | null;
  /** |move3Pct| ÷ baseRangePct. */
  moveMult: number | null;
  /** Kline-based futures CVD of the last closed candle ÷ its volume, −1..1. */
  cvdShare: number | null;
  /** Deviation / reclaim reading. Null when there are too few closed candles for it. */
  dev: Deviation | null;
}

export type RadarResult = { ok: true; m: RadarMetrics } | { ok: false; reason: "insufficient" | "stale" };

function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}
const rangePct = (k: Kline) => (k.close > 0 ? ((k.high - k.low) / k.close) * 100 : 0);

export function radarMetrics(klines: Kline[], now: number): RadarResult {
  const closed = klines.filter((k) => k.closeTime < now);
  const last = closed[closed.length - 1];
  const prev = closed[closed.length - 2];
  const prev2 = closed[closed.length - 3];
  if (closed.length < BASELINE_BARS + 1 || !last || !prev || !prev2) return { ok: false, reason: "insufficient" };
  const barMs = last.closeTime - last.openTime + 1;
  if (now - last.closeTime > 2 * barMs) return { ok: false, reason: "stale" };

  const base = closed.slice(-(BASELINE_BARS + 1), -1);
  const baselineVolume = mean(base.map((k) => k.quoteVolume));
  const g1 = prev.quoteVolume > 0 ? (last.quoteVolume / prev.quoteVolume - 1) * 100 : null;
  const g0 = prev2.quoteVolume > 0 ? (prev.quoteVolume / prev2.quoteVolume - 1) * 100 : null;
  const baseRangePct = mean(base.map(rangePct));
  const early = mean(base.slice(0, 15).map(rangePct));
  const recent = mean(base.slice(-5).map(rangePct));
  const move3Pct = prev2.open > 0 ? (last.close / prev2.open - 1) * 100 : 0;
  return {
    ok: true,
    m: {
      burst:volumeBurst(closed,now),
      candleOpen: last.openTime,
      candleClose: last.closeTime,
      price: last.close,
      lastVolume: last.quoteVolume,
      baselineVolume,
      rvol: baselineVolume > 0 ? last.quoteVolume / baselineVolume : null,
      volGrowthPct: g1,
      volGrowthPrevPct: g0,
      volAccelPp: g1 !== null && g0 !== null ? g1 - g0 : null,
      movePct: last.open > 0 ? (last.close / last.open - 1) * 100 : 0,
      move3Pct,
      baseRangePct,
      compression: early > 0 ? recent / early : null,
      moveMult: baseRangePct > 0 ? Math.abs(move3Pct) / baseRangePct : null,
      cvdShare: last.quoteVolume > 0 ? (2 * last.takerBuyQuote - last.quoteVolume) / last.quoteVolume : null,
      dev: deviation(closed),
    },
  };
}

export interface OiAccel {
  /** OI % change over the newest period (base-asset units). */
  pct: number;
  /** OI % change over the period before it. */
  prevPct: number;
  /** pct − prevPct, percentage points. */
  accelPp: number;
  to: number;
}

/** Needs the newest three OI points, evenly spaced one period apart. */
export function oiAccel(points: OiPoint[], periodMs: number): OiAccel | null {
  const c = points[points.length - 1];
  const b = points[points.length - 2];
  const a = points[points.length - 3];
  if (!a || !b || !c || a.oi <= 0 || b.oi <= 0) return null;
  const even = (x: OiPoint, y: OiPoint) => Math.abs(y.t - x.t - periodMs) <= periodMs / 2;
  if (!even(a, b) || !even(b, c)) return null;
  const pct = (c.oi / b.oi - 1) * 100;
  const prevPct = (b.oi / a.oi - 1) * 100;
  return { pct, prevPct, accelPp: pct - prevPct, to: c.t };
}

/** Extra data requested only for anomalies. */
export interface RadarDeep {
  burstOi?:number|null;
  burstSpotCvd?:number|null;
  oi: OiAccel | null;
  oiNote: string | null;
  spotCvdShare: number | null;
  spotNote: string | null;
  at: number;
}

export interface RadarConfig {
  minRvol: number;
  minScore: number;
  /** Minimum volume ratio for a confirmed deviation / reclaim. */
  minReclaimVol: number;
}
export interface ScorePart {
  id: "rvol" | "accel" | "compression" | "cvd" | "oi" | "oiAccel";
  points: number;
  max: number;
  text: string;
}
export type Direction = "bullish" | "bearish";
export type RadarStatus = Direction | "expanded" | "quiet";
export interface RadarEval {
  /** 0–100 heuristic score: the sum of the parts. Not a probability. */
  score: number;
  parts: ScorePart[];
  direction: Direction | null;
  status: RadarStatus;
  reasons: string[];
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const sg = (n: number, d = 2) => `${n > 0 ? "+" : ""}${n.toFixed(d)}`;

/**
 * Score parts (max): RVOL 40 (full at 4×), volume acceleration 10 (full at +100 pp),
 * compression 20 (full at 0.5×), futures CVD agreeing with the candle 15 (full at 20% of volume),
 * OI rising 10 (full at +1%), OI accelerating 5 (full at +1 pp). OI parts are 0 when OI was not fetched.
 */
export function evaluate(m: RadarMetrics, deep: RadarDeep | null, cfg: RadarConfig): RadarEval {
  const direction: Direction | null = m.movePct > 0 ? "bullish" : m.movePct < 0 ? "bearish" : null;
  const parts: ScorePart[] = [];
  parts.push({
    id: "rvol",
    max: 40,
    points: m.rvol === null ? 0 : 40 * clamp01((m.rvol - 1) / 3),
    text:
      m.rvol === null
        ? "RVOL unavailable (baseline volume is zero)"
        : `RVOL ${m.rvol.toFixed(2)}× (last closed candle ${fmtUsd(m.lastVolume)} USDT vs ${fmtUsd(m.baselineVolume)} average of the previous ${BASELINE_BARS})`,
  });
  parts.push({
    id: "accel",
    max: 10,
    points: m.volAccelPp !== null && m.volGrowthPct !== null && m.volGrowthPct > 0 ? 10 * clamp01(m.volAccelPp / 100) : 0,
    text:
      m.volAccelPp === null || m.volGrowthPct === null || m.volGrowthPrevPct === null
        ? "Volume acceleration unavailable (a prior candle had zero volume)"
        : `Volume acceleration ${sg(m.volAccelPp, 0)} pp (candle-on-candle growth ${sg(m.volGrowthPct, 0)}% after ${sg(m.volGrowthPrevPct, 0)}%)`,
  });
  parts.push({
    id: "compression",
    max: 20,
    points: m.compression === null ? 0 : 20 * clamp01((1 - m.compression) / 0.5),
    text:
      m.compression === null
        ? "Compression unavailable (baseline range is zero)"
        : `Price range of the 5 candles before it was ${m.compression.toFixed(2)}× the 15 before those`,
  });
  const aligned = m.cvdShare !== null && ((direction === "bullish" && m.cvdShare > 0) || (direction === "bearish" && m.cvdShare < 0));
  parts.push({
    id: "cvd",
    max: 15,
    points: aligned && m.cvdShare !== null ? 15 * clamp01(Math.abs(m.cvdShare) / 0.2) : 0,
    text: m.cvdShare === null ? "Futures CVD unavailable (no volume)" : `Futures kline CVD ${sg(m.cvdShare * 100, 1)}% of candle volume`,
  });
  const oi = deep?.oi ?? null;
  const oiMissing = deep?.oiNote ?? "OI not fetched (requested only for anomalies)";
  parts.push({ id: "oi", max: 10, points: oi ? 10 * clamp01(oi.pct) : 0, text: oi ? `OI ${sg(oi.pct)}% over the latest period` : oiMissing });
  parts.push({
    id: "oiAccel",
    max: 5,
    points: oi ? 5 * clamp01(oi.accelPp) : 0,
    text: oi ? `OI acceleration ${sg(oi.accelPp)} pp (${sg(oi.pct)}% after ${sg(oi.prevPct)}%)` : oiMissing,
  });

  let score = 0;
  for (const p of parts) score += p.points;
  score = Math.round(score);

  let status: RadarStatus = "quiet";
  if (m.moveMult !== null && m.moveMult >= EXPANDED_MULT) status = "expanded";
  else if (direction && m.rvol !== null && m.rvol >= cfg.minRvol && score >= cfg.minScore) status = direction;

  const reasons = [
    `Last closed candle ${sg(m.movePct)}%, last 3 candles ${sg(m.move3Pct)}%` +
      (m.moveMult === null ? "" : ` (${m.moveMult.toFixed(1)}× the average candle range of ${m.baseRangePct.toFixed(2)}%)`),
    ...parts.filter((p) => p.points >= 0.5).map((p) => `${p.text} [+${Math.round(p.points)}/${p.max}]`),
  ];
  return { score, parts, direction, status, reasons };
}

// ---- Deviation / reclaim (V2 beta) ----

/** The "recent range": this many closed candles before the sweep window. */
export const RANGE_BARS = 20;
/** A sweep counts only inside the last this-many closed candles. */
export const SWEEP_BARS = 3;

export interface DeviationSweep {
  /** Lowest low from the first sweeping candle to the last closed candle. Also the invalidation level. */
  low: number;
  /** How far that low went under the range low, % of the range low. */
  depthPct: number;
  /** Close time of the first candle that traded under the range low. */
  candleClose: number;
  /** Closed candles since that candle; 0 = the last closed candle itself. */
  barsAgo: number;
  /** The last closed candle closed back above the range low. */
  reclaimed: boolean;
  /** Highest quote volume of one candle from the sweep to the last closed candle. */
  peakVolume: number;
  /** Mean quote volume of the range candles. */
  baselineVolume: number;
  /** peakVolume / baselineVolume. Null when the baseline is zero. */
  volumeRatio: number | null;
}
export interface Deviation {
  /** Lowest low / highest high of the RANGE_BARS closed candles before the sweep window. */
  rangeLow: number;
  rangeHigh: number;
  /** Close of the last closed candle. */
  price: number;
  /** Null when none of the last SWEEP_BARS closed candles traded under the range low. */
  sweep: DeviationSweep | null;
}

/** Closed candles only, oldest first. Null when there are fewer than RANGE_BARS + SWEEP_BARS of them. */
export function deviation(closed: Kline[]): Deviation | null {
  if (closed.length < RANGE_BARS + SWEEP_BARS) return null;
  const range = closed.slice(-(RANGE_BARS + SWEEP_BARS), -SWEEP_BARS);
  const recent = closed.slice(-SWEEP_BARS);
  const last = recent[recent.length - 1];
  if (!last) return null;
  let rangeLow = Number.POSITIVE_INFINITY;
  let rangeHigh = Number.NEGATIVE_INFINITY;
  for (const k of range) {
    rangeLow = Math.min(rangeLow, k.low);
    rangeHigh = Math.max(rangeHigh, k.high);
  }
  if (!Number.isFinite(rangeLow) || rangeLow <= 0) return null;
  const first = recent.findIndex((k) => k.low < rangeLow);
  const firstBar = recent[first];
  if (first < 0 || !firstBar) return { rangeLow, rangeHigh, price: last.close, sweep: null };
  const after = recent.slice(first);
  let low = Number.POSITIVE_INFINITY;
  let peakVolume = 0;
  for (const k of after) {
    low = Math.min(low, k.low);
    peakVolume = Math.max(peakVolume, k.quoteVolume);
  }
  const baselineVolume = mean(range.map((k) => k.quoteVolume));
  return {
    rangeLow,
    rangeHigh,
    price: last.close,
    sweep: {
      low,
      depthPct: ((rangeLow - low) / rangeLow) * 100,
      candleClose: firstBar.closeTime,
      barsAgo: recent.length - 1 - first,
      reclaimed: last.close > rangeLow,
      peakVolume,
      baselineVolume,
      volumeRatio: baselineVolume > 0 ? peakVolume / baselineVolume : null,
    },
  };
}

export type DeviationState = "confirmed" | "unconfirmed" | "swept" | "none" | "insufficient";
export interface DeviationEval {
  state: DeviationState;
  /** A closed candle below this price cancels the setup. Null without a sweep. */
  invalidation: number | null;
  /** How far the last close is above the invalidation price, % of the last close. Negative = already below. */
  invalidationDistPct: number | null;
  reasons: string[];
}

/**
 * confirmed: a recent candle traded under the range low, the last closed candle closed back above it,
 * and the busiest candle of that move had at least `minVolRatio` times the range's average volume.
 * unconfirmed: the same without the volume. swept: under the range low and not closed back above it.
 * A description of what the closed candles did, never a forecast.
 */
export function evaluateDeviation(d: Deviation | null, minVolRatio: number): DeviationEval {
  if (!d) {
    return { state: "insufficient", invalidation: null, invalidationDistPct: null, reasons: [`Fewer than ${RANGE_BARS + SWEEP_BARS} closed candles for this window`] };
  }
  const s = d.sweep;
  if (!s) {
    return { state: "none", invalidation: null, invalidationDistPct: null, reasons: [`None of the last ${SWEEP_BARS} closed candles traded under the range low`] };
  }
  const volOk = s.volumeRatio !== null && s.volumeRatio >= minVolRatio;
  const state: DeviationState = !s.reclaimed ? "swept" : volOk ? "confirmed" : "unconfirmed";
  const reasons = [
    `Traded ${s.depthPct.toFixed(2)}% under the ${RANGE_BARS}-candle range low ${s.barsAgo === 0 ? "in the last closed candle" : `${s.barsAgo} closed candle${s.barsAgo === 1 ? "" : "s"} before the last one`}`,
    s.reclaimed
      ? `Last closed candle is ${sg((d.price / d.rangeLow - 1) * 100)}% above the range low`
      : `Last closed candle is ${sg((d.price / d.rangeLow - 1) * 100)}% versus the range low: not reclaimed`,
    s.volumeRatio === null
      ? "Volume ratio unavailable (range volume is zero)"
      : `Volume ratio ${s.volumeRatio.toFixed(2)}× (busiest candle of the move ${fmtUsd(s.peakVolume)} USDT vs ${fmtUsd(s.baselineVolume)} range average), ${volOk ? "at or above" : "below"} the ${minVolRatio}× minimum`,
  ];
  return { state, invalidation: s.low, invalidationDistPct: d.price > 0 ? ((d.price - s.low) / d.price) * 100 : null, reasons };
}

// ---- Signal history ----

export const HORIZONS = [
  { id: "15m", ms: 15 * MIN },
  { id: "30m", ms: 30 * MIN },
  { id: "1h", ms: 60 * MIN },
  { id: "4h", ms: 240 * MIN },
] as const;
export type HorizonId = (typeof HORIZONS)[number]["id"];

export type SignalKind = "expansion" | "reclaim";
/** Signals saved before V2 have no kind: they are expansions. */
export const signalKind = (s: Signal): SignalKind => s.kind ?? "expansion";

export interface Signal {
  id: string;
  kind?: SignalKind;
  /** Reclaim signals only: volume ratio and the price that cancels the setup. */
  volRatio?: number | null;
  invalidation?: number | null;
  /** Device clock when this browser first saw the signal. */
  detectedAt: number;
  /** Close time of the candle that triggered it. */
  candleClose: number;
  symbol: string;
  window: RadarWindowId;
  direction: Direction;
  /** Close price of the trigger candle. */
  price: number;
  score: number;
  rvol: number | null;
  volAccelPp: number | null;
  compression: number | null;
  cvdShare: number | null;
  oiPct: number | null;
  oiAccelPp: number | null;
  reasons: string[];
  /** % return from `price` to the close of the Binance 5m candle ending exactly at each horizon. Null until that candle is read. */
  fwd: Record<HorizonId, number | null>;
  fwdCheckedAt: number | null;
}

export function buildSignal(symbol: string, window: RadarWindowId, m: RadarMetrics, deep: RadarDeep | null, ev: RadarEval, direction: Direction, now: number): Signal {
  return {
    id: `${symbol}-${window}-${direction}-${m.candleClose}`,
    detectedAt: now,
    candleClose: m.candleClose,
    symbol,
    window,
    direction,
    price: m.price,
    score: ev.score,
    rvol: m.rvol,
    volAccelPp: m.volAccelPp,
    compression: m.compression,
    cvdShare: m.cvdShare,
    oiPct: deep?.oi?.pct ?? null,
    oiAccelPp: deep?.oi?.accelPp ?? null,
    reasons: ev.reasons,
    fwd: { "15m": null, "30m": null, "1h": null, "4h": null },
    fwdCheckedAt: null,
  };
}

export function buildReclaimSignal(symbol: string, window: RadarWindowId, m: RadarMetrics, deep: RadarDeep | null, ev: RadarEval, dev: DeviationEval, now: number): Signal {
  return {
    ...buildSignal(symbol, window, m, deep, ev, "bullish", now),
    id: `${symbol}-${window}-reclaim-${m.candleClose}`,
    kind: "reclaim",
    volRatio: m.dev?.sweep?.volumeRatio ?? null,
    invalidation: dev.invalidation,
    reasons: dev.reasons,
  };
}

/** Keeps the FIRST detection: a repeat for the same contract, window, signal type and direction inside the cooldown is dropped. Newest first, bounded. */
export function addSignal(list: Signal[], s: Signal, cooldownMs: number, max: number): Signal[] {
  const dup = list.some(
    (x) => x.symbol === s.symbol && x.window === s.window && signalKind(x) === signalKind(s) && x.direction === s.direction && Math.abs(s.candleClose - x.candleClose) < cooldownMs,
  );
  if (dup) return list;
  return [s, ...list].slice(0, max);
}

/** Fills only horizons whose exact closed 5m candle is present; everything else stays null. */
export function forwardReturns(s: Signal, klines5m: Kline[], now: number): Record<HorizonId, number | null> {
  const out = { ...s.fwd };
  for (const h of HORIZONS) {
    if (out[h.id] !== null || s.price <= 0) continue;
    const target = s.candleClose + h.ms;
    const k = klines5m.find((x) => x.closeTime === target && x.closeTime < now);
    if (k) out[h.id] = (k.close / s.price - 1) * 100;
  }
  return out;
}

export function needsForwardCheck(s: Signal, now: number): boolean {
  const due = HORIZONS.filter((h) => s.fwd[h.id] === null && s.candleClose + h.ms < now);
  if (due.length === 0) return false;
  if (s.fwdCheckedAt === null) return true;
  const checked = s.fwdCheckedAt;
  if (due.some((h) => s.candleClose + h.ms >= checked)) return true;
  // A candle that was missing: retry now and then for a day, then leave it empty.
  return now - checked > 15 * MIN && now < s.candleClose + 28 * 60 * MIN;
}

export function signalsToCsv(list: Signal[]): string {
  const head = [
    "detected_utc", "trigger_candle_close_utc", "symbol", "window", "direction", "price", "score", "rvol", "vol_accel_pp",
    "compression", "futures_cvd_share", "oi_pct", "oi_accel_pp", "fwd_15m_pct", "fwd_30m_pct", "fwd_1h_pct", "fwd_4h_pct", "signal_type", "reclaim_volume_ratio", "invalidation_price", "reasons",
  ];
  const n = (v: number | null) => (v === null ? "" : String(Number(v.toFixed(6))));
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const lines = list.map((s) =>
    [
      new Date(s.detectedAt).toISOString(), new Date(s.candleClose).toISOString(), s.symbol, s.window, s.direction, n(s.price), n(s.score),
      n(s.rvol), n(s.volAccelPp), n(s.compression), n(s.cvdShare), n(s.oiPct), n(s.oiAccelPp),
      n(s.fwd["15m"]), n(s.fwd["30m"]), n(s.fwd["1h"]), n(s.fwd["4h"]), signalKind(s), n(s.volRatio ?? null), n(s.invalidation ?? null), q(s.reasons.join(" | ")),
    ].join(","),
  );
  return [head.join(","), ...lines].join("\n");
}