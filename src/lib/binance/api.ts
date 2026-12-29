import { BinanceError, binanceGet, reportParseFailure, type Venue } from "./http";
import {
  ParseError,
  parseExchangeInfo,
  parseKlines,
  parseOiHist,
  parsePremiumIndex,
  parseSpotSymbols,
  parseTickers,
  type ExchangeInfo,
  type Kline,
} from "./parse";
import {
  buildMarketRows,
  oiChange,
  spotSymbolFor,
  windowStats,
  type MarketRow,
  type OiChange,
  type Timeframe,
  type WindowStats,
} from "./calc";
import { oiAccel, RADAR_KLINE_LIMIT, type RadarDeep, type RadarWindow } from "./radar";
import { STRENGTH_BARS, STRENGTH_KLINE_LIMIT, type StrengthRaw } from "./strength";

function parseWith<T>(venue: Venue, fn: (j: unknown) => T, json: unknown): T {
  try {
    return fn(json);
  } catch (e) {
    if (e instanceof ParseError) throw reportParseFailure(venue, `Unexpected response format — ${e.message}`);
    throw e;
  }
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : "Unknown error";
}

function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === "AbortError";
}

export interface MarketSnapshot {
  rows: MarketRow[];
  btcChangePct: number | null;
  /** Device clock when the responses arrived. */
  fetchedAt: number;
  /** Newest timestamp Binance put on the data itself, when present. */
  exchangeTime: number | null;
  weightLimitPerMin: number | null;
  /** Set when premiumIndex failed: funding columns are unavailable, the rest is live. */
  fundingError: string | null;
}

let exchangeInfoCache: { at: number; info: ExchangeInfo } | null = null;
const EXCHANGE_INFO_TTL = 30 * 60_000;

async function getExchangeInfo(signal: AbortSignal | undefined): Promise<ExchangeInfo> {
  if (exchangeInfoCache && Date.now() - exchangeInfoCache.at < EXCHANGE_INFO_TTL) return exchangeInfoCache.info;
  const json = await binanceGet("futures", "/fapi/v1/exchangeInfo", {}, { weight: 1, ...(signal ? { signal } : {}) });
  const info = parseWith("futures", parseExchangeInfo, json);
  if (info.contracts.length === 0) {
    throw reportParseFailure("futures", "exchangeInfo listed no trading USDT perpetual contracts");
  }
  exchangeInfoCache = { at: Date.now(), info };
  return info;
}

export async function fetchMarket(signal?: AbortSignal): Promise<MarketSnapshot> {
  const sig = signal ? { signal } : {};
  const [info, tickersJson, premiumRes] = await Promise.all([
    getExchangeInfo(signal),
    binanceGet("futures", "/fapi/v1/ticker/24hr", {}, { weight: 40, ...sig }),
    binanceGet("futures", "/fapi/v1/premiumIndex", {}, { weight: 10, ...sig }).then(
      (json) => ({ ok: true as const, json }),
      (e: unknown) => {
        if (isAbort(e)) throw e;
        return { ok: false as const, error: errorText(e) };
      },
    ),
  ]);
  const tickers = parseWith("futures", parseTickers, tickersJson);
  let premium = null;
  let fundingError: string | null = null;
  if (premiumRes.ok) {
    try {
      premium = parseWith("futures", parsePremiumIndex, premiumRes.json);
    } catch (e) {
      fundingError = errorText(e);
    }
  } else {
    fundingError = premiumRes.error;
  }
  const { rows, btcChangePct } = buildMarketRows(info.contracts, tickers, premium);
  if (rows.length === 0) throw reportParseFailure("futures", "ticker/24hr matched none of the listed contracts");
  let exchangeTime: number | null = null;
  for (const t of tickers.values()) {
    if (t.closeTime !== null && (exchangeTime === null || t.closeTime > exchangeTime)) exchangeTime = t.closeTime;
  }
  return {
    rows,
    btcChangePct,
    fetchedAt: Date.now(),
    exchangeTime,
    weightLimitPerMin: info.weightLimitPerMin,
    fundingError,
  };
}

export interface FlowRow {
  symbol: string;
  oi: OiChange | null;
  oiNote: string | null;
  fut: WindowStats | null;
  futNote: string | null;
  spotSymbol: string | null;
  spot: WindowStats | null;
  spotNote: string | null;
}

export interface FlowSnapshot {
  timeframe: Timeframe;
  fetchedAt: number;
  bySymbol: Record<string, FlowRow>;
  symbolCount: number;
  /** Number of individual metric requests that failed (their cells show N/A with the reason). */
  failedRequests: number;
  spotListError: string | null;
}

let spotSymbolsCache: { at: number; set: Set<string> } | null = null;

async function getSpotSymbols(signal: AbortSignal | undefined): Promise<Set<string>> {
  if (spotSymbolsCache && Date.now() - spotSymbolsCache.at < 60 * 60_000) return spotSymbolsCache.set;
  const json = await binanceGet("spot", "/api/v3/ticker/price", {}, { weight: 4, ...(signal ? { signal } : {}) });
  const set = parseWith("spot", parseSpotSymbols, json);
  spotSymbolsCache = { at: Date.now(), set };
  return set;
}

