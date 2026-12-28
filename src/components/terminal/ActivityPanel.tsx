import { useMemo, useState } from "react";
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

export function ActivityPanel({ rows, tf, flowReady, onSelect }: { rows: TerminalRow[]; tf: string; flowReady: boolean; onSelect: (s: string) => void }) {
  const [minPrice, setMinPrice] = useState("0.3");
  const [minOi, setMinOi] = useState("0.5");
  const [hideFlat, setHideFlat] = useState(true);

  const data = useMemo<Row[]>(() => {
    const p = Number(minPrice);
    const o = Number(minOi);
    const mp = Number.isFinite(p) && p >= 0 ? p : 0;
    const mo = Number.isFinite(o) && o >= 0 ? o : 0;
    return rows
      .filter((r) => r.flow)
      .map((r) => ({ ...r, activity: classifyActivity(r.flow?.fut?.pricePct ?? null, r.flow?.oi?.pct ?? null, mp, mo) }))
      .filter((r) => !hideFlat || r.activity !== "flat")
      .sort((a, b) => Math.abs(b.flow?.oi?.pct ?? -1) - Math.abs(a.flow?.oi?.pct ?? -1));
  }, [rows, minPrice, minOi, hideFlat]);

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
    <Panel title="Position activity watch" note={`${data.length} contracts · top 60 by 24h volume · ${tf} window${flowReady ? "" : " (not loaded yet)"}`}>
      <p className="border-b px-3 py-2 text-xs text-warn">
        Heuristic only: these labels combine the direction of price and of open interest. They are not Binance data on who opened or closed long or short positions.
      </p>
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