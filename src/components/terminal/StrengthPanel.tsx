import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BEAR_SCORE, BULL_SCORE, MIN_RR, topByRs, type ReadinessStatus, type StrengthRow, type StructureKind } from "@/lib/binance/strength";
import { fmtPct, fmtPp, fmtPrice, fmtTimeUtc, NA } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DataTable, type Column } from "./DataTable";
import { Panel, Signed, Unavailable } from "./cells";
import { BTC_COLOR, CoinChart, CompareChart, LEVEL_COLORS, LINE_COLORS, type CompareLine, type Level } from "./StrengthCharts";
import type { TerminalRow } from "./types";
import type { StrengthApi } from "./useStrength";

const READY: Record<ReadinessStatus, { label: string; tone: string }> = {
  at_618: { label: "In 0.5–0.618 zone", tone: "text-up" },
  extended: { label: "Extended, no pullback", tone: "text-warn" },
  through_618: { label: "Through 0.618", tone: "text-down" },
  structure_against: { label: "Structure against", tone: "text-down" },
  low_rr: { label: `RR under ${MIN_RR}`, tone: "text-warn" },
  no_lean: { label: "No lean", tone: "text-muted-foreground" },
  insufficient: { label: NA, tone: "text-muted-foreground" },
};

const STRUCT: Record<StructureKind, string> = { up: "Up (HH / HL)", down: "Down (LH / LL)", mixed: "Mixed" };

const share = (v: number | null) => (v === null ? null : v * 100);

function Num({ value, note, children }: { value: number | null; note: string | null; children: (v: number) => React.ReactNode }) {
  return value === null ? <Unavailable reason={note ?? "Unavailable"} /> : <>{children(value)}</>;
}

function scoreTone(score: number | null): string {
  return score === null ? "" : score >= BULL_SCORE ? "text-up" : score <= BEAR_SCORE ? "text-down" : "text-foreground";
}

function scoreHint(r: StrengthRow): string {
  return r.score.components.map((c) => `${c.label} (weight ${c.weight}): ${c.value === null ? NA : c.value.toFixed(2)}`).join(" · ");
}

