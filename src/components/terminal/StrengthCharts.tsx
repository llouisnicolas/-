import { useEffect, useRef } from "react";
import type { IChartApi, UTCTimestamp } from "lightweight-charts";
import type { Kline } from "@/lib/binance/parse";
import type { NormPoint } from "@/lib/binance/strength";

// The chart library cannot read oklch tokens, so these mirror the theme in hex.
const BG = "#141313";
const GRID = "#262425";
const TEXT = "#a39e99";
const UP = "#3ecf73";
const DOWN = "#f0443e";
export const BTC_COLOR = "#e8e4df";
export const LINE_COLORS = ["#3ecf73", "#4aa8ff", "#c77dff", "#ffb84a", "#ff6fa3"] as const;
export const LEVEL_COLORS = { support: "#3ecf73", resistance: "#f0443e", fib: "#ffb84a", stop: "#ff6fa3", target: "#4aa8ff" } as const;

const base = {
  autoSize: true,
  layout: { background: { color: BG }, textColor: TEXT, fontFamily: "IBM Plex Mono, monospace" },
  grid: { vertLines: { color: GRID }, horzLines: { color: GRID } },
  timeScale: { timeVisible: true, borderColor: GRID },
  rightPriceScale: { borderColor: GRID },
};

export interface CompareLine {
  name: string;
  color: string;
  dashed?: boolean;
  points: NormPoint[];
}

/** % change of each contract from the open of the same 4h window. */
export function CompareChart({ lines, testId }: { lines: CompareLine[]; testId: string }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let dead = false;
    let chart: IChartApi | null = null;
    void import("lightweight-charts").then((lc) => {
      if (dead || !el.current) return;
      chart = lc.createChart(el.current, base);
      for (const l of lines) {
        const s = chart.addSeries(lc.LineSeries, {
          color: l.color,
          lineWidth: 2,
          lineStyle: l.dashed ? lc.LineStyle.Dashed : lc.LineStyle.Solid,
          priceLineVisible: false,
          title: l.name,
          priceFormat: { type: "custom", minMove: 0.01, formatter: (v: number) => `${v.toFixed(2)}%` },
        });
        s.setData(l.points.map((p) => ({ time: (p.t / 1000) as UTCTimestamp, value: p.pct })));
      }
      chart.timeScale().fitContent();
    });
    return () => {
      dead = true;
      chart?.remove();
    };
  }, [lines]);
  return <div ref={el} data-testid={testId} className="h-72 w-full" />;
}

export interface Level {
  label: string;
  price: number;
  color: string;
}

/** Closed 15m candles of one contract with its measured and estimated levels. */
export function CoinChart({ candles, levels, precision }: { candles: Kline[]; levels: Level[]; precision: number }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let dead = false;
    let chart: IChartApi | null = null;
    void import("lightweight-charts").then((lc) => {
      if (dead || !el.current) return;
      chart = lc.createChart(el.current, base);
      const s = chart.addSeries(lc.CandlestickSeries, {
        upColor: UP,
        downColor: DOWN,
        borderVisible: false,
        wickUpColor: UP,
        wickDownColor: DOWN,
        priceFormat: { type: "price", precision, minMove: 10 ** -precision },
      });
      s.setData(candles.map((b) => ({ time: (b.openTime / 1000) as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })));
      for (const l of levels) {
        s.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: lc.LineStyle.Dashed, axisLabelVisible: true, title: l.label });
      }
      chart.timeScale().fitContent();
    });
    return () => {
      dead = true;
      chart?.remove();
    };
  }, [candles, levels, precision]);
  return <div ref={el} data-testid="strength-coin-chart" className="h-80 w-full" />;
}