// Altcoin strength comparison: pure maths over CLOSED 15m candles. Experimental; describes measured behaviour only.
import { klineCvd, oiChange, timeframeById, type MarketRow } from "./calc";
import type { Kline, OiPoint } from "./parse";

export const BAR_MS = 15 * 60_000;
/** 4h of 15m candles: the comparison and score window. */
export const STRENGTH_BARS = 16;
/** 12h of 15m candles: structure, range and Fibonacci leg. */
export const STRUCTURE_BARS = 48;
export const STRENGTH_KLINE_LIMIT = 66;
export const ATR_BARS = 14;
export const MIN_RR = 1;
export const BULL_SCORE = 60;
export const BEAR_SCORE = 40;

const clamp = (v: number, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, v));

export function closedBars(klines: Kline[], now: number): Kline[] {
  return klines.filter((k) => k.closeTime < now);
}

/** Contracts a scan covers: everything but BTCUSDT (the baseline) that passes the search and volume filters. */
export function filterUniverse<T extends MarketRow>(rows: T[], search: string, minVolUsd: number | null): T[] {
  const q = search.trim().toUpperCase();
  return rows.filter((r) => {
    if (r.symbol === "BTCUSDT") return false;
    if (q && !r.symbol.includes(q)) return false;
    if (minVolUsd !== null && (r.quoteVolume === null || r.quoteVolume < minVolUsd)) return false;
    return true;
  });
}

export interface NormPoint {
  /** ms */
  t: number;
  /** % change from the open of the first candle in the window. */
  pct: number;
}

/** The last 16 closed candles as % change from the first candle's open (starts at 0). */
export function normalizedSeries(closed: Kline[]): NormPoint[] | null {
  const win = closed.slice(-STRENGTH_BARS);
  const first = win[0];
  if (win.length < STRENGTH_BARS || !first || first.open <= 0) return null;
  return [{ t: first.openTime, pct: 0 }, ...win.map((k) => ({ t: k.closeTime + 1, pct: (k.close / first.open - 1) * 100 }))];
}

export interface WindowMetrics {
  /** Last close vs first open, %. */
  ret: number;
  volume: number;
  /** Net taker flow as a share of volume, −1..1. Null with no volume. */
  cvdShare: number | null;
  /** Window volume vs the 16 candles before it, %. */
  volChangePct: number | null;
  from: number;
  to: number;
}

export function windowMetrics(closed: Kline[]): WindowMetrics | null {
  const win = closed.slice(-STRENGTH_BARS);
  const first = win[0];
  const last = win[win.length - 1];
  if (win.length < STRENGTH_BARS || !first || !last || first.open <= 0) return null;
  const prev = closed.slice(-2 * STRENGTH_BARS, -STRENGTH_BARS);
  const volume = win.reduce((s, k) => s + k.quoteVolume, 0);
  const prevVolume = prev.reduce((s, k) => s + k.quoteVolume, 0);
  return {
    ret: (last.close / first.open - 1) * 100,
    volume,
    cvdShare: volume > 0 ? klineCvd(win) / volume : null,
    volChangePct: prev.length === STRENGTH_BARS && prevVolume > 0 ? (volume / prevVolume - 1) * 100 : null,
    from: first.openTime,
    to: last.closeTime,
  };
}

// ---- Experimental directional score ----

export interface ScoreInputs {
  /** 4h return minus BTCUSDT's over the same candles, percentage points. */
  rsPp: number | null;
  pricePct: number | null;
  futCvdShare: number | null;
  spotCvdShare: number | null;
  oiPct: number | null;
  volChangePct: number | null;
  fundingRate: number | null;
}

export interface ScoreComponent {
  id: "rs" | "futCvd" | "spotCvd" | "oi" | "volume" | "funding";
  label: string;
  weight: number;
  /** −1 (bearish) .. +1 (bullish); null when the input is missing. */
  value: number | null;
}

export type Lean = "bullish" | "bearish" | "neutral";

export interface StrengthScore {
  /** 0..100, 50 = neutral. Null without relative strength or with fewer than 3 inputs. */
  score: number | null;
  lean: Lean | null;
  components: ScoreComponent[];
  used: number;
}

/**
 * Each input is scaled to −1..+1 and weighted; missing inputs are left out and the remaining weights rescaled.
 * Full scale: ±3 pp vs BTC, ±10% net taker flow, ±3% OI, +100% volume, ±0.05% funding (funding counts against the crowded side).
 */
