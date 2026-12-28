import { useEffect, useMemo, useState } from "react";
import { errorText, fetchFlow, type FlowRow } from "@/lib/binance/api";
import { timeframeById, type TimeframeId } from "@/lib/binance/calc";
import { findCoinMatches, normalizeCoinQuery } from "@/lib/binance/activitySearch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { classifyActivity, type Activity } from "@/lib/binance/calc";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DataTable, type Column } from "./DataTable";
import { Panel, Signed, Unavailable } from "./cells";
import type { TerminalRow } from "./types";

const READING: Record<Activity, { label: string; cls: string }> = {
  long_build: { label: "Price ↑ · OI ↑ — possible long build-up", cls: "text-up" },
  short_cover: { label: "Price ↑ · OI ↓ — possible short covering", cls: "text-warn" },
  short_build: { label: "Price ↓ · OI ↑ — possible short build-up", cls: "text-down" },
  long_unwind: { label: "Price ↓ · OI ↓ — possible long unwinding", cls: "text-warn" },
  flat: { label: "Below thresholds", cls: "text-muted-foreground" },
};

type Row = TerminalRow & { activity: Activity | null };

export function ActivityPanel({ rows, tf, flowReady, onSelect }: { rows: TerminalRow[]; tf: TimeframeId; flowReady: boolean; onSelect: (s: string) => void }) {
  const [minPrice, setMinPrice] = useState("0.3");
  const [minOi, setMinOi] = useState("0.5");
  const [hideFlat, setHideFlat] = useState(true);
  const [query, setQuery] = useState("");
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [extra, setExtra] = useState<{ symbol: string; tf: TimeframeId; status: "loading" | "ready" | "error"; flow: FlowRow | null; message: string | null } | null>(null);

  const normalized = normalizeCoinQuery(query);
  const matches = useMemo(() => findCoinMatches(rows, query, 12), [rows, query]);
  const exact = rows.some((r) => r.symbol === normalized) ? normalized : null;
  const activeSymbol = selectedSymbol ?? exact;
  const insideTop60 = activeSymbol !== null && rows.slice(0, 60).some((r) => r.symbol === activeSymbol);
  const outsideTop60 = activeSymbol !== null && !insideTop60;

  // Fetch only the chosen valid symbol, not on every keystroke or for all search suggestions.
  // Abort stale requests when the symbol, tab or timeframe changes.
  useEffect(() => {
    if (!outsideTop60 || !activeSymbol) return;
    const controller = new AbortController();
    setExtra({ symbol: activeSymbol, tf, status: "loading", flow: null, message: null });
    void fetchFlow([activeSymbol], timeframeById(tf), controller.signal, () => {})
      .then((snap) => {
        if (controller.signal.aborted) return;
        setExtra({
          symbol: activeSymbol,
          tf,
          status: "ready",
          flow: snap.bySymbol[activeSymbol] ?? null,
          message: snap.failedRequests > 0 ? "Some Binance metrics are unavailable; see N/A cells." : null,
        });
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        setExtra({ symbol: activeSymbol, tf, status: "error", flow: null, message: errorText(e) });
      });
    return () => controller.abort();
  }, [activeSymbol, outsideTop60, tf]);

  const currentExtra = extra?.symbol === activeSymbol && extra.tf === tf ? extra : null;

  const data = useMemo<Row[]>(() => {
    const p = Number(minPrice);
    const o = Number(minOi);
    const mp = Number.isFinite(p) && p >= 0 ? p : 0;
    const mo = Number.isFinite(o) && o >= 0 ? o : 0;
    return rows
      .map((r) => ({
        ...r,
        flow: r.flow ?? (currentExtra?.status === "ready" && r.symbol === activeSymbol ? currentExtra.flow : null),
      }))
      .filter((r) => r.flow && (!normalized || (activeSymbol ? r.symbol === activeSymbol : r.symbol.includes(normalized))))
      .map((r) => ({ ...r, activity: classifyActivity(r.flow?.fut?.pricePct ?? null, r.flow?.oi?.pct ?? null, mp, mo) }))
      .filter((r) => normalized !== "" || !hideFlat || r.activity !== "flat")
      .sort((a, b) => Math.abs(b.flow?.oi?.pct ?? -1) - Math.abs(a.flow?.oi?.pct ?? -1));
  }, [rows, minPrice, minOi, hideFlat, normalized, activeSymbol, currentExtra]);

  const columns = useMemo<Column<Row>[]>(
    () => [
      { id: "symbol", header: "Contract", sort: (r) => r.symbol, cell: (r) => <span className="font-semibold">{r.symbol}</span> },
      { id: "price", header: "Price", align: "right", sort: (r) => r.lastPrice, cell: (r) => fmtPrice(r.lastPrice) },
      {
        id: "pp",
        header: `Price Δ ${tf}`,
        hint: `Futures price change over the last ${tf} of closed candles, %`,
        align: "right",
        sort: (r) => r.flow?.fut?.pricePct ?? null,
        cell: (r) => {
          const v = r.flow?.fut?.pricePct ?? null;
          return v === null ? <Unavailable reason={r.flow?.futNote ?? "Unavailable"} /> : <Signed value={v}>{fmtPct(v)}</Signed>;
        },
      },
      {
        id: "oi",
        header: `OI Δ ${tf}`,
        hint: `Open interest change over ${tf}, % of OI in base-asset units`,
        align: "right",
        sort: (r) => r.flow?.oi?.pct ?? null,
        cell: (r) => (r.flow?.oi ? <Signed value={r.flow.oi.pct}>{fmtPct(r.flow.oi.pct)}</Signed> : <Unavailable reason={r.flow?.oiNote ?? "Unavailable"} />),
      },
      {
        id: "oiusd",
        header: "OI Δ USDT",
        align: "right",
        sort: (r) => r.flow?.oi?.deltaValue ?? null,
        cell: (r) => (r.flow?.oi ? <Signed value={r.flow.oi.deltaValue}>{fmtUsd(r.flow.oi.deltaValue, true)}</Signed> : <Unavailable reason={r.flow?.oiNote ?? "Unavailable"} />),
      },
      {
        id: "read",
        header: "Heuristic reading",
        sort: (r) => r.activity,
        cell: (r) => (r.activity ? <span className={cn(READING[r.activity].cls)}>{READING[r.activity].label}</span> : <Unavailable reason="Price or OI change unavailable" />),
      },
    ],
    [tf],
  );

  return (
    <Panel title="Position activity watch" note={`${data.length} contracts · top 60 by 24h volume + on-demand selected coin · ${tf} window${flowReady ? "" : " (not loaded yet)"}`}>
      <p className="border-b px-3 py-2 text-xs text-warn">
        Heuristic only: these labels combine the direction of price and of open interest. They are not Binance data on who opened or closed long or short positions.
      </p>
      <div className="space-y-2 border-b p-3">
        <Label htmlFor="activity-coin-search" className="text-[11px] uppercase tracking-wide text-muted-foreground">Search coin / USDT perpetual contract</Label>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Input
            id="activity-coin-search"
            type="search"
            value={query}
            placeholder="Type BTC, ETH or CETUSUSDT"
            autoComplete="off"
            onChange={(e) => { setQuery(e.target.value); setSelectedSymbol(null); }}
            className="h-9 min-w-0 flex-1 font-mono text-xs"
          />
          {query && <button type="button" className="rounded-md border px-3 text-xs" onClick={() => { setQuery(""); setSelectedSymbol(null); }} aria-label="Clear coin search">Clear</button>}
        </div>
        {normalized && matches.length > 0 && (
          <div className="flex flex-wrap gap-1" aria-label="Matching Binance contracts">
            {matches.map((r) => (
              <button
                key={r.symbol}
                type="button"
                aria-pressed={activeSymbol === r.symbol}
                onClick={() => { setSelectedSymbol(r.symbol); setQuery(r.symbol); }}
                className={cn("rounded border px-2 py-1 font-mono text-xs", activeSymbol === r.symbol ? "border-brand text-brand" : "text-muted-foreground")}
              >
                {r.symbol}
              </button>
            ))}
          </div>
        )}
        {normalized && matches.length === 0 && <p role="status" className="text-xs text-warn">No matching Binance USDT perpetual contract. Check the symbol.</p>}
        {outsideTop60 && (
          <p role="status" className="text-xs text-muted-foreground">
            {currentExtra?.status === "loading" ? "Loading on-demand price and OI data from Binance…" :
             currentExtra?.status === "error" ? "Binance scan failed: " + currentExtra.message :
             currentExtra?.status === "ready" ? "On-demand scan outside the top 60. " + (currentExtra.message ?? "Data loaded.") :
             "Preparing on-demand Binance scan…"}
          </p>
        )}
        {activeSymbol && insideTop60 && !rows.find((r) => r.symbol === activeSymbol)?.flow && <p role="status" className="text-xs text-muted-foreground">Waiting for the top-60 OI and candle scan…</p>}
        {normalized && <p className="text-xs text-muted-foreground">Search overrides the Hide below thresholds filter so the requested coin remains visible. Select a matching symbol, then tap its table row for the chart.</p>}
      </div>
      <div className="flex flex-wrap items-end gap-3 border-b p-3">
        <div className="space-y-1">
          <Label htmlFor="a-price" className="text-[11px] uppercase tracking-wide text-muted-foreground">Min |price Δ| (%)</Label>
          <Input id="a-price" inputMode="decimal" value={minPrice} onChange={(e) => setMinPrice(e.target.value)} className="h-8 w-28 font-mono text-xs" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="a-oi" className="text-[11px] uppercase tracking-wide text-muted-foreground">Min |OI Δ| (%)</Label>
          <Input id="a-oi" inputMode="decimal" value={minOi} onChange={(e) => setMinOi(e.target.value)} className="h-8 w-28 font-mono text-xs" />
        </div>
        <label className="flex items-center gap-2 pb-1.5 text-xs">
          <input type="checkbox" checked={hideFlat} onChange={(e) => setHideFlat(e.target.checked)} className="accent-primary" />
          Hide moves below thresholds
        </label>
      </div>
      <DataTable label="Position activity watch" rows={data} columns={columns} rowKey={(r) => r.symbol} onRowClick={(r) => onSelect(r.symbol)} empty={flowReady ? "No contract passes these thresholds." : "Open interest and candle data are still loading."} className="max-h-[70vh]" />
    </Panel>
  );
}