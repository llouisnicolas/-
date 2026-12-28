import { useMemo, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BASELINE_BARS, EXPANDED_MULT, evaluate, HORIZONS, RADAR_WINDOWS, signalKind, signalsToCsv, type RadarEval, type RadarStatus, type Signal } from "@/lib/binance/radar";
import { useNow } from "@/lib/clock";
import { fmtAge, fmtDateTimeUtc, fmtPct, fmtPrice, NA } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DataTable, type Column } from "./DataTable";
import { Panel, Signed, Unavailable } from "./cells";
import { ReclaimPanel } from "./ReclaimPanel";
import { MAX_SIGNALS, RADAR_BATCH, RADAR_MAX_DEEP, RADAR_TICK_MS, SIGNAL_COOLDOWN_MS, type Radar, type RadarEntry } from "./useRadar";

const FLAG: Record<RadarStatus, { label: string; cls: string; rank: number }> = {
  bullish: { label: "Possible bullish expansion", cls: "text-up", rank: 3 },
  bearish: { label: "Possible bearish expansion", cls: "text-down", rank: 3 },
  expanded: { label: "Already expanded", cls: "text-warn", rank: 2 },
  quiet: { label: "Below thresholds", cls: "text-muted-foreground", rank: 1 },
};

type Row = { e: RadarEntry; ev: RadarEval | null };

function Age({ at }: { at: number }) {
  const now = useNow();
  return <span className="text-muted-foreground">{now === 0 ? "—" : fmtAge(now - at)}</span>;
}

function Coverage({ radar, total, auto, rows }: { radar: Radar; total: number; auto: boolean; rows: Row[] }) {
  const now = useNow();
  const withData = rows.filter((r) => r.e.m).length;
  const deep = rows.filter((r) => r.e.deepFor !== null).length;
  const oldest = rows.reduce((t, r) => Math.min(t, r.e.scannedAt), Number.POSITIVE_INFINITY);
  const w = radarWindowMs(radar.winId);
  const stale = now === 0 ? 0 : rows.filter((r) => now - r.e.scannedAt > Math.max(w, 180_000)).length;
  return (
    <div className="space-y-1 border-b px-3 py-2 font-mono text-[11px] text-muted-foreground">
      <p>
        <span className={cn(rows.length < total ? "text-warn" : "text-foreground")}>
          Coverage: {rows.length} of {total} listed crypto USDT perpetuals scanned
        </span>{" "}
        · {withData} with usable candles · {rows.length - withData} missing · {stale} older than {Math.round(Math.max(w, 180_000) / 60_000)} min · OI and spot
        checked for {deep} anomalies only
      </p>
      <p>
        {auto ? `Scanning ${RADAR_BATCH} contracts every ${RADAR_TICK_MS / 1000}s while this tab is visible` : "Scan paused: auto-refresh is off"} ·{" "}
        {radar.pass.completed === 0
          ? "first full pass not finished yet"
          : `full passes: ${radar.pass.completed}, last took ${Math.round((radar.pass.lastMs ?? 0) / 1000)}s${now !== 0 && radar.pass.lastAt ? `, finished ${fmtAge(now - radar.pass.lastAt)}` : ""}`}
        {rows.length > 0 && now !== 0 ? ` · oldest result ${fmtAge(now - oldest)}` : ""}
      </p>
      {radar.scanNote && <p className="text-warn">{radar.scanNote}</p>}
    </div>
  );
}

function radarWindowMs(id: string): number {
  return RADAR_WINDOWS.find((x) => x.id === id)?.ms ?? 300_000;
}

