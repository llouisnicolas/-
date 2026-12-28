import { describe, expect, it } from "vitest";
import type { Kline, OiPoint } from "@/lib/binance/parse";
import { addSignal, buildReclaimSignal, buildSignal, deviation, evaluate, evaluateDeviation, forwardReturns, needsForwardCheck, oiAccel, radarMetrics, signalsToCsv, type RadarDeep } from "@/lib/binance/radar";

const BAR = 300_000;
function bar(i: number, vol: number, o: Partial<Kline> = {}): Kline {
  return { openTime: i * BAR, closeTime: (i + 1) * BAR - 1, open: 100, high: 101, low: 99, close: 100, quoteVolume: vol, takerBuyQuote: vol / 2, ...o };
}
/** 20 baseline candles of volume 100, then a trigger candle, then a forming candle that must be ignored. */
function series(trigger: Kline, forming = 9999): Kline[] {
  const ks: Kline[] = [];
  for (let i = 0; i < 20; i++) ks.push(bar(i, 100, i >= 15 ? { high: 100.5, low: 99.5 } : {}));
  return [...ks, trigger, bar(21, forming)];
}
const NOW = 21 * BAR + 1000;
const cfg = { minRvol: 2, minScore: 50, minReclaimVol: 1.5 };

describe("radarMetrics", () => {
  it("measures RVOL on the last closed candle against the 20 closed candles before it", () => {
    const res = radarMetrics(series(bar(20, 300, { open: 100, close: 101, high: 101, low: 100, takerBuyQuote: 210 })), NOW);
    if (!res.ok) throw new Error("expected metrics");
    expect(res.m.rvol).toBeCloseTo(3);
    expect(res.m.candleClose).toBe(21 * BAR - 1);
    expect(res.m.movePct).toBeCloseTo(1);
    expect(res.m.cvdShare).toBeCloseTo(0.4);
    // growth 200% after 0% between the two candles before
    expect(res.m.volAccelPp).toBeCloseTo(200);
    // last 5 baseline candles have a 1% range, the 15 before them 2%
    expect(res.m.compression).toBeCloseTo(0.5);
  });
  it("reports insufficient history and stale candles instead of numbers", () => {
    expect(radarMetrics(series(bar(20, 300)).slice(2), NOW)).toEqual({ ok: false, reason: "insufficient" });
    expect(radarMetrics(series(bar(20, 300)), NOW + 5 * BAR)).toEqual({ ok: false, reason: "stale" });
  });
});

describe("oiAccel", () => {
  const p = (t: number, oi: number): OiPoint => ({ t, oi, oiValue: oi });
  it("is the latest OI % change minus the one before it", () => {
    const r = oiAccel([p(0, 100), p(BAR, 101), p(2 * BAR, 103.02)], BAR);
    expect(r?.prevPct).toBeCloseTo(1);
    expect(r?.pct).toBeCloseTo(2);
    expect(r?.accelPp).toBeCloseTo(1);
  });
  it("is unavailable with a gap or fewer than three points", () => {
    expect(oiAccel([p(0, 100), p(BAR, 101)], BAR)).toBeNull();
    expect(oiAccel([p(0, 100), p(3 * BAR, 101), p(4 * BAR, 102)], BAR)).toBeNull();
  });
});

describe("evaluate", () => {
  const deep: RadarDeep = { oi: { pct: 1, prevPct: 0, accelPp: 1, to: 0 }, oiNote: null, spotCvdShare: null, spotNote: null, at: 0 };
  it("flags a possible bullish expansion with numeric reasons, and bearish for a falling candle", () => {
    const up = radarMetrics(series(bar(20, 300, { open: 100, close: 101, high: 101, low: 100, takerBuyQuote: 210 })), NOW);
    if (!up.ok) throw new Error("expected metrics");
    const ev = evaluate(up.m, deep, cfg);
    // rvol 3× → 26.7, accel 10, compression 20, cvd 15, oi 10, oi accel 5
    expect(ev.score).toBe(87);
    expect(ev.status).toBe("bullish");
    expect(ev.reasons.join(" ")).toContain("RVOL 3.00×");
    expect(evaluate(up.m, null, cfg).score).toBe(72);

    const down = radarMetrics(series(bar(20, 300, { open: 100, close: 99, high: 100, low: 99, takerBuyQuote: 90 })), NOW);
    if (!down.ok) throw new Error("expected metrics");
    expect(evaluate(down.m, null, cfg).status).toBe("bearish");
  });
  it("stays below thresholds without unusual volume, and marks a large move as already expanded", () => {
    const calm = radarMetrics(series(bar(20, 100)), NOW);
    if (!calm.ok) throw new Error("expected metrics");
    expect(evaluate(calm.m, null, cfg).status).toBe("quiet");
    const big = radarMetrics(series(bar(20, 300, { open: 100, close: 110, high: 110, low: 100 })), NOW);
    if (!big.ok) throw new Error("expected metrics");
    expect(evaluate(big.m, null, cfg).status).toBe("expanded");
  });
});

