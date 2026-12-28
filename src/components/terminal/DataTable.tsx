import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { cn } from "@/lib/utils";

export interface Column<T> {
  id: string;
  header: string;
  hint?: string;
  align?: "left" | "right";
  sort?: (row: T) => number | string | null;
  cell: (row: T, index: number) => ReactNode;
}

interface Props<T> {
  label: string;
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  empty?: string;
  className?: string;
}

export function DataTable<T>({ label, rows, columns, rowKey, onRowClick, empty, className }: Props<T>) {
  const [sort, setSort] = useState<{ id: string; dir: "asc" | "desc" } | null>(null);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const fn = columns.find((c) => c.id === sort.id)?.sort;
    if (!fn) return rows;
    return [...rows].sort((a, b) => {
      const x = fn(a);
      const y = fn(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      return sort.dir === "asc" ? c : -c;
    });
  }, [rows, columns, sort]);

  const cycle = (id: string) =>
    setSort((s) => (s?.id !== id ? { id, dir: "desc" } : s.dir === "desc" ? { id, dir: "asc" } : null));

  return (
    <div className={cn("overflow-auto", className)}>
      <table aria-label={label} className="w-full border-collapse font-mono text-xs tabular-nums">
        <thead className="sticky top-0 z-10 bg-muted text-[11px] uppercase tracking-wide text-muted-foreground">
          <tr>
            {columns.map((c) => {
              const active = sort?.id === c.id;
              return (
                <th
                  key={c.id}
                  scope="col"
                  title={c.hint}
                  aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
                  className={cn("whitespace-nowrap border-b px-2 py-1.5 font-medium", c.align === "right" ? "text-right" : "text-left")}
                >
                  {c.sort ? (
                    <button
                      type="button"
                      onClick={() => cycle(c.id)}
                      className={cn("inline-flex items-center gap-1 hover:text-foreground", active && "text-brand")}
                    >
                      {c.header}
                      {active && (sort.dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, i) => (
            <tr
              key={rowKey(row)}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={cn("border-b border-border/60 hover:bg-accent/60", onRowClick && "cursor-pointer")}
            >
              {columns.map((c) => (
                <td key={c.id} className={cn("whitespace-nowrap px-2 py-1.5", c.align === "right" ? "text-right" : "text-left")}>
                  {c.cell(row, i)}
                </td>
              ))}
            </tr>
          ))}
          {sorted.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-2 py-6 text-center font-sans text-sm text-muted-foreground">
                {empty ?? "No rows."}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}