function downloadCsv(list: Signal[]) {
  const blob = new Blob([signalsToCsv(list)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pnz-radar-signals-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const num = (s: string, fallback: number) => {
  const v = Number(s);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};

export function RadarPanel({ radar, total, auto, onSelect }: { radar: Radar; total: number; auto: boolean; onSelect: (s: string) => void }) {
  const [showAll, setShowAll] = useState(false);
  const [minRvol, setMinRvol] = useState(String(radar.cfg.minRvol));
  const [minScore, setMinScore] = useState(String(radar.cfg.minScore));
  const win = radar.winId;

  const all = useMemo<Row[]>(
    () =>
      Object.values(radar.entries)
        .map((e) => ({ e, ev: e.m ? evaluate(e.m, e.deep, radar.cfg) : null }))
        .sort((a, b) => (b.ev ? FLAG[b.ev.status].rank * 1000 + b.ev.score : -1) - (a.ev ? FLAG[a.ev.status].rank * 1000 + a.ev.score : -1)),
    [radar.entries, radar.cfg],
  );
  const rows = useMemo(() => (showAll ? all : all.filter((r) => r.ev && r.ev.status !== "quiet")), [all, showAll]);

  const columns = useMemo<Column<Row>[]>(() => {
    const na = (r: Row) => <Unavailable reason={r.e.note ?? "Unavailable"} />;
    return [
      { id: "symbol", header: "Contract", sort: (r) => r.e.symbol, cell: (r) => <span className="font-semibold">{r.e.symbol}</span> },
      {
        id: "flag",
        header: "Flag",
        hint: "Heuristic flag, not a prediction",
        sort: (r) => (r.ev ? FLAG[r.ev.status].rank : null),
        cell: (r) => (r.ev ? <span className={FLAG[r.ev.status].cls}>{FLAG[r.ev.status].label}</span> : <span title={r.e.note ?? ""} className="cursor-help text-muted-foreground underline decoration-dotted">Insufficient data</span>),
      },
      {
        id: "score",
        header: "Score",
        hint: "0–100 heuristic score: sum of the listed parts. Not a probability.",
        align: "right",
        sort: (r) => r.ev?.score ?? null,
        cell: (r) => (r.ev ? <span title={r.ev.parts.map((p) => `${p.id} ${Math.round(p.points)}/${p.max}`).join(" · ")} className="cursor-help font-semibold text-brand">{r.ev.score}</span> : na(r)),
      },
      {
        id: "rvol",
        header: "RVOL",
        hint: `Volume of the last CLOSED ${win} candle ÷ average of the ${BASELINE_BARS} closed ${win} candles before it (the forming candle is excluded)`,
        align: "right",
        sort: (r) => r.e.m?.rvol ?? null,
        cell: (r) => (r.e.m ? (r.e.m.rvol === null ? <Unavailable reason="Baseline volume is zero" /> : `${r.e.m.rvol.toFixed(2)}×`) : na(r)),
      },
      {
        id: "accel",
        header: "Vol accel",
        hint: `Volume growth of the last closed ${win} candle vs the one before, minus the same growth one candle earlier, in percentage points`,
        align: "right",
        sort: (r) => r.e.m?.volAccelPp ?? null,
        cell: (r) => {
          const v = r.e.m?.volAccelPp ?? null;
          return r.e.m ? (v === null ? <Unavailable reason="A prior candle had zero volume" /> : <Signed value={v}>{`${v > 0 ? "+" : ""}${v.toFixed(0)} pp`}</Signed>) : na(r);
        },
      },
      {
        id: "move",
        header: `Move ${win}`,
        hint: `Open→close change of the last closed ${win} candle`,
        align: "right",
        sort: (r) => r.e.m?.movePct ?? null,
        cell: (r) => (r.e.m ? <Signed value={r.e.m.movePct}>{fmtPct(r.e.m.movePct)}</Signed> : na(r)),
      },
      {
        id: "move3",
        header: "3-candle",
        hint: `Change across the last 3 closed ${win} candles, and how many average candle ranges that is (${EXPANDED_MULT}× or more = already expanded)`,
        align: "right",
        sort: (r) => r.e.m?.move3Pct ?? null,
        cell: (r) =>
          r.e.m ? (
            <span>
              <Signed value={r.e.m.move3Pct}>{fmtPct(r.e.m.move3Pct)}</Signed>
              <span className="ml-1.5 text-muted-foreground">{r.e.m.moveMult === null ? NA : `${r.e.m.moveMult.toFixed(1)}×`}</span>
            </span>
          ) : na(r),
      },
      {
        id: "comp",
        header: "Compression",
        hint: "Average candle range of the 5 candles before the last closed one ÷ the 15 before those. Below 1 means price was tightening.",
        align: "right",
        sort: (r) => r.e.m?.compression ?? null,
        cell: (r) => (r.e.m ? (r.e.m.compression === null ? <Unavailable reason="Baseline range is zero" /> : `${r.e.m.compression.toFixed(2)}×`) : na(r)),
      },
      {
        id: "cvd",
        header: "Fut CVD",
        hint: "Kline-based futures CVD of the last closed candle (2·taker-buy quote volume − quote volume) as a share of its volume",
        align: "right",
        sort: (r) => r.e.m?.cvdShare ?? null,
        cell: (r) => {
          const v = r.e.m?.cvdShare ?? null;
          return r.e.m ? (v === null ? <Unavailable reason="No volume" /> : <Signed value={v}>{fmtPct(v * 100, 1)}</Signed>) : na(r);
        },
      },
      {
        id: "spot",
        header: "Spot CVD",
        hint: "Same measure on the Binance spot pair for the same candle. Requested for anomalies only.",
        align: "right",
        sort: (r) => r.e.deep?.spotCvdShare ?? null,
        cell: (r) => {
          const v = r.e.deep?.spotCvdShare ?? null;
          return v === null ? <Unavailable reason={r.e.deep?.spotNote ?? "Not requested: only anomalies get spot data"} /> : <Signed value={v}>{fmtPct(v * 100, 1)}</Signed>;
        },
      },
      {
        id: "oi",
        header: `OI Δ ${win}`,
        hint: `Open interest change over the latest ${win} OI period, % of base-asset units. Requested for anomalies only.`,
        align: "right",
        sort: (r) => r.e.deep?.oi?.pct ?? null,
        cell: (r) => (r.e.deep?.oi ? <Signed value={r.e.deep.oi.pct}>{fmtPct(r.e.deep.oi.pct)}</Signed> : <Unavailable reason={r.e.deep?.oiNote ?? "Not requested: only anomalies get OI data"} />),
      },
      {
        id: "oiacc",
        header: "OI accel",
        hint: `Latest ${win} OI % change minus the ${win} OI % change before it, in percentage points`,
        align: "right",
        sort: (r) => r.e.deep?.oi?.accelPp ?? null,
        cell: (r) => {
          const o = r.e.deep?.oi;
          return o ? <Signed value={o.accelPp}>{`${o.accelPp > 0 ? "+" : ""}${o.accelPp.toFixed(2)} pp`}</Signed> : <Unavailable reason={r.e.deep?.oiNote ?? "Not requested: only anomalies get OI data"} />;
        },
      },
      { id: "age", header: "Scanned", align: "right", sort: (r) => r.e.scannedAt, cell: (r) => <Age at={r.e.scannedAt} /> },
      {
        id: "why",
        header: "Trigger reasons",
        cell: (r) => <span className="font-sans text-[11px] text-muted-foreground">{r.ev ? r.ev.reasons.join(" · ") : (r.e.note ?? NA)}</span>,
      },
    ];
  }, [win]);

  const sigColumns = useMemo<Column<Signal>[]>(
    () => [
      { id: "t", header: "First seen", hint: "When this browser first detected it (UTC)", sort: (s) => s.detectedAt, cell: (s) => fmtDateTimeUtc(s.detectedAt) },
      { id: "symbol", header: "Contract", sort: (s) => s.symbol, cell: (s) => <span className="font-semibold">{s.symbol}</span> },
      { id: "win", header: "Window", sort: (s) => s.window, cell: (s) => s.window },
      {
        id: "kind",
        header: "Type",
        hint: "Expansion: unusual volume flag. Reclaim: swept the range low and closed back above it with volume.",
        sort: (s) => signalKind(s),
        cell: (s) => (signalKind(s) === "reclaim" ? "Reclaim" : "Expansion"),
      },
      { id: "dir", header: "Direction", sort: (s) => s.direction, cell: (s) => <span className={s.direction === "bullish" ? "text-up" : "text-down"}>{s.direction === "bullish" ? "Bullish" : "Bearish"}</span> },
      { id: "price", header: "Price", hint: "Close of the trigger candle", align: "right", sort: (s) => s.price, cell: (s) => fmtPrice(s.price) },
      { id: "score", header: "Score", align: "right", sort: (s) => s.score, cell: (s) => s.score },
      { id: "rvol", header: "RVOL", align: "right", sort: (s) => s.rvol, cell: (s) => (s.rvol === null ? NA : `${s.rvol.toFixed(2)}×`) },
      {
        id: "volratio",
        header: "Vol ratio",
        hint: "Reclaim signals only: busiest candle of the sweep and reclaim ÷ average volume of the range candles",
        align: "right",
        sort: (s) => s.volRatio ?? null,
        cell: (s) => (s.volRatio == null ? <span className="text-muted-foreground/60">—</span> : `${s.volRatio.toFixed(2)}×`),
      },
      {
        id: "inv",
        header: "Invalidation",
        hint: "Reclaim signals only: the low of the sweep when the signal was recorded. A closed candle below it means the reclaim failed.",
        align: "right",
        sort: (s) => s.invalidation ?? null,
        cell: (s) => (s.invalidation == null ? <span className="text-muted-foreground/60">—</span> : fmtPrice(s.invalidation)),
      },
      ...HORIZONS.map((h): Column<Signal> => ({
        id: h.id,
        header: `+${h.id}`,
        hint: `Return from the trigger price to the close of the Binance 5m candle ending exactly ${h.id} later. Empty until that candle has been read.`,
        align: "right",
        sort: (s) => s.fwd[h.id],
        cell: (s) => {
          const v = s.fwd[h.id];
          return v === null ? <Pending due={s.candleClose + h.ms} /> : <Signed value={v}>{fmtPct(v)}</Signed>;
        },
      })),
      { id: "why", header: "Trigger reasons", cell: (s) => <span className="font-sans text-[11px] text-muted-foreground">{s.reasons.join(" · ")}</span> },
    ],
    [],
  );

  return (
    <div className="space-y-3">
      <Panel title="Early momentum radar" note={`${rows.length} shown · ${win} candles · closed candles only`}>
        <p className="border-b px-3 py-2 text-xs text-warn">
          Heuristic scanner. The score is a transparent sum of the parts below, not a probability, and a flag is not a forecast that price will move.
        </p>
        <div className="flex flex-wrap items-end gap-3 border-b p-3">
          <div role="group" aria-label="Radar candle window" className="flex items-center gap-1">
            <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Window</span>
            {RADAR_WINDOWS.map((w) => (
              <button
                key={w.id}
                type="button"
                aria-pressed={win === w.id}
                onClick={() => radar.setWinId(w.id)}
                className={cn("rounded-md border px-2 py-1 font-mono text-xs", win === w.id ? "border-brand text-brand" : "text-muted-foreground hover:text-foreground")}
              >
                {w.id}
              </button>
            ))}
          </div>
          <div className="space-y-1">
            <Label htmlFor="r-rvol" className="text-[11px] uppercase tracking-wide text-muted-foreground">Min RVOL (×)</Label>
            <Input id="r-rvol" inputMode="decimal" value={minRvol} onChange={(e) => { setMinRvol(e.target.value); radar.setCfg((c) => ({ ...c, minRvol: num(e.target.value, c.minRvol) })); }} className="h-8 w-24 font-mono text-xs" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="r-score" className="text-[11px] uppercase tracking-wide text-muted-foreground">Min score (0–100)</Label>
            <Input id="r-score" inputMode="decimal" value={minScore} onChange={(e) => { setMinScore(e.target.value); radar.setCfg((c) => ({ ...c, minScore: num(e.target.value, c.minScore) })); }} className="h-8 w-24 font-mono text-xs" />
          </div>
          <label className="flex items-center gap-2 pb-1.5 text-xs">
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="accent-primary" />
            Show all scanned contracts
          </label>
        </div>
        <Coverage radar={radar} total={total} auto={auto} rows={all} />
        <details className="border-b px-3 py-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer text-foreground">How the score and flags are built</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>RVOL, up to 40: last closed candle volume ÷ average of the {BASELINE_BARS} closed candles before it; full points at 4×.</li>
            <li>Volume acceleration, up to 10: candle-on-candle volume growth minus the growth one candle earlier; full points at +100 pp.</li>
            <li>Compression, up to 20: range of the 5 candles before the trigger ÷ the 15 before those; full points at 0.5× or tighter.</li>
            <li>Futures kline CVD agreeing with the candle direction, up to 15: full points at 20% of candle volume.</li>
            <li>Open interest rising, up to 10 (full at +1%), and accelerating, up to 5 (full at +1 pp). Both are 0 when OI was not fetched.</li>
            <li>Possible bullish or bearish expansion: RVOL and score at or above your minimums; direction is the sign of the last closed candle.</li>
            <li>Already expanded: the last 3 closed candles moved {EXPANDED_MULT}× the average candle range or more.</li>
            <li>OI history and spot candles are requested only for anomalies, at most {RADAR_MAX_DEEP} per batch, to stay inside the request limits.</li>
          </ul>
        </details>
        <DataTable
          label="Early momentum radar"
          rows={rows}
          columns={columns}
          rowKey={(r) => r.e.symbol}
          onRowClick={(r) => onSelect(r.e.symbol)}
          empty={all.length === 0 ? (auto ? "Scanning… no contract has been read yet." : "Scan paused. Turn auto-refresh on to scan.") : "No scanned contract is flagged right now. Tick “Show all scanned contracts” to see every result."}
          className="max-h-[60vh]"
        />
      </Panel>

      <ReclaimPanel radar={radar} auto={auto} onSelect={onSelect} />

      <Panel
        title="Signal history"
        note={`${radar.signals.length} of max ${MAX_SIGNALS} · saved on this device only`}
        right={
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="h-8" disabled={radar.signals.length === 0} onClick={() => downloadCsv(radar.signals)}>
              Export CSV
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button size="sm" variant="outline" className="h-8" disabled={radar.signals.length === 0}>Clear</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Clear signal history?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This deletes all {radar.signals.length} saved signals from this device. It cannot be undone; export the CSV first if you want a copy.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep history</AlertDialogCancel>
                  <AlertDialogAction onClick={radar.clearSignals}>Clear history</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        }
      >
        <p className="border-b px-3 py-2 text-xs text-muted-foreground">
          Signals are recorded only while this app is open and visible in this browser, so there are gaps whenever it is closed, hidden or paused: this is not 24/7
          coverage and nothing is backfilled. Only the first detection per contract, window, type and direction is kept; repeats within {SIGNAL_COOLDOWN_MS / 3_600_000}h are
          dropped. Forward returns come from Binance 5m futures candles and stay empty until the candle exists.
        </p>
        {radar.storageError && <p role="alert" className="border-b px-3 py-2 text-xs text-down">{radar.storageError}</p>}
        <DataTable label="Signal history" rows={radar.signals} columns={sigColumns} rowKey={(s) => s.id} onRowClick={(s) => onSelect(s.symbol)} empty="No signal recorded on this device yet." className="max-h-[60vh]" />
      </Panel>
    </div>
  );
}

function Pending({ due }: { due: number }) {
  const now = useNow();
  if (now !== 0 && now > due) return <Unavailable reason="Candle not read yet, or Binance has no candle for that time" />;
  return <span title="That time has not passed yet" className="text-muted-foreground/60">—</span>;
}