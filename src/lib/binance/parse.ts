// Pure parsers for Binance public responses. They throw ParseError on an unexpected shape
// and return null for single values that are missing or not finite; nothing is invented.

export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseError";
  }
}

export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asArray(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new ParseError(`${what}: expected a list, got ${v === null ? "null" : typeof v}`);
  return v;
}

export interface ContractInfo {
  symbol: string;
  baseAsset: string;
  pricePrecision: number;
}

export interface ExchangeInfo {
  contracts: ContractInfo[];
  /** Binance's REQUEST_WEIGHT limit per minute, when the response states it. */
  weightLimitPerMin: number | null;
  serverTime: number | null;
}

/** Keeps USDT-quoted crypto perpetuals (contractType PERPETUAL) that are currently TRADING. */
export function parseExchangeInfo(json: unknown): ExchangeInfo {
  if (!isRecord(json)) throw new ParseError("exchangeInfo: expected an object");
  const symbols = asArray(json["symbols"], "exchangeInfo.symbols");
  const contracts: ContractInfo[] = [];
  for (const s of symbols) {
    if (!isRecord(s)) continue;
    const symbol = s["symbol"];
    if (typeof symbol !== "string") continue;
    if (s["contractType"] !== "PERPETUAL" || s["quoteAsset"] !== "USDT" || s["status"] !== "TRADING") continue;
    contracts.push({
      symbol,
      baseAsset: typeof s["baseAsset"] === "string" ? s["baseAsset"] : symbol.replace(/USDT$/, ""),
      pricePrecision: num(s["pricePrecision"]) ?? 4,
    });
  }
  let weightLimitPerMin: number | null = null;
  if (Array.isArray(json["rateLimits"])) {
    for (const r of json["rateLimits"]) {
      if (isRecord(r) && r["rateLimitType"] === "REQUEST_WEIGHT" && r["interval"] === "MINUTE" && r["intervalNum"] === 1) {
        weightLimitPerMin = num(r["limit"]);
      }
    }
  }
  return { contracts, weightLimitPerMin, serverTime: num(json["serverTime"]) };
}

export interface Ticker24h {
  lastPrice: number | null;
  changePct: number | null;
  quoteVolume: number | null;
  openTime: number | null;
  closeTime: number | null;
}

export function parseTickers(json: unknown): Map<string, Ticker24h> {
  const out = new Map<string, Ticker24h>();
  for (const t of asArray(json, "ticker/24hr")) {
    if (!isRecord(t) || typeof t["symbol"] !== "string") continue;
    out.set(t["symbol"], {
      lastPrice: num(t["lastPrice"]),
      changePct: num(t["priceChangePercent"]),
      quoteVolume: num(t["quoteVolume"]),
      openTime: num(t["openTime"]),
      closeTime: num(t["closeTime"]),
    });
  }
  return out;
}

export interface Premium {
  markPrice: number | null;
  /** Last funding rate as a fraction (0.0001 = 0.01%). */
  fundingRate: number | null;
  nextFundingTime: number | null;
  time: number | null;
}

export function parsePremiumIndex(json: unknown): Map<string, Premium> {
  const out = new Map<string, Premium>();
  for (const p of asArray(json, "premiumIndex")) {
    if (!isRecord(p) || typeof p["symbol"] !== "string") continue;
    const next = num(p["nextFundingTime"]);
    out.set(p["symbol"], {
      markPrice: num(p["markPrice"]),
      fundingRate: num(p["lastFundingRate"]),
      nextFundingTime: next !== null && next > 0 ? next : null,
      time: num(p["time"]),
    });
  }
  return out;
}

export interface OiPoint {
  t: number;
  /** Open interest in base-asset units (contracts). */
  oi: number;
  /** Open interest notional in USDT. */
  oiValue: number;
}

export function parseOiHist(json: unknown): OiPoint[] {
  const out: OiPoint[] = [];
  for (const p of asArray(json, "openInterestHist")) {
    if (!isRecord(p)) continue;
    const t = num(p["timestamp"]);
    const oi = num(p["sumOpenInterest"]);
    const oiValue = num(p["sumOpenInterestValue"]);
    if (t === null || oi === null || oiValue === null) continue;
    out.push({ t, oi, oiValue });
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface Kline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  closeTime: number;
  /** Quote-asset (USDT) volume. */
  quoteVolume: number;
  /** Taker-buy quote-asset (USDT) volume. */
  takerBuyQuote: number;
}

export function parseKlines(json: unknown): Kline[] {
  const out: Kline[] = [];
  for (const k of asArray(json, "klines")) {
    if (!Array.isArray(k) || k.length < 11) throw new ParseError("klines: row has fewer than 11 fields");
    const openTime = num(k[0]);
    const open = num(k[1]);
    const high = num(k[2]);
    const low = num(k[3]);
    const close = num(k[4]);
    const closeTime = num(k[6]);
    const quoteVolume = num(k[7]);
    const takerBuyQuote = num(k[10]);
    if (
      openTime === null || open === null || high === null || low === null || close === null ||
      closeTime === null || quoteVolume === null || takerBuyQuote === null
    ) {
      throw new ParseError("klines: row contains a non-numeric field");
    }
    out.push({ openTime, open, high, low, close, closeTime, quoteVolume, takerBuyQuote });
  }
  return out.sort((a, b) => a.openTime - b.openTime);
}

export function parseSpotSymbols(json: unknown): Set<string> {
  const out = new Set<string>();
  for (const p of asArray(json, "spot ticker/price")) {
    if (isRecord(p) && typeof p["symbol"] === "string") out.add(p["symbol"]);
  }
  return out;
}