const columns: Column<StrengthRow>[] = [
  { id: "symbol", header: "Contract", sort: (r) => r.symbol, cell: (r) => <span className="font-semibold text-foreground">{r.symbol}</span> },
  {
    id: "score",
    header: "Score",
    hint: `Experimental 0–100 directional score, 50 = neutral. ${BULL_SCORE}+ bullish lean, ${BEAR_SCORE} or less bearish lean. Missing inputs are left out and the rest reweighted.`,
    align: "right",
    sort: (r) => r.score.score,
    cell: (r) =>
      r.score.score === null ? (
        <Unavailable reason={r.rsNote ?? `Only ${r.score.used} of 6 inputs available (3 needed)`} />
      ) : (
        <span title={scoreHint(r)} className={cn("font-semibold", scoreTone(r.score.score))}>
          {r.score.score}
          <span className="ml-1 font-normal text-muted-foreground">{r.score.used}/6</span>
        </span>
      ),
  },
  {
    id: "ret",
    header: "4h %",
    hint: "Close of the last closed 15m candle vs the open 16 candles earlier",
    align: "right",
    sort: (r) => r.ret4h,
    cell: (r) => <Num value={r.ret4h} note={r.futNote}>{(v) => <Signed value={v}>{fmtPct(v)}</Signed>}</Num>,
  },
  {
    id: "rs",
    header: "vs BTC",
    hint: "4h % minus BTCUSDT's over the same 16 closed 15m candles, percentage points",
    align: "right",
    sort: (r) => r.rsPp,
    cell: (r) => <Num value={r.rsPp} note={r.rsNote}>{(v) => <Signed value={v}>{fmtPp(v)}</Signed>}</Num>,
  },
  {
    id: "fcvd",
    header: "Fut CVD",
    hint: "Kline-based futures CVD over the 4h as a share of the 4h volume (normalized, so contracts compare)",
    align: "right",
    sort: (r) => r.futCvdShare,
    cell: (r) => <Num value={share(r.futCvdShare)} note={r.futNote}>{(v) => <Signed value={v}>{fmtPct(v, 1)}</Signed>}</Num>,
  },
  {
    id: "scvd",
    header: "Spot CVD",
    hint: "Kline-based spot CVD over the same 4h as a share of spot volume",
    align: "right",
    sort: (r) => r.spotCvdShare,
    cell: (r) => <Num value={share(r.spotCvdShare)} note={r.spotNote}>{(v) => <Signed value={v}>{fmtPct(v, 1)}</Signed>}</Num>,
  },
  {
    id: "oi",
    header: "OI Δ 4h",
    hint: "Open interest change over 4h, % of base-asset units",
    align: "right",
    sort: (r) => r.oiPct,
    cell: (r) => <Num value={r.oiPct} note={r.oiNote}>{(v) => <Signed value={v}>{fmtPct(v)}</Signed>}</Num>,
  },
  {
    id: "vol",
    header: "Vol Δ",
    hint: "Futures volume of the 4h vs the 4h before it, %",
    align: "right",
    sort: (r) => r.volChangePct,
    cell: (r) => <Num value={r.volChangePct} note={r.futNote ?? "Prior 4h has no complete candle history"}>{(v) => <Signed value={v}>{fmtPct(v, 0)}</Signed>}</Num>,
  },
  {
    id: "funding",
    header: "Funding",
    hint: "Last funding rate, % per interval (from the market scan)",
    align: "right",
    sort: (r) => r.fundingRate,
    cell: (r) => <Num value={share(r.fundingRate)} note="Funding data unavailable">{(v) => <Signed value={v}>{fmtPct(v, 4)}</Signed>}</Num>,
  },
  {
    id: "structure",
    header: "15m structure",
    hint: "Last two swing highs and lows of the last 48 closed 15m candles (a swing is beyond the two candles on each side)",
    sort: (r) => r.structure?.kind ?? null,
    cell: (r) =>
      r.structure ? (
        <span className={cn(r.structure.kind === "up" ? "text-up" : r.structure.kind === "down" ? "text-down" : "text-muted-foreground")}>{STRUCT[r.structure.kind]}</span>
      ) : (
        <Unavailable reason={r.futNote ?? "Fewer than two swing highs and two swing lows in the last 48 closed 15m candles"} />
      ),
  },
  {
    id: "ready",
    header: "Entry readiness",
    hint: "Where the last close sits against the 0.5–0.618 zone, the 15m structure and the estimated RR. Separate from the score: a high score can be not ready.",
    sort: (r) => READY[r.readiness.status].label,
    cell: (r) =>
      r.readiness.status === "insufficient" ? (
        <Unavailable reason={r.readiness.note} />
      ) : (
        <span title={r.readiness.note} className={READY[r.readiness.status].tone}>{READY[r.readiness.status].label}</span>
      ),
  },
  {
    id: "sup",
    header: "Support",
    hint: "Lowest low of the last 48 closed 15m candles (12h range)",
    align: "right",
    sort: (r) => r.range?.support ?? null,
    cell: (r) => <Num value={r.range?.support ?? null} note={r.futNote ?? "Fewer than 48 closed 15m candles"}>{(v) => fmtPrice(v)}</Num>,
  },
  {
    id: "res",
    header: "Resistance",
    hint: "Highest high of the last 48 closed 15m candles (12h range)",
    align: "right",
    sort: (r) => r.range?.resistance ?? null,
    cell: (r) => <Num value={r.range?.resistance ?? null} note={r.futNote ?? "Fewer than 48 closed 15m candles"}>{(v) => fmtPrice(v)}</Num>,
  },
  {
    id: "fib",
    header: "Fib 0.618",
    hint: "0.618 retracement of the leg in the score's direction: range low to the high after it (bullish), range high to the low after it (bearish)",
    align: "right",
    sort: (r) => r.plan?.fib618 ?? null,
    cell: (r) => <Num value={r.plan?.fib618 ?? null} note={r.readiness.note}>{(v) => fmtPrice(v)}</Num>,
  },
  {
    id: "sl",
    header: "Est. SL",
    hint: "Estimate: half an ATR(14) beyond the range extreme behind the last close",
    align: "right",
    sort: (r) => r.plan?.stop ?? null,
    cell: (r) => <Num value={r.plan?.stop ?? null} note={r.readiness.note}>{(v) => fmtPrice(v)}</Num>,
  },
  {
    id: "tp",
    header: "Est. TP",
    hint: "Estimate: the opposite range extreme",
    align: "right",
    sort: (r) => r.plan?.target ?? null,
    cell: (r) => <Num value={r.plan?.target ?? null} note={r.readiness.note}>{(v) => fmtPrice(v)}</Num>,
  },
  {
    id: "rr",
    header: "Est. RR",
    hint: "Distance from the last close to the estimated TP, divided by the distance to the estimated SL",
    align: "right",
    sort: (r) => r.plan?.rr ?? null,
    cell: (r) => <Num value={r.plan?.rr ?? null} note={r.plan ? "Last close is outside the range, so no ratio" : r.readiness.note}>{(v) => v.toFixed(2)}</Num>,
  },
];

