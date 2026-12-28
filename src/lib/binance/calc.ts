import type { ContractInfo, Kline, OiPoint, Premium, Ticker24h } from "./parse";

export interface MarketRow {
  symbol: string;
  baseAsset: string;
  pricePrecision: number;
  lastPrice: number | null;
  /** 24h rolling price change in %. */
  changePct: number | null;
  /** 24h rolling quote volume in USDT. */
  quoteVolume: number | null;
  /** changePct minus BTCUSDT changePct, in percentage points. */
  relPerf: number | null;
  fundingRate: number | null;
  nextFundingTime: number | null;
  /** 1 = highest 24h quote volume. */
  volumeRank: number;
}

export function buildMarketRows(
  contracts: ContractInfo[],
  tickers: Map<string, Ticker24h>,
  premium: Map<string, Premium> | null,
): { rows: MarketRow[]; btcChangePct: number | null } {
  const btcChangePct = tickers.get("BTCUSDT")?.changePct ?? null;
  const rows: MarketRow[] = [];
  for (const c of contracts) {
    const t = tickers.get(c.symbol);
    if (!t) continue;
    const p = premium?.get(c.symbol);
    rows.push({
      symbol: c.symbol,
      baseAsset: c.baseAsset,
      pricePrecision: c.pricePrecision,
      lastPrice: t.lastPrice,
      changePct: t.changePct,
      quoteVolume: t.quoteVolume,
      relPerf: t.changePct !== null && btcChangePct !== null ? t.changePct - btcChangePct : null,
      fundingRate: p?.fundingRate ?? null,
      nextFundingTime: p?.nextFundingTime ?? null,
      volumeRank: 0,
    });
  }
  rows.sort((a, b) => (b.quoteVolume ?? -1) - (a.quoteVolume ?? -1));
  rows.forEach((r, i) => {
    r.volumeRank = i + 1;
  });
  return { rows, btcChangePct };
}

/** Top `n` contracts beating and trailing BTCUSDT over the same rolling 24h window. BTCUSDT itself is left out. */
export function rankVsBtc(rows: MarketRow[], n: number): { out: MarketRow[]; under: MarketRow[] } {
  const ranked = rows.filter((r) => r.symbol !== "BTCUSDT" && r.relPerf !== null);
  const desc = [...ranked].sort((a, b) => (b.relPerf ?? 0) - (a.relPerf ?? 0));
  return { out: desc.slice(0, n), under: desc.slice(-n).reverse().slice(0, Math.min(n, desc.length)) };
}

export type TimeframeId = "5m" | "15m" | "30m" | "1h" | "4h" | "24h";

export interface Timeframe {
  id: TimeframeId;
  ms: number;
  /** openInterestHist period and how many points span the timeframe (first vs last point). */
  oiPeriod: string;
  oiPeriodMs: number;
  oiPoints: number;
  /** Kline interval and how many closed bars make one timeframe window. */
  klineInterval: string;
  bars: number;
}

const MIN = 60_000;
export const TIMEFRAMES: Timeframe[] = [
  { id: "5m", ms: 5 * MIN, oiPeriod: "5m", oiPeriodMs: 5 * MIN, oiPoints: 2, klineInterval: "1m", bars: 5 },
  { id: "15m", ms: 15 * MIN, oiPeriod: "5m", oiPeriodMs: 5 * MIN, oiPoints: 4, klineInterval: "1m", bars: 15 },
  { id: "30m", ms: 30 * MIN, oiPeriod: "5m", oiPeriodMs: 5 * MIN, oiPoints: 7, klineInterval: "5m", bars: 6 },
  { id: "1h", ms: 60 * MIN, oiPeriod: "5m", oiPeriodMs: 5 * MIN, oiPoints: 13, klineInterval: "5m", bars: 12 },
  { id: "4h", ms: 240 * MIN, oiPeriod: "15m", oiPeriodMs: 15 * MIN, oiPoints: 17, klineInterval: "15m", bars: 16 },
  { id: "24h", ms: 1440 * MIN, oiPeriod: "1h", oiPeriodMs: 60 * MIN, oiPoints: 25, klineInterval: "1h", bars: 24 },
];

export function timeframeById(id: string): Timeframe {
  return TIMEFRAMES.find((t) => t.id === id) ?? (TIMEFRAMES[3] as Timeframe);
}

export interface OiChange {
  /** % change in open interest measured in base-asset units. */
  pct: number;
  /** Change in OI notional, USDT. */
  deltaValue: number;
  latestValue: number;
  from: number;
  to: number;
}

/** Compares the newest OI point with the point exactly one timeframe earlier (± half a period). */
export function oiChange(points: OiPoint[], tf: Timeframe): OiChange | null {
  const latest = points[points.length - 1];
  if (!latest) return null;
  const target = latest.t - tf.ms;
  let ref: OiPoint | null = null;
  for (const p of points) {
    if (Math.abs(p.t - target) <= tf.oiPeriodMs / 2) ref = p;
  }
  if (!ref || ref.oi <= 0) return null;
  return {
    pct: (latest.oi / ref.oi - 1) * 100,
    deltaValue: latest.oiValue - ref.oiValue,
    latestValue: latest.oiValue,
    from: ref.t,
    to: latest.t,
  };
}

/** Kline-based CVD: sum of (taker-buy quote volume − taker-sell quote volume) = Σ(2·takerBuyQuote − quoteVolume). */
export function klineCvd(klines: Kline[]): number {
  let sum = 0;
  for (const k of klines) sum += 2 * k.takerBuyQuote - k.quoteVolume;
  return sum;
}

