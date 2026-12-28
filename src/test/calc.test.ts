import { describe, expect, it } from "vitest";
import { calcRisk, classifyActivity, klineCvd, oiChange, rankVsBtc, spotSymbolFor, timeframeById, windowStats, type MarketRow } from "@/lib/binance/calc";
import type { Kline } from "@/lib/binance/parse";

const MIN = 60_000;
function bar(i: number, quoteVolume: number, takerBuyQuote: number, open = 100, close = 100): Kline {
  return { openTime: i * MIN, closeTime: (i + 1) * MIN - 1, open, high: Math.max(open, close), low: Math.min(open, close), close, quoteVolume, takerBuyQuote } as Kline;
}
function row(symbol: string, relPerf: number | null): MarketRow {
  return { symbol, baseAsset: symbol.replace("USDT", ""), pricePrecision: 2, lastPrice: 1, changePct: relPerf, quoteVolume: 1, relPerf, fundingRate: null, nextFundingTime: null, volumeRank: 1 };
}

describe("relative performance vs BTC", () => {
  it("ranks out- and underperformers, leaving out BTC and rows without a value", () => {
    const { out, under } = rankVsBtc([row("BTCUSDT", 0), row("AUSDT", 5), row("BUSDT", -3), row("CUSDT", 1), row("DUSDT", null)], 2);
    expect(out.map((r) => r.symbol)).toEqual(["AUSDT", "CUSDT"]);
    expect(under.map((r) => r.symbol)).toEqual(["BUSDT", "CUSDT"]);
  });
});

describe("kline-based CVD", () => {
  it("is the sum of 2 × taker-buy quote volume − quote volume", () => {
    expect(klineCvd([bar(0, 100, 70), bar(1, 200, 50)])).toBe(40 - 100);
  });
});

describe("window stats", () => {
  it("uses closed bars only and compares volume with the prior equal window", () => {
    const k = [bar(0, 50, 25), bar(1, 50, 25), bar(2, 100, 80, 100, 101), bar(3, 100, 80, 101, 102), bar(4, 999, 999)];
    const res = windowStats(k, 2, 4 * MIN + 5);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.stats.volume).toBe(200);
    expect(res.stats.cvd).toBe(120);
    expect(res.stats.volChangePct).toBeCloseTo(100);
    expect(res.stats.pricePct).toBeCloseTo(2);
  });
  it("reports too little history and stale candles instead of a number", () => {
    expect(windowStats([bar(0, 1, 1)], 2, 5 * MIN)).toEqual({ ok: false, reason: "insufficient" });
    expect(windowStats([bar(0, 1, 1), bar(1, 1, 1)], 2, 60 * MIN)).toEqual({ ok: false, reason: "stale" });
  });
});

describe("open interest change", () => {
  const tf = timeframeById("1h");
  it("compares the newest point with the point one timeframe earlier", () => {
    const pts = Array.from({ length: 13 }, (_, i) => ({ t: i * 5 * MIN, oi: 100 + (i === 12 ? 10 : 0), oiValue: 1000 + (i === 12 ? 250 : 0) }));
    const c = oiChange(pts, tf);
    expect(c?.pct).toBeCloseTo(10);
    expect(c?.deltaValue).toBe(250);
  });
  it("returns null when no point one timeframe back exists", () => {
    expect(oiChange([{ t: 0, oi: 1, oiValue: 1 }, { t: 5 * MIN, oi: 2, oiValue: 2 }], tf)).toBeNull();
    expect(oiChange([], tf)).toBeNull();
  });
});

describe("spot pair matching", () => {
  it("matches the same symbol, strips 1000 prefixes, else null", () => {
    const spot = new Set(["BTCUSDT", "PEPEUSDT"]);
    expect(spotSymbolFor("BTCUSDT", spot)).toBe("BTCUSDT");
    expect(spotSymbolFor("1000PEPEUSDT", spot)).toBe("PEPEUSDT");
    expect(spotSymbolFor("XYZUSDT", spot)).toBeNull();
  });
});

describe("price / OI activity heuristic", () => {
  it("labels the four direction combinations, flat moves and missing data", () => {
    expect(classifyActivity(1, 1, 0.3, 0.5)).toBe("long_build");
    expect(classifyActivity(1, -1, 0.3, 0.5)).toBe("short_cover");
    expect(classifyActivity(-1, 1, 0.3, 0.5)).toBe("short_build");
    expect(classifyActivity(-1, -1, 0.3, 0.5)).toBe("long_unwind");
    expect(classifyActivity(0.1, 2, 0.3, 0.5)).toBe("flat");
    expect(classifyActivity(null, 2, 0.3, 0.5)).toBeNull();
  });
});

describe("risk calculator", () => {
  it("sizes a long from balance, risk %, entry, stop, target and leverage", () => {
    const r = calcRisk({ balance: 10000, riskPct: 1, entry: 100, stop: 95, target: 115, leverage: 5 });
    expect(r).toMatchObject({ ok: true, side: "long", riskAmount: 100, quantity: 20, notional: 2000, margin: 400, rewardAmount: 300, rr: 3 });
  });
  it("sizes a short and leaves R:R empty without a target", () => {
    const r = calcRisk({ balance: 1000, riskPct: 2, entry: 50, stop: 52, target: null, leverage: 10 });
    expect(r).toMatchObject({ ok: true, side: "short", riskAmount: 20, quantity: 10, notional: 500, margin: 50, rr: null });
  });
  it("rejects a stop equal to entry and a target on the wrong side", () => {
    expect(calcRisk({ balance: 1000, riskPct: 1, entry: 100, stop: 100, target: null, leverage: 1 }).ok).toBe(false);
    expect(calcRisk({ balance: 1000, riskPct: 1, entry: 100, stop: 95, target: 90, leverage: 1 }).ok).toBe(false);
  });
});