export function strengthScore(i: ScoreInputs): StrengthScore {
  const dir = i.pricePct === null ? null : Math.sign(i.pricePct);
  const oi = i.oiPct === null || dir === null ? null : dir * clamp(i.oiPct / 3) * (i.oiPct < 0 ? 0.5 : 1);
  const components: ScoreComponent[] = [
    { id: "rs", label: "Relative strength vs BTC", weight: 30, value: i.rsPp === null ? null : clamp(i.rsPp / 3) },
    { id: "futCvd", label: "Futures CVD share", weight: 20, value: i.futCvdShare === null ? null : clamp(i.futCvdShare / 0.1) },
    { id: "spotCvd", label: "Spot CVD share", weight: 15, value: i.spotCvdShare === null ? null : clamp(i.spotCvdShare / 0.1) },
    { id: "oi", label: "OI change with price", weight: 15, value: oi },
    { id: "volume", label: "Volume expansion with price", weight: 10, value: i.volChangePct === null || dir === null ? null : dir * clamp(i.volChangePct / 100, 0, 1) },
    { id: "funding", label: "Funding (against the crowded side)", weight: 10, value: i.fundingRate === null ? null : -clamp(i.fundingRate / 0.0005) },
  ];
  let w = 0;
  let sum = 0;
  let used = 0;
  for (const c of components) {
    if (c.value === null) continue;
    used++;
    w += c.weight;
    sum += c.weight * c.value;
  }
  if (i.rsPp === null || used < 3 || w === 0) return { score: null, lean: null, components, used };
  const score = Math.round(50 + (50 * sum) / w);
  return { score, lean: score >= BULL_SCORE ? "bullish" : score <= BEAR_SCORE ? "bearish" : "neutral", components, used };
}

// ---- 15m structure, range, Fibonacci, estimated levels ----

export type StructureKind = "up" | "down" | "mixed";

export interface Structure {
  kind: StructureKind;
  /** Last two swing highs and lows (older, newer). */
  highs: [number, number];
  lows: [number, number];
}

/** Swing = a candle whose high (low) is beyond the two candles on each side. Up = higher high and higher low; down = lower high and lower low. */
export function structure15m(win: Kline[]): Structure | null {
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = 2; i < win.length - 2; i++) {
    const k = win[i];
    const n = [win[i - 2], win[i - 1], win[i + 1], win[i + 2]];
    if (!k || n.some((x) => !x)) continue;
    if (n.every((x) => x !== undefined && k.high > x.high)) highs.push(k.high);
    if (n.every((x) => x !== undefined && k.low < x.low)) lows.push(k.low);
  }
  const h1 = highs[highs.length - 2];
  const h2 = highs[highs.length - 1];
  const l1 = lows[lows.length - 2];
  const l2 = lows[lows.length - 1];
  if (h1 === undefined || h2 === undefined || l1 === undefined || l2 === undefined) return null;
  const kind: StructureKind = h2 > h1 && l2 > l1 ? "up" : h2 < h1 && l2 < l1 ? "down" : "mixed";
  return { kind, highs: [h1, h2], lows: [l1, l2] };
}

export interface RangeLevels {
  support: number;
  resistance: number;
}

/** Lowest low and highest high of the candles given. */
export function rangeLevels(win: Kline[]): RangeLevels | null {
  if (win.length === 0) return null;
  let support = Infinity;
  let resistance = -Infinity;
  for (const k of win) {
    if (k.low < support) support = k.low;
    if (k.high > resistance) resistance = k.high;
  }
  return resistance > support ? { support, resistance } : null;
}

export function atr(win: Kline[], bars = ATR_BARS): number | null {
  if (win.length < bars + 1) return null;
  let sum = 0;
  for (let i = win.length - bars; i < win.length; i++) {
    const k = win[i];
    const p = win[i - 1];
    if (!k || !p) return null;
    sum += Math.max(k.high - k.low, Math.abs(k.high - p.close), Math.abs(k.low - p.close));
  }
  return sum / bars;
}

export type Side = "long" | "short";

export interface FibLeg {
  from: number;
  to: number;
  /** 0.618 retracement of the leg, measured back from its end. */
  fib618: number;
  fib50: number;
}

