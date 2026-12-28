import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BinanceError, binanceGet, netStore, resetNetForTests } from "@/lib/binance/http";
import { ParseError, parseExchangeInfo, parseKlines, parseOiHist, parsePremiumIndex, parseSpotSymbols, parseTickers } from "@/lib/binance/parse";

describe("response parsing", () => {
  it("keeps only trading USDT perpetuals and reads the weight limit", () => {
    const info = parseExchangeInfo({
      rateLimits: [{ rateLimitType: "REQUEST_WEIGHT", interval: "MINUTE", intervalNum: 1, limit: 2400 }],
      symbols: [
        { symbol: "BTCUSDT", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", baseAsset: "BTC", pricePrecision: 2 },
        { symbol: "OLDUSDT", status: "SETTLING", contractType: "PERPETUAL", quoteAsset: "USDT", baseAsset: "OLD", pricePrecision: 2 },
        { symbol: "BTCUSDC", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDC", baseAsset: "BTC", pricePrecision: 2 },
        { symbol: "XAUUSDT", status: "TRADING", contractType: "TRADIFI_PERPETUAL", quoteAsset: "USDT", baseAsset: "XAU", pricePrecision: 2 },
      ],
    });
    expect(info.contracts.map((c) => c.symbol)).toEqual(["BTCUSDT"]);
    expect(info.weightLimitPerMin).toBe(2400);
  });
  it("reads tickers and funding, turning missing numbers into null", () => {
    const t = parseTickers([{ symbol: "BTCUSDT", lastPrice: "49315.00", priceChangePercent: "-0.441", quoteVolume: "1500.5", closeTime: 1 }, { symbol: "XUSDT", lastPrice: "abc" }]);
    expect(t.get("BTCUSDT")).toMatchObject({ lastPrice: 49315, changePct: -0.441, quoteVolume: 1500.5 });
    expect(t.get("XUSDT")).toMatchObject({ lastPrice: null, changePct: null });
    const p = parsePremiumIndex([{ symbol: "BTCUSDT", markPrice: "1", lastFundingRate: "0.00010000", nextFundingTime: 1798214400000, time: 1 }]);
    expect(p.get("BTCUSDT")).toMatchObject({ fundingRate: 0.0001, nextFundingTime: 1798214400000 });
  });
  it("reads klines, OI history and spot symbols", () => {
    const k = parseKlines([[0, "1", "2", "0.5", "1.5", "10", 59999, "100", 5, "6", "70", "0"]]);
    expect(k[0]).toMatchObject({ openTime: 0, open: 1, high: 2, low: 0.5, close: 1.5, closeTime: 59999, quoteVolume: 100, takerBuyQuote: 70 });
    expect(parseOiHist([{ symbol: "BTCUSDT", sumOpenInterest: "117441.3", sumOpenInterestValue: "5787730993.8", timestamp: 1798212000000 }])).toEqual([{ t: 1798212000000, oi: 117441.3, oiValue: 5787730993.8 }]);
    expect(parseSpotSymbols([{ symbol: "BTCUSDT", price: "1" }]).has("BTCUSDT")).toBe(true);
  });
  it("throws ParseError on an unexpected shape", () => {
    expect(() => parseTickers({ code: -1, msg: "x" })).toThrow(ParseError);
    expect(() => parseKlines([[1, 2, 3]])).toThrow(ParseError);
    expect(() => parseExchangeInfo([])).toThrow(ParseError);
  });
});

describe("error handling", () => {
  beforeEach(() => resetNetForTests());
  afterEach(() => vi.unstubAllGlobals());
  const respond = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers })));
  const call = () => binanceGet("futures", "/fapi/v1/ping", {}, { weight: 1 });

  it("returns the body and marks the venue live", async () => {
    respond(200, { ok: 1 });
    await expect(call()).resolves.toEqual({ ok: 1 });
    expect(netStore.getSnapshot().futures.state).toBe("ok");
  });
  it("pauses further requests after a 429 instead of retrying", async () => {
    respond(429, { code: -1003, msg: "Too many requests" }, { "retry-after": "30" });
    await expect(call()).rejects.toMatchObject({ kind: "rate_limit", status: 429 });
    expect(netStore.getSnapshot().futures.state).toBe("rate_limited");
    await expect(call()).rejects.toMatchObject({ kind: "paused" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("reports a regional block and a ban honestly", async () => {
    respond(451, { code: 0, msg: "Service unavailable from a restricted location" });
    await expect(call()).rejects.toMatchObject({ kind: "region" });
    expect(netStore.getSnapshot().futures.state).toBe("blocked");
    resetNetForTests();
    respond(418, { code: -1003, msg: "banned" });
    await expect(call()).rejects.toMatchObject({ kind: "banned" });
  });
  it("reports an unreachable host, bad JSON and an unknown symbol", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(call()).rejects.toMatchObject({ kind: "network" });
    expect(netStore.getSnapshot().futures.state).toBe("error");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200 })));
    await expect(call()).rejects.toMatchObject({ kind: "parse" });
    respond(400, { code: -1121, msg: "Invalid symbol." });
    const e = await call().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BinanceError);
    expect(e).toMatchObject({ kind: "invalid_symbol" });
    expect(netStore.getSnapshot().futures.state).toBe("ok");
  });
});