export interface WindowStats {
  /** Kline-based CVD over the window, USDT. */
  cvd: number;
  /** Quote volume over the window, USDT. */
  volume: number;
  /** Window volume vs the equal-length window right before it, %. Null when the prior window is incomplete or empty. */
  volChangePct: number | null;
  /** Close of the last bar vs open of the first bar, %. */
  pricePct: number | null;
  from: number;
  to: number;
}

export type WindowResult = { ok: true; stats: WindowStats } | { ok: false; reason: "insufficient" | "stale" };

/** Uses only CLOSED bars: the last `bars` form the window, the `bars` before them the comparison window. */
export function windowStats(klines: Kline[], bars: number, now: number): WindowResult {
  const closed = klines.filter((k) => k.closeTime < now);
  const cur = closed.slice(-bars);
  const first = cur[0];
  const last = cur[cur.length - 1];
  if (cur.length < bars || !first || !last) return { ok: false, reason: "insufficient" };
  const barMs = last.closeTime - last.openTime + 1;
  if (now - last.closeTime > 2 * barMs) return { ok: false, reason: "stale" };
  const prev = closed.slice(-2 * bars, -bars);
  const volume = cur.reduce((s, k) => s + k.quoteVolume, 0);
  const prevVolume = prev.reduce((s, k) => s + k.quoteVolume, 0);
  return {
    ok: true,
    stats: {
      cvd: klineCvd(cur),
      volume,
      volChangePct: prev.length === bars && prevVolume > 0 ? (volume / prevVolume - 1) * 100 : null,
      pricePct: first.open > 0 ? (last.close / first.open - 1) * 100 : null,
      from: first.openTime,
      to: last.closeTime,
    },
  };
}

/** Spot pair for a futures contract: same symbol, else the symbol without a 1000/1000000 multiplier prefix. */
export function spotSymbolFor(futuresSymbol: string, spotSymbols: Set<string>): string | null {
  if (spotSymbols.has(futuresSymbol)) return futuresSymbol;
  const stripped = futuresSymbol.replace(/^(1000000|1000)/, "");
  if (stripped !== futuresSymbol && spotSymbols.has(stripped)) return stripped;
  return null;
}

export type Activity = "long_build" | "short_build" | "short_cover" | "long_unwind" | "flat";

/** Heuristic reading of price direction combined with OI direction. Not actual long/short position data. */
export function classifyActivity(
  pricePct: number | null,
  oiPct: number | null,
  minPricePct: number,
  minOiPct: number,
): Activity | null {
  if (pricePct === null || oiPct === null) return null;
  if (Math.abs(pricePct) < minPricePct || Math.abs(oiPct) < minOiPct) return "flat";
  if (pricePct > 0) return oiPct > 0 ? "long_build" : "short_cover";
  return oiPct > 0 ? "short_build" : "long_unwind";
}

export interface RiskInput {
  balance: number;
  riskPct: number;
  entry: number;
  stop: number;
  /** Optional: NaN or null leaves reward and R:R unavailable. */
  target: number | null;
  leverage: number;
}

export type RiskResult =
  | {
      ok: true;
      side: "long" | "short";
      riskAmount: number;
      stopDistancePct: number;
      quantity: number;
      notional: number;
      margin: number;
      rewardAmount: number | null;
      rr: number | null;
      warnings: string[];
    }
  | { ok: false; errors: string[] };

export function calcRisk(i: RiskInput): RiskResult {
  const errors: string[] = [];
  const pos = (v: number) => Number.isFinite(v) && v > 0;
  if (!pos(i.balance)) errors.push("Account balance must be greater than 0.");
  if (!pos(i.riskPct) || i.riskPct > 100) errors.push("Risk % must be between 0 and 100.");
  if (!pos(i.entry)) errors.push("Entry price must be greater than 0.");
  if (!pos(i.stop)) errors.push("Stop loss must be greater than 0.");
  if (!pos(i.leverage)) errors.push("Leverage must be greater than 0.");
  if (pos(i.entry) && pos(i.stop) && i.entry === i.stop) errors.push("Stop loss cannot equal the entry price.");
  const hasTarget = i.target !== null && Number.isFinite(i.target);
  if (hasTarget && !pos(i.target as number)) errors.push("Target must be greater than 0.");
  const side: "long" | "short" = i.stop < i.entry ? "long" : "short";
  if (errors.length === 0 && hasTarget) {
    const t = i.target as number;
    if ((side === "long" && t <= i.entry) || (side === "short" && t >= i.entry)) {
      errors.push(
        side === "long"
          ? "Stop is below entry (long), so the target must be above entry."
          : "Stop is above entry (short), so the target must be below entry.",
      );
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const riskAmount = (i.balance * i.riskPct) / 100;
  const stopDistance = Math.abs(i.entry - i.stop);
  const quantity = riskAmount / stopDistance;
  const notional = quantity * i.entry;
  const margin = notional / i.leverage;
  const rewardDistance = hasTarget ? Math.abs((i.target as number) - i.entry) : null;
  const warnings: string[] = [];
  if (margin > i.balance) {
    warnings.push("Estimated margin is larger than the account balance at this leverage.");
  }
  return {
    ok: true,
    side,
    riskAmount,
    stopDistancePct: (stopDistance / i.entry) * 100,
    quantity,
    notional,
    margin,
    rewardAmount: rewardDistance === null ? null : rewardDistance * quantity,
    rr: rewardDistance === null ? null : rewardDistance / stopDistance,
    warnings,
  };
}