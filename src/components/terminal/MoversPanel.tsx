import { useMemo } from "react";
import { rankVsBtc } from "@/lib/binance/calc";
import { fmtPct } from "@/lib/format";
import { DataTable, type Column } from "./DataTable";
import { marketColumns, Panel, Signed } from "./cells";
import type { TerminalRow } from "./types";

const rankColumn: Column<TerminalRow> = {
  id: "rank",
  header: "#",
  cell: (_r, i) => <span className="text-muted-foreground">{i + 1}</span>,
};
const columns = [rankColumn, ...marketColumns];

export function MoversPanel({
  rows,
  btcChangePct,
  onSelect,
}: {
  rows: TerminalRow[];
  btcChangePct: number | null;
  onSelect: (symbol: string) => void;
}) {
  const { out, under } = useMemo(() => rankVsBtc(rows, 20), [rows]);
  const note = (
    <>
      vs BTCUSDT 24h <Signed value={btcChangePct}>{fmtPct(btcChangePct)}</Signed> · same rolling 24h window · of{" "}
      {rows.length} contracts
    </>
  );
  if (btcChangePct === null) {
    return (
      <Panel title="Relative performance">
        <p className="p-4 text-sm text-warn">
          BTCUSDT 24h change is missing from Binance's response, so relative performance cannot be ranked.
        </p>
      </Panel>
    );
  }
  return (
    <div className="grid gap-3 2xl:grid-cols-2">
      <Panel title="Top 20 outperformers" note={note}>
        <DataTable label="Top 20 outperformers vs BTC" rows={out as TerminalRow[]} columns={columns} rowKey={(r) => r.symbol} onRowClick={(r) => onSelect(r.symbol)} />
      </Panel>
      <Panel title="Top 20 underperformers" note={note}>
        <DataTable label="Top 20 underperformers vs BTC" rows={under as TerminalRow[]} columns={columns} rowKey={(r) => r.symbol} onRowClick={(r) => onSelect(r.symbol)} />
      </Panel>
    </div>
  );
}