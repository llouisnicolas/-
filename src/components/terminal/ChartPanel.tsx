import { useEffect, useRef, useState } from "react";
import type { IChartApi, ISeriesApi, UTCTimestamp } from "lightweight-charts";
import { CHART_INTERVALS, errorText, fetchChartKlines, type ChartInterval } from "@/lib/binance/api";
import { fmtPct, fmtPp, fmtPrice, fmtTimeUtc, fmtUsd } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Panel, Signed } from "./cells";
import type { TerminalRow } from "./types";

// The chart library cannot read oklch tokens, so these mirror the theme in hex.
const BG = "#141313";
const GRID = "#262425";
const TEXT = "#a39e99";
const UP = "#3ecf73";
const DOWN = "#f0443e";

export function ChartPanel({ rows, symbol, onSymbol, refreshKey }: { rows: TerminalRow[]; symbol: string; onSymbol: (s: string) => void; refreshKey: number }) {
  const el = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const fitted = useRef("");
  const [ready, setReady] = useState(false);
  const [interval, setIntervalId] = useState<ChartInterval>("15m");
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [bars, setBars] = useState(0);
  const row = rows.find((r) => r.symbol === symbol) ?? null;
  const precision = row?.pricePrecision ?? 2;

  useEffect(() => {
    let dead = false;
    void import("lightweight-charts").then((lc) => {
      if (dead || !el.current) return;
      const chart = lc.createChart(el.current, {
        autoSize: true,
        layout: { background: { color: BG }, textColor: TEXT, fontFamily: "IBM Plex Mono, monospace" },
        grid: { vertLines: { color: GRID }, horzLines: { color: GRID } },
        timeScale: { timeVisible: true, borderColor: GRID },
        rightPriceScale: { borderColor: GRID },
      });
      chartRef.current = chart;
      seriesRef.current = chart.addSeries(lc.CandlestickSeries, { upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN });
      setReady(true);
    });
    return () => {
      dead = true;
      chartRef.current?.remove();
      chartRef.current = null;
      seriesRef.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    if (!ready || !row) return;
    const ctrl = new AbortController();
    fetchChartKlines(symbol, interval, ctrl.signal)
      .then((k) => {
        const series = seriesRef.current;
        if (!series) return;
        series.applyOptions({ priceFormat: { type: "price", precision, minMove: 10 ** -precision } });
        series.setData(k.map((b) => ({ time: (b.openTime / 1000) as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })));
        const key = `${symbol}|${interval}`;
        if (fitted.current !== key) {
          chartRef.current?.timeScale().fitContent();
          fitted.current = key;
        }
        setBars(k.length);
        setLoadedAt(Date.now());
        setError(null);
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setError(errorText(e));
      });
    return () => ctrl.abort();
  }, [ready, row !== null, symbol, interval, precision, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Panel
      title="Chart"
      note={error ? undefined : `${symbol} perpetual · ${bars} candles · loaded ${fmtTimeUtc(loadedAt)} · axis times in UTC`}
      right={
        <div className="flex gap-1">
          {CHART_INTERVALS.map((i) => (
            <button key={i} type="button" aria-pressed={interval === i} onClick={() => setIntervalId(i)} className={cn("rounded-md border px-2 py-1 font-mono text-xs", interval === i ? "border-brand text-brand" : "text-muted-foreground hover:text-foreground")}>
              {i}
            </button>
          ))}
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b p-3 font-mono text-xs">
        <label className="flex items-center gap-2 font-sans">
          <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Contract</span>
          <select value={row ? symbol : ""} onChange={(e) => onSymbol(e.target.value)} className="h-8 rounded-md border bg-background px-2 font-mono text-xs">
            {!row && <option value="">{symbol} (not listed)</option>}
            {[...rows].sort((a, b) => a.symbol.localeCompare(b.symbol)).map((r) => (
              <option key={r.symbol} value={r.symbol}>{r.symbol}</option>
            ))}
          </select>
        </label>
        {row && (
          <>
            <span>Price {fmtPrice(row.lastPrice)}</span>
            <span>24h <Signed value={row.changePct}>{fmtPct(row.changePct)}</Signed></span>
            <span>vs BTC <Signed value={row.relPerf}>{fmtPp(row.relPerf)}</Signed></span>
            <span>24h vol {fmtUsd(row.quoteVolume)}</span>
            <span>Funding <Signed value={row.fundingRate}>{fmtPct(row.fundingRate === null ? null : row.fundingRate * 100, 4)}</Signed></span>
          </>
        )}
      </div>
      {!row && <p className="p-3 text-sm text-warn">{symbol} is not among the trading USDT perpetual contracts Binance lists right now.</p>}
      {error && <p role="alert" className="p-3 text-sm text-down">Candles could not be loaded: {error}</p>}
      <div ref={el} data-testid="chart" className="h-[55vh] min-h-80 w-full" />
    </Panel>
  );
}