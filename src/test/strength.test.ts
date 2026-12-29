import { describe, expect, it } from "vitest";
import type { MarketRow } from "@/lib/binance/calc";
import type { Kline } from "@/lib/binance/parse";
import {
  analyzeStrength, BAR_MS, buildPlan, entryReadiness, fibLeg, filterUniverse, normalizedSeries, rangeLevels, strengthScore, structure15m, topByRs,
  type ScoreInputs, type StrengthRaw,
} from "@/lib/binance/strength";

function bar(i: number, close: number, o: Partial<Kline> = {}): Kline {
  const open = o.open ?? close;
  return {
    openTime: i * BAR_MS, closeTime: (i + 1) * BAR_MS - 1, open, close,
    high: o.high ?? Math.max(open, close), low: o.low ?? Math.min(open, close),
    quoteVolume: o.quoteVolume ?? 100, takerBuyQuote: o.takerBuyQuote ?? 50,
  };
}
const flat = (n: number, price: number, o: Partial<Kline> = {}) => Array.from({ length: n }, (_, i) => bar(i, price, o));
const ALL: ScoreInputs = { rsPp: 3, pricePct: 2, futCvdShare: 0.1, spotCvdShare: 0.1, oiPct: 3, volChangePct: 100, fundingRate: -0.0005 };
const mrow = (symbol: string, quoteVolume: number | null): MarketRow =>
  ({ symbol, baseAsset: symbol.replace("USDT", ""), pricePrecision: 2, lastPrice: 1, changePct: 0, quoteVolume, relPerf: 0, fundingRate: null, nextFundingTime: null, volumeRank: 1 });

describe("scan universe", () => {
  it("leaves out BTCUSDT and applies search and minimum volume", () => {
    const rows = [mrow("BTCUSDT", 9e9), mrow("SOLUSDT", 80e6), mrow("DOGEUSDT", 20e6), mrow("XUSDT", null)];
    expect(filterUniverse(rows, "", 50e6).map((r) => r.symbol)).toEqual(["SOLUSDT"]);
    expect(filterUniverse(rows, "doge", null).map((r) => r.symbol)).toEqual(["DOGEUSDT"]);
    expect(filterUniverse(rows, "", null)).toHaveLength(3);
  });
});

describe("normalized 4h series", () => {
  it("is % from the first open over the last 16 closed candles", () => {
    const k = [...flat(4, 50), ...Array.from({ length: 16 }, (_, i) => bar(4 + i, 100 + i, i === 0 ? { open: 100 } : {}))];
    const s = normalizedSeries(k);
    expect(s).toHaveLength(17);
    expect(s?.[0]).toEqual({ t: 4 * BAR_MS, pct: 0 });
    expect(s?.[16]?.pct).toBeCloseTo(15);
  });
  it("is null with fewer than 16 candles", () => {
    expect(normalizedSeries(flat(15, 100))).toBeNull();
  });
});

describe("experimental directional score", () => {
  it("is 100 with every input fully bullish, 0 fully bearish, 50 flat", () => {
    expect(strengthScore(ALL).score).toBe(100);
    expect(strengthScore({ rsPp: -3, pricePct: -2, futCvdShare: -0.1, spotCvdShare: -0.1, oiPct: 3, volChangePct: 100, fundingRate: 0.0005 }).score).toBe(0);
    const mid = strengthScore({ rsPp: 0, pricePct: 0, futCvdShare: 0, spotCvdShare: 0, oiPct: 0, volChangePct: 0, fundingRate: 0 });
    expect(mid.score).toBe(50);
    expect(mid.lean).toBe("neutral");
  });
  it("leaves missing inputs out and rescales the rest", () => {
    const s = strengthScore({ ...ALL, spotCvdShare: null, oiPct: null, fundingRate: null });
    expect(s.used).toBe(3);
    expect(s.score).toBe(100);
    expect(s.lean).toBe("bullish");
  });
  it("is N/A without relative strength or with fewer than three inputs", () => {
    expect(strengthScore({ ...ALL, rsPp: null }).score).toBeNull();
    expect(strengthScore({ rsPp: 3, pricePct: 2, futCvdShare: 0.1, spotCvdShare: null, oiPct: null, volChangePct: null, fundingRate: null }).score).toBeNull();
  });
  it("counts funding against the crowded side and falling OI against the move at half weight", () => {
    const c = strengthScore({ ...ALL, fundingRate: 0.0005, oiPct: -3 }).components;
    expect(c.find((x) => x.id === "funding")?.value).toBe(-1);
    expect(c.find((x) => x.id === "oi")?.value).toBe(-0.5);
  });
});