/** Long: the range low to the highest high after it. Short: the range high to the lowest low after it. Null when the extreme is the newest candle. */
export function fibLeg(win: Kline[], side: Side): FibLeg | null {
  let idx = -1;
  let ext = side === "long" ? Infinity : -Infinity;
  win.forEach((k, i) => {
    if (side === "long" ? k.low < ext : k.high > ext) {
      ext = side === "long" ? k.low : k.high;
      idx = i;
    }
  });
  const after = win.slice(idx + 1);
  if (idx < 0 || after.length === 0) return null;
  const to = side === "long" ? Math.max(...after.map((k) => k.high)) : Math.min(...after.map((k) => k.low));
  const size = Math.abs(to - ext);
  if (side === "long" ? to <= ext : to >= ext) return null;
  const back = side === "long" ? -1 : 1;
  return { from: ext, to, fib618: to + back * 0.618 * size, fib50: to + back * 0.5 * size };
}

export interface TradePlan {
  side: Side;
  /** Reference only: the last closed 15m candle's close. */
  entry: number;
  /** Beyond the range extreme by half an ATR(14). */
  stop: number;
  /** The opposite range extreme. */
  target: number;
  rr: number | null;
  fib618: number | null;
  fib50: number | null;
}

export function buildPlan(side: Side, win: Kline[]): TradePlan | null {
  const r = rangeLevels(win);
  const last = win[win.length - 1];
  if (!r || !last) return null;
  const leg = fibLeg(win, side);
  const buf = 0.5 * (atr(win) ?? 0);
  const entry = last.close;
  const stop = side === "long" ? r.support - buf : r.resistance + buf;
  const target = side === "long" ? r.resistance : r.support;
  const risk = side === "long" ? entry - stop : stop - entry;
  const reward = side === "long" ? target - entry : entry - target;
  return { side, entry, stop, target, rr: risk > 0 && reward > 0 ? reward / risk : null, fib618: leg?.fib618 ?? null, fib50: leg?.fib50 ?? null };
}

export type ReadinessStatus = "at_618" | "extended" | "through_618" | "structure_against" | "low_rr" | "no_lean" | "insufficient";

export interface Readiness {
  status: ReadinessStatus;
  note: string;
}

/** Where the last close sits against the 0.618 zone, structure and estimated RR. Independent of how high the score is. */
export function entryReadiness(lean: Lean | null, structure: Structure | null, plan: TradePlan | null, atrValue: number | null): Readiness {
  if (lean === null) return { status: "insufficient", note: "No score, so no direction to measure against" };
  if (lean === "neutral") return { status: "no_lean", note: `Score is between ${BEAR_SCORE} and ${BULL_SCORE}: no direction to measure a pullback against` };
  if (!plan) return { status: "insufficient", note: `Fewer than ${STRUCTURE_BARS} closed 15m candles for range levels` };
  if (plan.fib618 === null || plan.fib50 === null) return { status: "insufficient", note: "No completed leg: the range extreme is the newest candle" };
  const long = plan.side === "long";
  if (structure && structure.kind === (long ? "down" : "up")) {
    return { status: "structure_against", note: `15m swings are ${long ? "lower highs and lower lows" : "higher highs and higher lows"}, against the ${lean} score` };
  }
  const tol = 0.25 * (atrValue ?? 0);
  const past618 = long ? plan.entry < plan.fib618 - tol : plan.entry > plan.fib618 + tol;
  if (past618) return { status: "through_618", note: "Last close is beyond the 0.618 retracement by more than a quarter ATR" };
  const beyond50 = long ? plan.entry > plan.fib50 : plan.entry < plan.fib50;
  if (beyond50) return { status: "extended", note: "Last close has not retraced to the 0.5–0.618 zone of the leg" };
  if (plan.rr === null || plan.rr < MIN_RR) return { status: "low_rr", note: `Last close is in the 0.5–0.618 zone, but estimated RR is under ${MIN_RR}` };
  return {
    status: "at_618",
    note: `Last close is in the 0.5–0.618 zone, structure is ${structure ? "not against it" : "unknown (too few swings)"}, estimated RR ${plan.rr.toFixed(2)}`,
  };
}

// ---- Per-contract analysis ----

export interface StrengthRaw {
  symbol: string;
  fundingRate: number | null;
  /** Null when the candle request failed (futNote says why). */
  fut: Kline[] | null;
  futNote: string | null;
  spot: Kline[] | null;
  spotNote: string | null;
  oi: OiPoint[] | null;
  oiNote: string | null;
}

