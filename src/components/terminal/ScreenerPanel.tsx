import { useMemo, useState } from "react";
import { AltcoinComparison } from "./AltcoinComparison";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { fmtPct, fmtTimeUtc, fmtUsd } from "@/lib/format";
import { DataTable, type Column } from "./DataTable";
import { marketColumns, NotScanned, Panel, Signed, Unavailable } from "./cells";
import type { TerminalRow } from "./types";

type CvdFilter = "any" | "fut_pos" | "fut_neg" | "spot_pos" | "spot_neg";

interface Filters {
  search: string;
  minVolM: string;
  minRel: string;
  fundingMin: string;
  fundingMax: string;
  minOi: string;
  cvd: CvdFilter;
  scannedOnly: boolean;
}

const EMPTY: Filters = {
  search: "", minVolM: "", minRel: "", fundingMin: "", fundingMax: "", minOi: "", cvd: "any", scannedOnly: false,
};

function parse(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Pure filter so the rules can be tested. */
export function applyFilters(rows: TerminalRow[], f: Filters): TerminalRow[] {
  const q = f.search.trim().toUpperCase();
  const minVol = parse(f.minVolM);
  const minRel = parse(f.minRel);
  const fMin = parse(f.fundingMin);
  const fMax = parse(f.fundingMax);
  const minOi = parse(f.minOi);
  return rows.filter((r) => {
    if (q && !r.symbol.includes(q)) return false;
    if (f.scannedOnly && !r.flow) return false;
    if (minVol !== null && (r.quoteVolume === null || r.quoteVolume < minVol * 1e6)) return false;
    if (minRel !== null && (r.relPerf === null || Math.abs(r.relPerf) < minRel)) return false;
    const fundingPct = r.fundingRate === null ? null : r.fundingRate * 100;
    if (fMin !== null && (fundingPct === null || fundingPct < fMin)) return false;
    if (fMax !== null && (fundingPct === null || fundingPct > fMax)) return false;
    if (minOi !== null) {
      const oi = r.flow?.oi?.pct ?? null;
      if (oi === null || Math.abs(oi) < minOi) return false;
    }
    if (f.cvd !== "any") {
      const v = f.cvd.startsWith("fut") ? (r.flow?.fut?.cvd ?? null) : (r.flow?.spot?.cvd ?? null);
      if (v === null) return false;
      if (f.cvd.endsWith("pos") ? v <= 0 : v >= 0) return false;
    }
    return true;
  });
}

function flowColumns(tf: string): Column<TerminalRow>[] {
  return [
    {
      id: "oiPct",
      header: `OI Δ ${tf}`,
      hint: `Open interest change over ${tf}, % of OI in base-asset units (openInterestHist, newest point vs the point ${tf} earlier)`,
      align: "right",
      sort: (r) => r.flow?.oi?.pct ?? null,
      cell: (r) =>
        !r.flow ? <NotScanned /> : r.flow.oi ? (
          <span title={`${fmtTimeUtc(r.flow.oi.from)} → ${fmtTimeUtc(r.flow.oi.to)}`}>
            <Signed value={r.flow.oi.pct}>{fmtPct(r.flow.oi.pct)}</Signed>
          </span>
        ) : <Unavailable reason={r.flow.oiNote ?? "Unavailable"} />,
    },
    {
      id: "oiUsd",
      header: "OI Δ USDT",
      hint: `Change in open interest notional over ${tf}, USDT (moves with price as well as positions)`,
      align: "right",
      sort: (r) => r.flow?.oi?.deltaValue ?? null,
      cell: (r) =>
        !r.flow ? <NotScanned /> : r.flow.oi ? (
          <Signed value={r.flow.oi.deltaValue}>{fmtUsd(r.flow.oi.deltaValue, true)}</Signed>
        ) : <Unavailable reason={r.flow.oiNote ?? "Unavailable"} />,
    },
    {
      id: "volChg",
      header: `Vol Δ ${tf}`,
      hint: `Futures quote volume of the last ${tf} of closed candles vs the ${tf} before it, %`,
      align: "right",
      sort: (r) => r.flow?.fut?.volChangePct ?? null,
      cell: (r) =>
        !r.flow ? <NotScanned /> : r.flow.fut ? (
          r.flow.fut.volChangePct === null ? <Unavailable reason="Prior window has no complete candle history" /> : (
            <span title={`Window volume ${fmtUsd(r.flow.fut.volume)} USDT`}>
              <Signed value={r.flow.fut.volChangePct}>{fmtPct(r.flow.fut.volChangePct, 1)}</Signed>
            </span>
          )
        ) : <Unavailable reason={r.flow.futNote ?? "Unavailable"} />,
    },
    {
      id: "futCvd",
      header: `Fut CVD ${tf}`,
      hint: `Kline-based futures CVD over ${tf}, USDT: Σ(2 × taker-buy quote volume − quote volume) of closed candles`,
      align: "right",
      sort: (r) => r.flow?.fut?.cvd ?? null,
      cell: (r) =>
        !r.flow ? <NotScanned /> : r.flow.fut ? (
          <Signed value={r.flow.fut.cvd}>{fmtUsd(r.flow.fut.cvd, true)}</Signed>
        ) : <Unavailable reason={r.flow.futNote ?? "Unavailable"} />,
    },
    {
      id: "spotCvd",
      header: `Spot CVD ${tf}`,
      hint: `Kline-based spot CVD over ${tf}, USDT, from the matching Binance spot pair`,
      align: "right",
      sort: (r) => r.flow?.spot?.cvd ?? null,
      cell: (r) =>
        !r.flow ? <NotScanned /> : r.flow.spot ? (
          <span title={`Spot pair ${r.flow.spotSymbol ?? ""}`}>
            <Signed value={r.flow.spot.cvd}>{fmtUsd(r.flow.spot.cvd, true)}</Signed>
          </span>
        ) : <Unavailable reason={r.flow.spotNote ?? "Unavailable"} />,
    },
  ];
}

const PAGE = 100;

function NumField({ id, label, value, onChange, placeholder }: { id: string; label: string; value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</Label>
      <Input id={id} inputMode="decimal" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="h-8 font-mono text-xs" />
    </div>
  );
}

export function ScreenerPanel({ rows, tf, flowReady, onSelect }: { rows: TerminalRow[]; tf: string; flowReady: boolean; onSelect: (symbol: string) => void }) {
  const [f, setF] = useState<Filters>(EMPTY);
  const [showAll, setShowAll] = useState(false);
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setF((p) => ({ ...p, [k]: v }));

  const columns = useMemo(() => [...marketColumns, ...flowColumns(tf)], [tf]);
  const filtered = useMemo(() => applyFilters(rows, f), [rows, f]);
  const shown = showAll ? filtered : filtered.slice(0, PAGE);

  return (
    <Panel
      title="Screener"
      note={`${filtered.length} of ${rows.length} contracts · OI, volume and CVD columns cover the top 60 by 24h volume${flowReady ? "" : " (not loaded yet)"}`}
    >
      <div className="grid grid-cols-2 gap-2 border-b p-3 sm:grid-cols-4 xl:grid-cols-8">
        <div className="col-span-2 space-y-1 sm:col-span-1">
          <Label htmlFor="f-search" className="text-[11px] uppercase tracking-wide text-muted-foreground">Search</Label>
          <Input id="f-search" value={f.search} placeholder="BTC, SOL…" onChange={(e) => set("search", e.target.value)} className="h-8 font-mono text-xs" />
        </div>
        <NumField id="f-vol" label="Min 24h vol (M USDT)" value={f.minVolM} placeholder="e.g. 50" onChange={(v) => set("minVolM", v)} />
        <NumField id="f-rel" label="Min |vs BTC| (pp)" value={f.minRel} placeholder="e.g. 3" onChange={(v) => set("minRel", v)} />
        <NumField id="f-fmin" label="Funding ≥ (%)" value={f.fundingMin} placeholder="e.g. 0.01" onChange={(v) => set("fundingMin", v)} />
        <NumField id="f-fmax" label="Funding ≤ (%)" value={f.fundingMax} placeholder="e.g. 0" onChange={(v) => set("fundingMax", v)} />
        <NumField id="f-oi" label={`Min |OI Δ ${tf}| (%)`} value={f.minOi} placeholder="e.g. 1" onChange={(v) => set("minOi", v)} />
        <div className="space-y-1">
          <Label htmlFor="f-cvd" className="text-[11px] uppercase tracking-wide text-muted-foreground">CVD {tf}</Label>
          <Select value={f.cvd} onValueChange={(v) => set("cvd", v as CvdFilter)}>
            <SelectTrigger id="f-cvd" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Any</SelectItem>
              <SelectItem value="fut_pos">Futures positive</SelectItem>
              <SelectItem value="fut_neg">Futures negative</SelectItem>
              <SelectItem value="spot_pos">Spot positive</SelectItem>
              <SelectItem value="spot_neg">Spot negative</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-end justify-between gap-2">
          <div className="flex items-center gap-2 pb-1.5">
            <Switch id="f-scanned" checked={f.scannedOnly} onCheckedChange={(v) => set("scannedOnly", v)} />
            <Label htmlFor="f-scanned" className="text-xs">Top 60 only</Label>
          </div>
          <Button variant="outline" size="sm" className="h-8" onClick={() => setF(EMPTY)}>Reset</Button>
        </div>
      </div>
      <AltcoinComparison rows={filtered} tf={tf} onSelect={onSelect} />
      <DataTable
        label="Screener"
        rows={shown}
        columns={columns}
        rowKey={(r) => r.symbol}
        onRowClick={(r) => onSelect(r.symbol)}
        empty="No contract matches these filters."
        className="max-h-[70vh]"
      />
      <footer className="flex flex-wrap items-center gap-3 border-t px-3 py-2 text-xs text-muted-foreground">
        <span>— not scanned (outside top 60) · N/A unavailable, hover or long-press for the reason · CVD is kline-based, not tick-level</span>
        {filtered.length > PAGE && (
          <Button variant="ghost" size="sm" className="ml-auto h-7 text-xs" onClick={() => setShowAll((v) => !v)}>
            {showAll ? `Show first ${PAGE}` : `Show all ${filtered.length}`}
          </Button>
        )}
      </footer>
    </Panel>
  );
}