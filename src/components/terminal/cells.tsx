import type { ReactNode } from "react";
import { useNow } from "@/lib/clock";
import { fmtCountdown, fmtPct, fmtPp, fmtPrice, fmtUsd, NA } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Column } from "./DataTable";
import type { TerminalRow } from "./types";

export function Signed({ value, children }: { value: number | null; children: ReactNode }) {
  return (
    <span className={cn(value === null ? "text-muted-foreground" : value > 0 ? "text-up" : value < 0 ? "text-down" : "")}>
      {children}
    </span>
  );
}

export function Unavailable({ reason }: { reason: string }) {
  return (
    <span title={reason} className="cursor-help text-muted-foreground underline decoration-dotted underline-offset-2">
      {NA}
    </span>
  );
}

export function NotScanned() {
  return (
    <span title="Outside the top 60 contracts by 24h volume — not scanned" className="text-muted-foreground/60">
      —
    </span>
  );
}

export function FundingCountdown({ next }: { next: number | null }) {
  const now = useNow();
  if (next === null) return <span className="text-muted-foreground">{NA}</span>;
  const at = new Date(next).toISOString().slice(11, 16);
  return (
    <span title={`Next funding at ${at} UTC`}>
      {now === 0 ? "--:--:--" : fmtCountdown(next - now)}
      <span className="ml-1.5 text-muted-foreground">{at}</span>
    </span>
  );
}

export function Panel({
  title,
  note,
  right,
  children,
  className,
}: {
  title: string;
  note?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("min-w-0 rounded-md border bg-card", className)}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-l-2 border-l-primary px-3 py-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide">{title}</h2>
        {note && <p className="min-w-0 text-xs text-muted-foreground">{note}</p>}
        {right && <div className="ml-auto">{right}</div>}
      </header>
      {children}
    </section>
  );
}

export const marketColumns: Column<TerminalRow>[] = [
  {
    id: "symbol",
    header: "Contract",
    sort: (r) => r.symbol,
    cell: (r) => (
      <span className="font-semibold text-foreground">
        {r.baseAsset}
        <span className="font-normal text-muted-foreground">USDT</span>
      </span>
    ),
  },
  { id: "price", header: "Price", hint: "Last futures price, USDT", align: "right", sort: (r) => r.lastPrice, cell: (r) => fmtPrice(r.lastPrice) },
  {
    id: "chg",
    header: "24h %",
    hint: "Rolling 24h price change",
    align: "right",
    sort: (r) => r.changePct,
    cell: (r) => <Signed value={r.changePct}>{fmtPct(r.changePct)}</Signed>,
  },
  {
    id: "rel",
    header: "vs BTC",
    hint: "24h % change minus BTCUSDT 24h % change, in percentage points (same rolling 24h window)",
    align: "right",
    sort: (r) => r.relPerf,
    cell: (r) => <Signed value={r.relPerf}>{fmtPp(r.relPerf)}</Signed>,
  },
  {
    id: "vol",
    header: "24h Vol",
    hint: "Rolling 24h quote volume, USDT",
    align: "right",
    sort: (r) => r.quoteVolume,
    cell: (r) => fmtUsd(r.quoteVolume),
  },
  {
    id: "funding",
    header: "Funding",
    hint: "Last funding rate (premiumIndex lastFundingRate), % per funding interval",
    align: "right",
    sort: (r) => r.fundingRate,
    cell: (r) => <Signed value={r.fundingRate}>{fmtPct(r.fundingRate === null ? null : r.fundingRate * 100, 4)}</Signed>,
  },
  {
    id: "next",
    header: "Next funding",
    hint: "Countdown to the next funding time, and that time in UTC",
    align: "right",
    sort: (r) => r.nextFundingTime,
    cell: (r) => <FundingCountdown next={r.nextFundingTime} />,
  },
];