function levelsFor(r: StrengthRow): Level[] {
  const out: Level[] = [];
  if (r.range) {
    out.push({ label: "Support", price: r.range.support, color: LEVEL_COLORS.support });
    out.push({ label: "Resistance", price: r.range.resistance, color: LEVEL_COLORS.resistance });
  }
  if (r.plan) {
    if (r.plan.fib618 !== null) out.push({ label: "Fib 0.618", price: r.plan.fib618, color: LEVEL_COLORS.fib });
    out.push({ label: "Est. SL", price: r.plan.stop, color: LEVEL_COLORS.stop });
    out.push({ label: "Est. TP", price: r.plan.target, color: LEVEL_COLORS.target });
  }
  return out;
}

function Legend({ lines }: { lines: CompareLine[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 font-mono text-xs">
      {lines.map((l) => {
        const last = l.points[l.points.length - 1];
        return (
          <li key={l.name} className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-0.5 w-4" style={{ backgroundColor: l.color }} />
            {l.name}
            {last && <Signed value={last.pct}>{fmtPct(last.pct)}</Signed>}
          </li>
        );
      })}
    </ul>
  );
}

export function StrengthPanel({ s, rows, onOpenChart }: { s: StrengthApi; rows: TerminalRow[]; onOpenChart: (symbol: string) => void }) {
  const { scan } = s;
  const [picked, setPicked] = useState<string | null>(null);

  const list = useMemo(
    () => Object.values(scan.rows).sort((a, b) => (b.score.score ?? -1) - (a.score.score ?? -1) || a.symbol.localeCompare(b.symbol)),
    [scan.rows],
  );
  const top = useMemo(() => topByRs(list, 5), [list]);
  const topLines = useMemo<CompareLine[]>(() => {
    const out: CompareLine[] = top.map((r, i) => ({ name: r.symbol, color: LINE_COLORS[i] ?? LINE_COLORS[0], points: r.series ?? [] }));
    if (scan.btc && out.length > 0) out.push({ name: "BTCUSDT", color: BTC_COLOR, dashed: true, points: scan.btc });
    return out;
  }, [top, scan.btc]);

  const sel = (picked ? scan.rows[picked] : undefined) ?? list[0] ?? null;
  const selLines = useMemo<CompareLine[]>(() => {
    if (!sel?.series || !scan.btc) return [];
    return [
      { name: sel.symbol, color: LINE_COLORS[0], points: sel.series },
      { name: "BTCUSDT", color: BTC_COLOR, dashed: true, points: scan.btc },
    ];
  }, [sel, scan.btc]);
  const selLevels = useMemo(() => (sel ? levelsFor(sel) : []), [sel]);
  const precision = rows.find((r) => r.symbol === sel?.symbol)?.pricePrecision ?? 4;

  const scanning = scan.status === "scanning";
  const n = s.universe.length;
  const statusText =
    scan.status === "idle"
      ? "Not scanned yet. Nothing is requested until you start a scan."
      : scanning
        ? `Scanning ${scan.done} of ${scan.total} contracts…`
        : scan.status === "cancelled"
          ? `Scan cancelled at ${scan.done} of ${scan.total} contracts (${fmtTimeUtc(scan.finishedAt)}). Rows scanned so far are kept.`
          : scan.status === "error"
            ? `Scan stopped at ${scan.done} of ${scan.total} contracts (${fmtTimeUtc(scan.finishedAt)}).`
            : `Scan finished ${fmtTimeUtc(scan.finishedAt)}: ${scan.total} contracts${scan.failed > 0 ? `, ${scan.failed} without candles (shown as N/A)` : ""}.`;

  return (
    <div className="space-y-3">
      <Panel title="Altcoin strength comparison" note="Experimental · closed 15m candles, last 4h · manual scan">
        <div className="grid grid-cols-2 items-end gap-2 border-b p-3 sm:flex sm:flex-wrap">
          <div className="space-y-1">
            <Label htmlFor="s-search" className="text-[11px] uppercase tracking-wide text-muted-foreground">Search</Label>
            <Input id="s-search" value={s.search} placeholder="SOL, DOGE…" onChange={(e) => s.setSearch(e.target.value)} disabled={scanning} className="h-8 font-mono text-xs sm:w-40" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="s-vol" className="text-[11px] uppercase tracking-wide text-muted-foreground">Min 24h vol (M USDT)</Label>
            <Input id="s-vol" inputMode="decimal" value={s.minVolM} placeholder="none" onChange={(e) => s.setMinVolM(e.target.value)} disabled={scanning} className="h-8 font-mono text-xs sm:w-40" />
          </div>
          {scanning ? (
            <Button variant="outline" size="sm" className="col-span-2 h-8" onClick={s.cancel}>Cancel scan</Button>
          ) : (
            <Button size="sm" className="col-span-2 h-8" onClick={s.start} disabled={n === 0}>
              Scan {n} {n === 1 ? "contract" : "contracts"}
            </Button>
          )}
          <p role="status" className="col-span-2 min-w-0 text-xs text-muted-foreground sm:pb-1.5">{statusText}</p>
        </div>
        {scanning && (
          <div role="progressbar" aria-label="Scan progress" aria-valuemin={0} aria-valuemax={scan.total} aria-valuenow={scan.done} className="h-1 bg-muted">
            <div className="h-full bg-primary" style={{ width: `${scan.total > 0 ? (scan.done / scan.total) * 100 : 0}%` }} />
          </div>
        )}
        {scan.error && <p role="alert" className="border-b px-3 py-2 text-sm text-down">{scan.error}</p>}
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {n} contracts match the filters (BTCUSDT is the baseline). A scan makes up to {n * 3 + 1} requests through the app's Binance rate limiter
          {n > 500 ? "; open-interest history is limited to 600 requests per 5 minutes, so a scan this large waits and resumes on its own" : ""}.
        </p>
      </Panel>

      <Panel title="Top 5 vs BTC" note="% change from the open of the same 4h window, one point per closed 15m candle · ranked by 4h return minus BTCUSDT's">
        {topLines.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">{scan.status === "idle" ? "Run a scan to draw the comparison." : "No contract has a relative strength value yet."}</p>
        ) : (
          <>
            <Legend lines={topLines} />
            <CompareChart lines={topLines} testId="strength-top-chart" />
          </>
        )}
      </Panel>

      <Panel title="Strength and entry readiness" note={`${list.length} contracts scanned · select a row for its chart`}>
        <DataTable
          label="Altcoin strength"
          rows={list}
          columns={columns}
          rowKey={(r) => r.symbol}
          onRowClick={(r) => setPicked(r.symbol)}
          empty={scan.status === "idle" ? "No scan yet." : "No contract scanned."}
          className="max-h-[60vh]"
        />
        <footer className="border-t px-3 py-2 text-xs text-muted-foreground">
          Score and readiness are separate: the score measures the last 4h, readiness measures where the last close sits against the 0.5–0.618 zone, structure and estimated RR.
          SL, TP and RR are estimates from range levels, not orders or advice. N/A: hover or long-press for the reason.
        </footer>
      </Panel>

      {sel && (
        <Panel
          title={`${sel.symbol} · 15m`}
          note={`Scanned ${fmtTimeUtc(sel.at)} · closed candles only`}
          right={<Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onOpenChart(sel.symbol)}>Open in Chart tab</Button>}
        >
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-b p-3 font-mono text-xs sm:grid-cols-4 lg:grid-cols-8">
            {(
              [
                ["Score", sel.score.score === null ? NA : `${sel.score.score} (${sel.score.lean})`],
                ["Readiness", READY[sel.readiness.status].label],
                ["Last close", fmtPrice(sel.price)],
                ["Support", fmtPrice(sel.range?.support ?? null)],
                ["Resistance", fmtPrice(sel.range?.resistance ?? null)],
                ["Fib 0.618", fmtPrice(sel.plan?.fib618 ?? null)],
                ["Est. SL / TP", `${fmtPrice(sel.plan?.stop ?? null)} / ${fmtPrice(sel.plan?.target ?? null)}`],
                ["Est. RR", sel.plan?.rr == null ? NA : sel.plan.rr.toFixed(2)],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="font-sans text-[11px] uppercase tracking-wide text-muted-foreground">{k}</dt>
                <dd className="truncate" title={v}>{v}</dd>
              </div>
            ))}
          </dl>
          <p className="border-b px-3 py-2 text-xs text-muted-foreground">{sel.readiness.note}. Score inputs (−1 bearish to +1 bullish): {scoreHint(sel)}.</p>
          {sel.candles.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">No candles for this contract: {sel.futNote ?? "unavailable"}.</p>
          ) : (
            <CoinChart candles={sel.candles} levels={selLevels} precision={precision} />
          )}
          {selLines.length > 0 && (
            <>
              <Legend lines={selLines} />
              <CompareChart lines={selLines} testId="strength-coin-vs-btc" />
            </>
          )}
        </Panel>
      )}
    </div>
  );
}