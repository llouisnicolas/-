import { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { evaluateDeviation, RANGE_BARS, SWEEP_BARS, type DeviationEval, type DeviationState } from "@/lib/binance/radar";
import { useNow } from "@/lib/clock";
import { fmtAge, fmtPct, fmtPrice, NA } from "@/lib/format";
import { DataTable, type Column } from "./DataTable";
import { Panel, Unavailable } from "./cells";
import type { Radar, RadarEntry } from "./useRadar";

const STATE: Record<DeviationState, { label: string; cls: string; rank: number }> = {
  confirmed: { label: "Reclaim, volume confirmed", cls: "text-up", rank: 4 },
  unconfirmed: { label: "Reclaim, volume not confirmed", cls: "text-warn", rank: 3 },
  swept: { label: "Swept, not reclaimed", cls: "text-down", rank: 2 },
  none: { label: "No sweep", cls: "text-muted-foreground", rank: 1 },
  insufficient: { label: "Insufficient data", cls: "text-muted-foreground", rank: 0 },
};

type Row = { e: RadarEntry; d: DeviationEval };

function Age({ at }: { at: number }) {
  const now = useNow();
  return <span className="text-muted-foreground">{now === 0 ? "—" : fmtAge(now - at)}</span>;
}

/** Deviation / reclaim watch: a sweep of the recent range low that closed back above it, with relative volume. */
export function ReclaimPanel({ radar, auto, onSelect }: { radar: Radar; auto: boolean; onSelect: (s: string) => void }) {
  const [showAll, setShowAll] = useState(false);
  const [minVol, setMinVol] = useState(String(radar.cfg.minReclaimVol));
  const win = radar.winId;
  const min = radar.cfg.minReclaimVol;

  const all = useMemo<Row[]>(
    () =>
      Object.values(radar.entries)
        .map((e) => ({ e, d: evaluateDeviation(e.m?.dev ?? null, min) }))
        .sort((a, b) => STATE[b.d.state].rank - STATE[a.d.state].rank || (b.e.m?.dev?.sweep?.volumeRatio ?? 0) - (a.e.m?.dev?.sweep?.volumeRatio ?? 0)),
    [radar.entries, min],
  );
  const rows = useMemo(() => (showAll ? all : all.filter((r) => STATE[r.d.state].rank >= 2)), [all, showAll]);
  const confirmed = all.filter((r) => r.d.state === "confirmed").length;

  const columns = useMemo<Column<Row>[]>(() => {
    const none = (r: Row) => <Unavailable reason={r.e.note ?? r.d.reasons[0] ?? "Unavailable"} />;
    return [
      { id: "symbol", header: "Contract", sort: (r) => r.e.symbol, cell: (r) => <span className="font-semibold">{r.e.symbol}</span> },
      {
        id: "state",
        header: "Signal status",
        hint: "What the closed candles did. Not a forecast.",
        sort: (r) => STATE[r.d.state].rank,
        cell: (r) => <span className={STATE[r.d.state].cls}>{STATE[r.d.state].label}</span>,
      },
      {
        id: "vol",
        header: "Volume ratio",
        hint: `Highest ${win} candle volume from the sweep to the last closed candle ÷ average volume of the ${RANGE_BARS} range candles. Confirmed at ${min}× or more.`,
        align: "right",
        sort: (r) => r.e.m?.dev?.sweep?.volumeRatio ?? null,
        cell: (r) => {
          const s = r.e.m?.dev?.sweep;
          if (!s) return none(r);
          if (s.volumeRatio === null) return <Unavailable reason="Range volume is zero" />;
          return <span className={s.volumeRatio >= min ? "font-semibold text-up" : "text-muted-foreground"}>{s.volumeRatio.toFixed(2)}×</span>;
        },
      },
      {
        id: "range",
        header: "Range low",
        hint: `Lowest price of the ${RANGE_BARS} closed ${win} candles before the last ${SWEEP_BARS}`,
        align: "right",
        sort: (r) => r.e.m?.dev?.rangeLow ?? null,
        cell: (r) => (r.e.m?.dev ? fmtPrice(r.e.m.dev.rangeLow) : none(r)),
      },
      {
        id: "depth",
        header: "Sweep depth",
        hint: "How far price traded under the range low, % of the range low",
        align: "right",
        sort: (r) => r.e.m?.dev?.sweep?.depthPct ?? null,
        cell: (r) => (r.e.m?.dev?.sweep ? fmtPct(-r.e.m.dev.sweep.depthPct) : none(r)),
      },
      {
        id: "close",
        header: "Last close",
        hint: `Close of the last closed ${win} candle, and its distance from the range low`,
        align: "right",
        sort: (r) => r.e.m?.dev?.price ?? null,
        cell: (r) => {
          const d = r.e.m?.dev;
          if (!d) return none(r);
          return (
            <span>
              {fmtPrice(d.price)}
              <span className="ml-1.5 text-muted-foreground">{fmtPct((d.price / d.rangeLow - 1) * 100)}</span>
            </span>
          );
        },
      },
      {
        id: "inv",
        header: "Invalidation",
        hint: `The low of the sweep. A closed ${win} candle below this price cancels the setup. The second number is how far the last close is above it.`,
        align: "right",
        sort: (r) => r.d.invalidationDistPct,
        cell: (r) =>
          r.d.invalidation === null ? (
            none(r)
          ) : (
            <span>
              <span className="font-semibold">{fmtPrice(r.d.invalidation)}</span>
              <span className="ml-1.5 text-muted-foreground">{r.d.invalidationDistPct === null ? NA : fmtPct(r.d.invalidationDistPct)}</span>
            </span>
          ),
      },
      { id: "age", header: "Scanned", align: "right", sort: (r) => r.e.scannedAt, cell: (r) => <Age at={r.e.scannedAt} /> },
      { id: "why", header: "What was measured", cell: (r) => <span className="font-sans text-[11px] text-muted-foreground">{r.d.reasons.join(" · ")}</span> },
    ];
  }, [win, min]);

  return (
    <Panel title="Deviation / reclaim watch" note={`V2 beta · ${confirmed} confirmed · ${rows.length} shown · ${win} candles · closed candles only`}>
      <p className="border-b px-3 py-2 text-xs text-warn">
        Timeframe: {win} per candle. Range baseline: {RANGE_BARS} closed candles ({RANGE_BARS * (win === "5m" ? 5 : win === "15m" ? 15 : 30)} minutes).
        Sweep window: last {SWEEP_BARS} closed candles ({SWEEP_BARS * (win === "5m" ? 5 : win === "15m" ? 15 : 30)} minutes).
        Reclaim requires the last closed candle above the range low; volume confirmation requires at least {min}× baseline.
        The status is not a backtested probability of a price rise or future deviation.
      </p>
      <div className="flex flex-wrap items-end gap-3 border-b p-3">
        <div className="space-y-1">
          <Label htmlFor="r-reclaim-vol" className="text-[11px] uppercase tracking-wide text-muted-foreground">Min volume ratio (×)</Label>
          <Input
            id="r-reclaim-vol"
            inputMode="decimal"
            value={minVol}
            onChange={(e) => {
              setMinVol(e.target.value);
              const v = Number(e.target.value);
              if (e.target.value.trim() !== "" && Number.isFinite(v) && v >= 0) radar.setCfg((c) => ({ ...c, minReclaimVol: v }));
            }}
            className="h-8 w-24 font-mono text-xs"
          />
        </div>
        <label className="flex items-center gap-2 pb-1.5 text-xs">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="accent-primary" />
          Show contracts without a sweep
        </label>
      </div>
      <details className="border-b px-3 py-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer text-foreground">How the deviation / reclaim status is built</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Range low: the lowest price of the {RANGE_BARS} closed {win} candles before the last {SWEEP_BARS}. The forming candle is never used.</li>
          <li>Sweep: one of the last {SWEEP_BARS} closed candles traded under that range low.</li>
          <li>Reclaim: the last closed candle closed back above the range low.</li>
          <li>Volume ratio: the busiest candle from the sweep to the last closed candle ÷ the average volume of the {RANGE_BARS} range candles.</li>
          <li>Reclaim, volume confirmed: sweep, reclaim and a volume ratio at or above your minimum ({min}×). Saved to the signal history below.</li>
          <li>Reclaim, volume not confirmed: sweep and reclaim, but the volume ratio is below your minimum or unavailable.</li>
          <li>Swept, not reclaimed: price is still at or under the range low.</li>
          <li>Invalidation: the lowest price of the sweep. A closed candle below it means the reclaim failed.</li>
          <li>A contract leaves this list once the sweep is more than {SWEEP_BARS} closed candles old.</li>
        </ul>
      </details>
      <DataTable
        label="Deviation / reclaim watch"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.e.symbol}
        onRowClick={(r) => onSelect(r.e.symbol)}
        empty={all.length === 0 ? (auto ? "Scanning… no contract has been read yet." : "Scan paused. Turn auto-refresh on to scan.") : "No scanned contract has swept its range low in the last closed candles."}
        className="max-h-[50vh]"
      />
    </Panel>
  );
}