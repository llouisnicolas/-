import { useSyncExternalStore } from "react";
import type { FlowSnapshot, MarketSnapshot } from "@/lib/binance/api";
import { BUCKETS, netStore, usedIn, type Venue, type VenueState } from "@/lib/binance/http";
import { useNow } from "@/lib/clock";
import { fmtAge, fmtTimeUtc } from "@/lib/format";
import { cn } from "@/lib/utils";

const STATE: Record<VenueState, { text: string; dot: string }> = {
  idle: { text: "Not contacted yet", dot: "bg-muted-foreground" },
  ok: { text: "Live", dot: "bg-up" },
  error: { text: "Error", dot: "bg-down" },
  rate_limited: { text: "Rate limited", dot: "bg-warn" },
  blocked: { text: "Blocked", dot: "bg-down" },
};

function VenueChip({ venue, label }: { venue: Venue; label: string }) {
  const net = useSyncExternalStore(netStore.subscribe, netStore.getSnapshot, netStore.getServerSnapshot);
  const now = useNow();
  const v = net[venue];
  const s = STATE[v.state];
  const paused = v.pausedUntil !== null && now !== 0 && v.pausedUntil > now ? Math.ceil((v.pausedUntil - now) / 1000) : null;
  return (
    <div className="min-w-0" data-testid={`venue-${venue}`}>
      <div className="flex flex-wrap items-center gap-x-2">
        <span className={cn("size-2 shrink-0 rounded-full", s.dot)} />
        <span className="font-semibold text-foreground">{label}</span>
        <span>{s.text}</span>
        <span>· last OK {fmtTimeUtc(v.lastOkAt)}</span>
        <span>· {v.failures}/{v.requests} requests failed</span>
        {paused !== null && <span className="text-warn">· paused {paused}s (backoff)</span>}
      </div>
      {v.lastError && v.state !== "ok" && (
        <p className="text-down">
          {fmtTimeUtc(v.lastError.at)} — {v.lastError.message}
        </p>
      )}
    </div>
  );
}

export function StatusBar({
  market,
  flow,
  flowProgress,
  tf,
}: {
  market: MarketSnapshot | null;
  flow: FlowSnapshot | null;
  flowProgress: { done: number; total: number } | null;
  tf: string;
}) {
  const now = useNow();
  const live = now !== 0;
  const age = (at: number) => (live ? fmtAge(now - at) : "—");
  const use = (b: keyof typeof BUCKETS) => (live ? usedIn(b, now) : 0);
  return (
    <section aria-label="Connection status" className="space-y-1 border-b bg-card px-3 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
      <div className="grid gap-x-6 gap-y-1 lg:grid-cols-2">
        <VenueChip venue="futures" label="Futures fapi.binance.com" />
        <VenueChip venue="spot" label="Spot data-api.binance.vision" />
      </div>
      <p>
        Market scan: {market ? `${fmtTimeUtc(market.fetchedAt)} (${age(market.fetchedAt)}) · exchange time ${fmtTimeUtc(market.exchangeTime)}` : "no data yet"}
        {" · "}
        OI/volume/CVD scan ({tf}):{" "}
        {flowProgress
          ? `loading ${flowProgress.done}/${flowProgress.total} requests`
          : flow
            ? `${fmtTimeUtc(flow.fetchedAt)} (${age(flow.fetchedAt)}) · ${flow.symbolCount} contracts · ${flow.failedRequests} failed requests`
            : "no data yet"}
      </p>
      <p title="Counted by this app. Binance's own usage counter cannot be read from a browser.">
        Rate use (app's own count): futures {use("futuresWeight")}/{BUCKETS.futuresWeight.budget} weight per min (Binance limit{" "}
        {market?.weightLimitPerMin ?? BUCKETS.futuresWeight.limit}) · OI history {use("futuresOiHist")}/{BUCKETS.futuresOiHist.budget} per 5 min (limit{" "}
        {BUCKETS.futuresOiHist.limit}) · spot {use("spotWeight")}/{BUCKETS.spotWeight.budget} weight per min (limit {BUCKETS.spotWeight.limit})
      </p>
    </section>
  );
}