function windowNote(reason: "insufficient" | "stale", venue: Venue): string {
  if (reason === "stale") {
    return venue === "spot" ? "Spot pair exists but is not trading (no recent candles)" : "No recent candles";
  }
  return "Not enough candle history for this timeframe";
}

export async function fetchFlow(
  symbols: string[],
  tf: Timeframe,
  signal: AbortSignal | undefined,
  onProgress: (done: number, total: number) => void,
): Promise<FlowSnapshot> {
  const sig = signal ? { signal } : {};
  let spotSet: Set<string> | null = null;
  let spotListError: string | null = null;
  try {
    spotSet = await getSpotSymbols(signal);
  } catch (e) {
    if (isAbort(e)) throw e;
    spotListError = errorText(e);
  }

  const total = symbols.length * 3;
  let done = 0;
  let failed = 0;
  let firstFutError: unknown = null;
  let futOk = 0;
  const tick = () => {
    done++;
    if (done % 12 === 0 || done === total) onProgress(done, total);
  };
  onProgress(0, total);

  const rows = await Promise.all(
    symbols.map(async (symbol): Promise<FlowRow> => {
      const row: FlowRow = {
        symbol, oi: null, oiNote: null, fut: null, futNote: null, spotSymbol: null, spot: null, spotNote: null,
      };

      const oiTask = binanceGet(
        "futures",
        "/futures/data/openInterestHist",
        { symbol, period: tf.oiPeriod, limit: tf.oiPoints },
        { weight: 0, extraBucket: "futuresOiHist", ...sig },
      )
        .then((json) => {
          const change = oiChange(parseWith("futures", parseOiHist, json), tf);
          if (change) row.oi = change;
          else row.oiNote = "Binance returned no OI point one timeframe back";
          futOk++;
        })
        .catch((e: unknown) => {
          if (isAbort(e)) throw e;
          failed++;
          firstFutError ??= e;
          row.oiNote = errorText(e);
        })
        .finally(tick);

      const futTask = binanceGet(
        "futures",
        "/fapi/v1/klines",
        { symbol, interval: tf.klineInterval, limit: tf.bars * 2 + 1 },
        { weight: 1, ...sig },
      )
        .then((json) => {
          const res = windowStats(parseWith("futures", parseKlines, json), tf.bars, Date.now());
          if (res.ok) row.fut = res.stats;
          else row.futNote = windowNote(res.reason, "futures");
          futOk++;
        })
        .catch((e: unknown) => {
          if (isAbort(e)) throw e;
          failed++;
          firstFutError ??= e;
          row.futNote = errorText(e);
        })
        .finally(tick);

      const spotSymbol = spotSet ? spotSymbolFor(symbol, spotSet) : null;
      row.spotSymbol = spotSymbol;
      let spotTask: Promise<void>;
      if (!spotSet) {
        row.spotNote = `Spot API unavailable: ${spotListError ?? "unknown error"}`;
        spotTask = Promise.resolve().finally(tick);
      } else if (!spotSymbol) {
        row.spotNote = "No matching USDT spot pair on Binance";
        spotTask = Promise.resolve().finally(tick);
      } else {
        spotTask = binanceGet(
          "spot",
          "/api/v3/klines",
          { symbol: spotSymbol, interval: tf.klineInterval, limit: tf.bars + 1 },
          { weight: 2, ...sig },
        )
          .then((json) => {
            const res = windowStats(parseWith("spot", parseKlines, json), tf.bars, Date.now());
            if (res.ok) row.spot = res.stats;
            else row.spotNote = windowNote(res.reason, "spot");
          })
          .catch((e: unknown) => {
            if (isAbort(e)) throw e;
            if (e instanceof BinanceError && e.kind === "invalid_symbol") {
              row.spotNote = "No matching USDT spot pair on Binance";
              return;
            }
            failed++;
            row.spotNote = errorText(e);
          })
          .finally(tick);
      }

      await Promise.all([oiTask, futTask, spotTask]);
      return row;
    }),
  );

  if (futOk === 0 && firstFutError) throw firstFutError;

  const bySymbol: Record<string, FlowRow> = {};
  for (const r of rows) bySymbol[r.symbol] = r;
  return { timeframe: tf, fetchedAt: Date.now(), bySymbol, symbolCount: symbols.length, failedRequests: failed, spotListError };
}

export const CHART_INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
export type ChartInterval = (typeof CHART_INTERVALS)[number];

export async function fetchChartKlines(symbol: string, interval: ChartInterval, signal?: AbortSignal): Promise<Kline[]> {
  const json = await binanceGet(
    "futures",
    "/fapi/v1/klines",
    { symbol, interval, limit: 300 },
    { weight: 2, ...(signal ? { signal } : {}) },
  );
  return parseWith("futures", parseKlines, json);
}

// ---- Early Momentum Radar ----

export async function fetchRadarKlines(symbol: string, win: RadarWindow, signal?: AbortSignal): Promise<Kline[]> {
  const json = await binanceGet(
    "futures",
    "/fapi/v1/klines",
    { symbol, interval: win.id, limit: RADAR_KLINE_LIMIT },
    { weight: 1, ...(signal ? { signal } : {}) },
  );
  return parseWith("futures", parseKlines, json);
}

