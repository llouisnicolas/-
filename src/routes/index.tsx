import { VolumeBurstPanel } from "@/components/terminal/VolumeBurstPanel";
import { NarrativePanel } from "@/components/terminal/NarrativePanel";
import { EarlyReversalPanel } from "@/components/terminal/EarlyReversalPanel";
import { useMemo } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ActivityPanel } from "@/components/terminal/ActivityPanel";
import { ChartPanel } from "@/components/terminal/ChartPanel";
import { RiskPanel } from "@/components/terminal/RiskPanel";
import { RadarPanel } from "@/components/terminal/RadarPanel";
import { useRadar } from "@/components/terminal/useRadar";
import { MoversPanel } from "@/components/terminal/MoversPanel";
import { ScreenerPanel } from "@/components/terminal/ScreenerPanel";
import { StatusBar } from "@/components/terminal/StatusBar";
import { useTerminal } from "@/components/terminal/useTerminal";
import { TIMEFRAMES } from "@/lib/binance/calc";
import { cn } from "@/lib/utils";

const TABS = [
  { id: "narrative", label: "Narrative intelligence" },
  { id: "movers", label: "Relative strength" },
  { id: "burst", label: "Early volume burst" },
  { id: "radar", label: "Momentum radar" },
  { id: "reversal", label: "Early reversal" },
  { id: "screener", label: "Screener" },
  { id: "activity", label: "Activity watch" },
  { id: "chart", label: "Chart" },
  { id: "risk", label: "Risk calc" },
] as const;

export const Route = createFileRoute("/")({
  validateSearch: (s: Record<string, unknown>): { tab?: string; symbol?: string } => {
    const tab = s["tab"];
    const symbol = s["symbol"];
    return {
      ...(typeof tab === "string" ? { tab } : {}),
      ...(typeof symbol === "string" ? { symbol } : {}),
    };
  },
  component: Index,
});

function Notice({ tone, children }: { tone: "error" | "warn"; children: React.ReactNode }) {
  return (
    <p role="alert" className={cn("rounded-md border px-3 py-2 text-sm", tone === "error" ? "border-down/50 text-down" : "border-warn/50 text-warn")}>
      {children}
    </p>
  );
}

function Index() {
  const search = Route.useSearch();
  const t = useTerminal();
  const symbols = useMemo(() => t.rows.map((r) => r.symbol), [t.rows]);
  const radar = useRadar(symbols, t.auto);
  const tab = TABS.find((x) => x.id === search.tab)?.id ?? "movers";
  const keep = search.symbol ? { symbol: search.symbol } : {};
  const navigate = Route.useNavigate();
  const symbol = search.symbol ?? "BTCUSDT";
  const onSelect = (s: string) => void navigate({ to: "/", search: { tab: "chart", symbol: s } });
  const selected = t.rows.find((r) => r.symbol === symbol) ?? null;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b bg-background">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-3 py-2 lg:flex">
          <h1 className="truncate font-mono text-lg font-semibold tracking-widest text-brand">
            PNZ <span className="text-foreground">TERMINAL</span> <span className="text-xs text-primary">V2.2 NARRATIVE PREVIEW</span>
          </h1>
          <div className="flex shrink-0 items-center gap-3 lg:order-last lg:ml-auto">
            <div className="flex items-center gap-2">
              <Switch id="auto" checked={t.auto} onCheckedChange={t.setAuto} />
              <Label htmlFor="auto" className="text-xs">Auto-refresh</Label>
            </div>
            <Button size="sm" className="h-8" onClick={t.refresh} disabled={t.marketLoading}>
              <RefreshCw className={cn("size-3.5", t.marketLoading && "animate-spin")} />
              Refresh
            </Button>
          </div>
          <nav aria-label="Sections" className="col-span-2 -mx-1 flex gap-1 overflow-x-auto px-1">
            {TABS.map((x) => (
              <Link
                key={x.id}
                to="/"
                search={{ tab: x.id, ...keep }}
                aria-current={tab === x.id ? "page" : undefined}
                className={cn(
                  "shrink-0 rounded-md border px-3 py-1.5 text-xs font-semibold uppercase tracking-wide",
                  tab === x.id ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {x.label}
              </Link>
            ))}
          </nav>
          <div role="group" aria-label="Timeframe for OI, volume and CVD" className="col-span-2 flex items-center gap-1 overflow-x-auto">
            <span className="shrink-0 text-[11px] uppercase tracking-wide text-muted-foreground">OI / Vol / CVD</span>
            {TIMEFRAMES.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={t.tfId === f.id}
                onClick={() => t.setTfId(f.id)}
                className={cn(
                  "shrink-0 rounded-md border px-2 py-1 font-mono text-xs",
                  t.tfId === f.id ? "border-brand text-brand" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {f.id}
              </button>
            ))}
          </div>
        </div>
        <StatusBar market={t.market} flow={t.flow} flowProgress={t.flowProgress} tf={t.tfId} />
      </header>

      <main className="space-y-3 p-3">
        {t.marketError && (
          <Notice tone="error">
            {t.market ? "Latest refresh failed, the tables show the last successful scan. " : "No live data: the Binance futures market scan failed. "}
            {t.marketError}
          </Notice>
        )}
        {t.market?.fundingError && <Notice tone="warn">Funding data unavailable (premiumIndex failed): {t.market.fundingError}</Notice>}
        {t.flowError && <Notice tone="warn">OI, volume and CVD scan failed: {t.flowError}</Notice>}
        {t.flow?.spotListError && <Notice tone="warn">Spot pair list unavailable, spot CVD shows N/A: {t.flow.spotListError}</Notice>}

        {tab === "narrative" ? (
          <NarrativePanel />
        ) : !t.market ? (
          !t.marketError && <p className="p-6 text-center text-sm text-muted-foreground">Loading live Binance futures data…</p>
        ) : tab === "movers" ? (
          <MoversPanel rows={t.rows} btcChangePct={t.market.btcChangePct} onSelect={onSelect} />
        ) : tab === "burst" ? (
          <VolumeBurstPanel radar={radar} total={symbols.length} auto={t.auto} onSelect={onSelect} />
        ) : tab === "radar" ? (
          <RadarPanel radar={radar} total={symbols.length} auto={t.auto} onSelect={onSelect} />
        ) : tab === "reversal" ? (
          <EarlyReversalPanel rows={t.rows} onSelect={onSelect} />
        ) : tab === "screener" ? (
          <ScreenerPanel rows={t.rows} tf={t.tfId} flowReady={t.flow !== null} onSelect={onSelect} />
        ) : tab === "activity" ? (
          <ActivityPanel rows={t.rows} tf={t.tfId} flowReady={t.flow !== null} onSelect={onSelect} />
        ) : tab === "chart" ? (
          <ChartPanel rows={t.rows} symbol={symbol} onSymbol={onSelect} refreshKey={t.market.fetchedAt} />
        ) : (
          <RiskPanel symbol={symbol} lastPrice={selected?.lastPrice ?? null} />
        )}

        <p className="text-[11px] text-muted-foreground">
          Read-only public Binance market data. No account, keys or order execution. Not financial advice.
        </p>
      </main>
    </div>
  );
}