export interface StrengthRow {
  symbol: string;
  price: number | null;
  ret4h: number | null;
  rsPp: number | null;
  futCvdShare: number | null;
  spotCvdShare: number | null;
  oiPct: number | null;
  volChangePct: number | null;
  fundingRate: number | null;
  /** Reason shown for N/A futures-candle metrics, spot CVD and OI. */
  futNote: string | null;
  rsNote: string | null;
  spotNote: string | null;
  oiNote: string | null;
  score: StrengthScore;
  structure: Structure | null;
  range: RangeLevels | null;
  atr: number | null;
  plan: TradePlan | null;
  readiness: Readiness;
  series: NormPoint[] | null;
  /** Closed 15m candles for the per-coin chart. */
  candles: Kline[];
  at: number;
}

const TF_4H = timeframeById("4h");

export function analyzeStrength(raw: StrengthRaw, btcClosed: Kline[], now: number): StrengthRow {
  let closed = raw.fut ? closedBars(raw.fut, now) : [];
  let futNote = raw.fut ? null : (raw.futNote ?? "Candle request failed");
  const last = closed[closed.length - 1];
  if (raw.fut && (!last || now - last.closeTime > 2 * BAR_MS)) {
    futNote = "No recent closed 15m candles";
    closed = [];
  }
  const wm = windowMetrics(closed);
  if (!futNote && !wm) futNote = `Fewer than ${STRENGTH_BARS} closed 15m candles`;
  const btc = windowMetrics(btcClosed);

  let rsPp: number | null = null;
  let rsNote: string | null = futNote;
  if (wm) {
    if (!btc) rsNote = "BTCUSDT window unavailable";
    else if (btc.from !== wm.from || btc.to !== wm.to) rsNote = "Candles do not cover the same 4h as BTCUSDT";
    else rsPp = wm.ret - btc.ret;
  }

  let spotCvdShare: number | null = null;
  let spotNote = raw.spotNote;
  if (raw.spot) {
    const sm = windowMetrics(closedBars(raw.spot, now));
    if (!sm) spotNote = `Fewer than ${STRENGTH_BARS} closed spot candles`;
    else if (!wm || sm.to !== wm.to) spotNote = "Spot candles do not cover the same 4h";
    else if (sm.cvdShare === null) spotNote = "No spot volume in the window";
    else spotCvdShare = sm.cvdShare;
  } else if (!spotNote) spotNote = "Spot candles unavailable";

  let oiPct: number | null = null;
  let oiNote = raw.oiNote;
  if (raw.oi) {
    const ch = oiChange(raw.oi, TF_4H);
    if (ch) oiPct = ch.pct;
    else oiNote = "Binance returned no OI point 4h back";
  } else if (!oiNote) oiNote = "OI history unavailable";

  const score = strengthScore({
    rsPp,
    pricePct: wm?.ret ?? null,
    futCvdShare: wm?.cvdShare ?? null,
    spotCvdShare,
    oiPct,
    volChangePct: wm?.volChangePct ?? null,
    fundingRate: raw.fundingRate,
  });

  const win = closed.length >= STRUCTURE_BARS ? closed.slice(-STRUCTURE_BARS) : [];
  const structure = structure15m(win);
  const range = rangeLevels(win);
  const atrValue = atr(win);
  const plan = score.lean === "bullish" || score.lean === "bearish" ? buildPlan(score.lean === "bullish" ? "long" : "short", win) : null;

  return {
    symbol: raw.symbol,
    price: closed[closed.length - 1]?.close ?? null,
    ret4h: wm?.ret ?? null,
    rsPp,
    futCvdShare: wm?.cvdShare ?? null,
    spotCvdShare,
    oiPct,
    volChangePct: wm?.volChangePct ?? null,
    fundingRate: raw.fundingRate,
    futNote,
    rsNote,
    spotNote,
    oiNote,
    score,
    structure,
    range,
    atr: atrValue,
    plan,
    readiness: entryReadiness(score.lean, structure, plan, atrValue),
    series: normalizedSeries(closed),
    candles: closed,
    at: now,
  };
}

/** Highest relative strength first; rows without a value are left out. */
export function topByRs(rows: StrengthRow[], n: number): StrengthRow[] {
  return rows
    .filter((r) => r.rsPp !== null && r.series !== null)
    .sort((a, b) => (b.rsPp ?? 0) - (a.rsPp ?? 0))
    .slice(0, n);
}