describe("signal history", () => {
  const res = radarMetrics(series(bar(20, 300, { open: 100, close: 101, high: 101, low: 100, takerBuyQuote: 210 })), NOW);
  if (!res.ok) throw new Error("expected metrics");
  const sig = buildSignal("ABCUSDT", "5m", res.m, null, evaluate(res.m, null, cfg), "bullish", NOW);
  const HOUR = 3_600_000;

  it("keeps only the first detection inside the cooldown and stays bounded", () => {
    const again = { ...sig, id: "x", candleClose: sig.candleClose + BAR };
    const later = { ...sig, id: "y", candleClose: sig.candleClose + 3 * HOUR };
    const list = addSignal([], sig, 2 * HOUR, 2);
    expect(addSignal(list, again, 2 * HOUR, 2)).toBe(list);
    expect(addSignal(list, { ...again, direction: "bearish" }, 2 * HOUR, 2)).toHaveLength(2);
    expect(addSignal(addSignal(list, later, 2 * HOUR, 2), { ...later, id: "z", symbol: "ZZZ" }, 2 * HOUR, 2).map((s) => s.id)).toEqual(["z", "y"]);
  });
  it("fills forward returns only from candles that exist and have closed", () => {
    const at = (ms: number, close: number): Kline => ({ ...bar(0, 1), openTime: sig.candleClose + ms - BAR + 1, closeTime: sig.candleClose + ms, close });
    const now = sig.candleClose + 40 * 60_000;
    const fwd = forwardReturns(sig, [at(15 * 60_000, 103.02), at(30 * 60_000, 99.99), at(60 * 60_000, 120)], now);
    expect(fwd["15m"]).toBeCloseTo(2);
    expect(fwd["30m"]).toBeCloseTo(-1);
    expect(fwd["1h"]).toBeNull();
    expect(fwd["4h"]).toBeNull();
    expect(needsForwardCheck(sig, sig.candleClose + 60_000)).toBe(false);
    expect(needsForwardCheck(sig, now)).toBe(true);
    expect(needsForwardCheck({ ...sig, fwd, fwdCheckedAt: now }, now + 60_000)).toBe(false);
  });
  it("exports a CSV with empty cells for unobserved values", () => {
    const [head, line] = signalsToCsv([sig]).split("\n");
    expect(head?.split(",")).toHaveLength(21);
    expect(line).toContain("ABCUSDT,5m,bullish,101,72,3,200,0.5,0.4,,,,,,,expansion,,,");
  });
});

describe("deviation / reclaim", () => {
  /** 20 range candles (low 99, volume 100), then the given last three closed candles. */
  const closed = (a: Kline, b: Kline, c: Kline): Kline[] => {
    const ks: Kline[] = [];
    for (let i = 0; i < 20; i++) ks.push(bar(i, 100));
    return [...ks, a, b, c];
  };
  const calm = (i: number) => bar(i, 100, { low: 99.5 });
  const sweep = bar(21, 120, { low: 98, close: 98.5 });

  it("confirms a sweep of the range low that closes back above it on enough volume", () => {
    const d = deviation(closed(calm(20), sweep, bar(22, 300, { low: 98.4, close: 100 })));
    expect(d?.rangeLow).toBe(99);
    expect(d?.sweep?.volumeRatio).toBeCloseTo(3);
    expect(d?.sweep?.barsAgo).toBe(1);
    const ev = evaluateDeviation(d, 1.5);
    expect(ev.state).toBe("confirmed");
    // invalidation is the low of the sweep, 2% under the last close of 100
    expect(ev.invalidation).toBe(98);
    expect(ev.invalidationDistPct).toBeCloseTo(2);
  });
  it("does not confirm a reclaim without relative volume", () => {
    const d = deviation(closed(calm(20), sweep, bar(22, 110, { low: 98.4, close: 100 })));
    expect(d?.sweep?.volumeRatio).toBeCloseTo(1.2);
    expect(evaluateDeviation(d, 1.5).state).toBe("unconfirmed");
    expect(evaluateDeviation(d, 1.2).state).toBe("confirmed");
  });
  it("reports a sweep that has not closed back above the range low, even on high volume", () => {
    const ev = evaluateDeviation(deviation(closed(calm(20), calm(21), bar(22, 900, { low: 97, close: 98.9 }))), 1.5);
    expect(ev.state).toBe("swept");
    expect(ev.invalidation).toBe(97);
  });
  it("reports no sweep, and insufficient history, instead of a signal", () => {
    expect(evaluateDeviation(deviation(closed(calm(20), calm(21), bar(22, 900, { low: 99, close: 100 }))), 1.5).state).toBe("none");
    expect(deviation(closed(calm(20), sweep, calm(22)).slice(1))).toBeNull();
    expect(evaluateDeviation(null, 1.5).state).toBe("insufficient");
  });
  it("ignores the forming candle and saves a reclaim signal with its invalidation price", () => {
    const ks = [...closed(calm(20), sweep, bar(22, 300, { low: 98.4, close: 100 })), bar(23, 9999, { low: 90, close: 91 })];
    const res = radarMetrics(ks, 23 * BAR + 1000);
    if (!res.ok) throw new Error("expected metrics");
    const dev = evaluateDeviation(res.m.dev, cfg.minReclaimVol);
    expect(dev.state).toBe("confirmed");
    const sig = buildReclaimSignal("ABCUSDT", "5m", res.m, null, evaluate(res.m, null, cfg), dev, NOW);
    expect(sig.kind).toBe("reclaim");
    expect(sig.invalidation).toBe(98);
    expect(sig.volRatio).toBeCloseTo(3);
    // a reclaim does not suppress an expansion signal on the same contract, a repeat reclaim is dropped
    const list = addSignal([], sig, 7_200_000, 10);
    expect(addSignal(list, { ...sig, id: "again", candleClose: sig.candleClose + BAR }, 7_200_000, 10)).toBe(list);
    const { kind: _k, ...expansion } = sig;
    expect(addSignal(list, { ...expansion, id: "exp" }, 7_200_000, 10)).toHaveLength(2);
  });
});