describe("15m structure and levels", () => {
  // Zigzag: swing highs at 110 then 120, swing lows at 100 then 105.
  const up = [100, 104, 110, 106, 103, 100, 104, 108, 114, 120, 115, 110, 105, 110, 116, 118, 119].map((p, i) => bar(i, p));
  it("reads higher highs and higher lows as up, the mirror as down", () => {
    expect(structure15m(up)?.kind).toBe("up");
    expect(structure15m(up.map((k, i) => bar(i, 300 - k.close)))?.kind).toBe("down");
    expect(structure15m(flat(10, 100))).toBeNull();
  });
  it("takes range support and resistance from the lowest low and highest high", () => {
    expect(rangeLevels(up)).toEqual({ support: 100, resistance: 120 });
  });
  it("places the long 0.618 below the leg high and the short 0.618 above the leg low", () => {
    const leg = [bar(0, 105), bar(1, 100), bar(2, 105), bar(3, 110), bar(4, 106)];
    expect(fibLeg(leg, "long")?.fib618).toBeCloseTo(103.82);
    expect(fibLeg(leg, "long")?.fib50).toBeCloseTo(105);
    const down = [bar(0, 105), bar(1, 110), bar(2, 104), bar(3, 100), bar(4, 103)];
    expect(fibLeg(down, "short")?.fib618).toBeCloseTo(106.18);
    expect(fibLeg([bar(0, 105), bar(1, 100)], "long")).toBeNull();
  });
});

describe("estimated levels and entry readiness", () => {
  const legTo = (last: number) => [bar(0, 105), bar(1, 100), bar(2, 105), bar(3, 110), bar(4, last)];
  it("estimates SL beyond the range low, TP at the range high and their ratio", () => {
    const p = buildPlan("long", legTo(104));
    expect(p).toMatchObject({ side: "long", entry: 104, stop: 100, target: 110 });
    expect(p?.rr).toBeCloseTo(1.5);
  });
  it("is separate from the score: same bullish lean, different readiness by where price closed", () => {
    expect(entryReadiness("bullish", null, buildPlan("long", legTo(104)), null).status).toBe("at_618");
    expect(entryReadiness("bullish", null, buildPlan("long", legTo(109)), null).status).toBe("extended");
    expect(entryReadiness("bullish", null, buildPlan("long", legTo(102)), null).status).toBe("through_618");
    expect(entryReadiness("bullish", { kind: "down", highs: [2, 1], lows: [2, 1] }, buildPlan("long", legTo(104)), null).status).toBe("structure_against");
    expect(entryReadiness("neutral", null, null, null).status).toBe("no_lean");
    expect(entryReadiness(null, null, null, null).status).toBe("insufficient");
  });
});

describe("per-contract analysis", () => {
  const now = 66 * BAR_MS + 1000;
  const btc = flat(66, 100);
  const raw = (o: Partial<StrengthRaw>): StrengthRaw => ({ symbol: "SOLUSDT", fundingRate: null, fut: null, futNote: null, spot: null, spotNote: null, oi: null, oiNote: null, ...o });
  it("measures relative strength against BTC over the same candles and ignores the forming candle", () => {
    const fut = [...flat(50, 100), ...Array.from({ length: 16 }, (_, i) => bar(50 + i, 100 + (i + 1) / 4, { open: 100 + i / 4, quoteVolume: 100, takerBuyQuote: 60 })), bar(66, 500)];
    const r = analyzeStrength(raw({ fut, fundingRate: 0 }), btc, now);
    expect(r.rsPp).toBeCloseTo(4);
    expect(r.futCvdShare).toBeCloseTo(0.2);
    expect(r.price).toBe(104);
    expect(r.spotCvdShare).toBeNull();
    expect(r.spotNote).toBe("Spot candles unavailable");
    expect(r.oiPct).toBeNull();
    expect(r.score.score).not.toBeNull();
    expect(r.series).toHaveLength(17);
  });
  it("shows every metric as N/A with the reason when the candle request failed", () => {
    const r = analyzeStrength(raw({ futNote: "HTTP 500" }), btc, now);
    expect([r.ret4h, r.rsPp, r.futCvdShare, r.score.score, r.range, r.plan, r.series]).toEqual([null, null, null, null, null, null, null]);
    expect(r.rsNote).toBe("HTTP 500");
    expect(r.readiness.status).toBe("insufficient");
    expect(topByRs([r], 5)).toEqual([]);
  });
});