/** OI history and the matching spot candle, requested only for anomalies. Failures become notes, never values. */
export async function fetchRadarDeep(symbol: string, win: RadarWindow, candleClose: number, signal?: AbortSignal): Promise<RadarDeep> {
  const sig = signal ? { signal } : {};
  const deep: RadarDeep = { oi: null, oiNote: null, spotCvdShare: null, spotNote: null, at: Date.now() };
  const oiTask = binanceGet(
    "futures",
    "/futures/data/openInterestHist",
    { symbol, period: win.id, limit: 4 },
    { weight: 0, extraBucket: "futuresOiHist", ...sig },
  )
    .then((json) => {
      const r = oiAccel(parseWith("futures", parseOiHist, json), win.ms);
      if (r) deep.oi = r;
      else deep.oiNote = "Binance returned fewer than 3 evenly spaced OI points";
    })
    .catch((e: unknown) => {
      if (isAbort(e)) throw e;
      deep.oiNote = errorText(e);
    });
  const spotTask = (async () => {
    try {
      const set = await getSpotSymbols(signal);
      const spotSymbol = spotSymbolFor(symbol, set);
      if (!spotSymbol) {
        deep.spotNote = "No matching USDT spot pair on Binance";
        return;
      }
      const json = await binanceGet("spot", "/api/v3/klines", { symbol: spotSymbol, interval: win.id, limit: 3 }, { weight: 2, ...sig });
      const k = parseWith("spot", parseKlines, json).find((x) => x.closeTime === candleClose);
      if (!k) deep.spotNote = "Spot has no candle for the same period";
      else if (k.quoteVolume <= 0) deep.spotNote = "No spot volume in that candle";
      else deep.spotCvdShare = (2 * k.takerBuyQuote - k.quoteVolume) / k.quoteVolume;
    } catch (e) {
      if (isAbort(e)) throw e;
      deep.spotNote = e instanceof BinanceError && e.kind === "invalid_symbol" ? "No matching USDT spot pair on Binance" : errorText(e);
    }
  })();
  await Promise.all([oiTask, spotTask]);
  return deep;
}

/** 5m futures candles after a signal's trigger candle (4h worth), for forward returns. */
export async function fetchForwardKlines(symbol: string, startTime: number, signal?: AbortSignal): Promise<Kline[]> {
  const json = await binanceGet(
    "futures",
    "/fapi/v1/klines",
    { symbol, interval: "5m", startTime, limit: 48 },
    { weight: 1, ...(signal ? { signal } : {}) },
  );
  return parseWith("futures", parseKlines, json);
}

// ---- Altcoin strength comparison ----

export async function fetchStrengthKlines(symbol: string, signal?: AbortSignal): Promise<Kline[]> {
  const json = await binanceGet(
    "futures",
    "/fapi/v1/klines",
    { symbol, interval: "15m", limit: STRENGTH_KLINE_LIMIT },
    { weight: 1, ...(signal ? { signal } : {}) },
  );
  return parseWith("futures", parseKlines, json);
}

/** Futures 15m candles, the matching spot candles and 4h of OI history for one contract. Failures become notes, never values. */
export async function fetchStrengthRaw(symbol: string, fundingRate: number | null, signal?: AbortSignal): Promise<StrengthRaw> {
  const sig = signal ? { signal } : {};
  const raw: StrengthRaw = { symbol, fundingRate, fut: null, futNote: null, spot: null, spotNote: null, oi: null, oiNote: null };
  const futTask = fetchStrengthKlines(symbol, signal)
    .then((k) => {
      raw.fut = k;
    })
    .catch((e: unknown) => {
      if (isAbort(e)) throw e;
      raw.futNote = errorText(e);
    });
  const oiTask = binanceGet(
    "futures",
    "/futures/data/openInterestHist",
    { symbol, period: "15m", limit: STRENGTH_BARS + 1 },
    { weight: 0, extraBucket: "futuresOiHist", ...sig },
  )
    .then((json) => {
      raw.oi = parseWith("futures", parseOiHist, json);
    })
    .catch((e: unknown) => {
      if (isAbort(e)) throw e;
      raw.oiNote = errorText(e);
    });
  const spotTask = (async () => {
    try {
      const spotSymbol = spotSymbolFor(symbol, await getSpotSymbols(signal));
      if (!spotSymbol) {
        raw.spotNote = "No matching USDT spot pair on Binance";
        return;
      }
      const json = await binanceGet("spot", "/api/v3/klines", { symbol: spotSymbol, interval: "15m", limit: STRENGTH_BARS + 1 }, { weight: 2, ...sig });
      raw.spot = parseWith("spot", parseKlines, json);
    } catch (e) {
      if (isAbort(e)) throw e;
      raw.spotNote = e instanceof BinanceError && e.kind === "invalid_symbol" ? "No matching USDT spot pair on Binance" : errorText(e);
    }
  })();
  await Promise.all([futTask, oiTask, spotTask]);
  return raw;
}