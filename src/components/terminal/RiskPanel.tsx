import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { calcRisk } from "@/lib/binance/calc";
import { fmtNumber, fmtPrice } from "@/lib/format";
import { Panel } from "./cells";

const FIELDS = [
  { id: "balance", label: "Account balance (USDT)" },
  { id: "riskPct", label: "Risk per trade (%)" },
  { id: "entry", label: "Entry price" },
  { id: "stop", label: "Stop loss" },
  { id: "target", label: "Target (optional)" },
  { id: "leverage", label: "Leverage (x)" },
] as const;
type FieldId = (typeof FIELDS)[number]["id"];

function Out({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border bg-background p-3">
      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-mono text-base">{value}</dd>
    </div>
  );
}

export function RiskPanel({ symbol, lastPrice }: { symbol: string; lastPrice: number | null }) {
  const [v, setV] = useState<Record<FieldId, string>>({ balance: "", riskPct: "1", entry: "", stop: "", target: "", leverage: "5" });
  const n = (s: string) => (s.trim() === "" ? NaN : Number(s));
  const incomplete = v.balance.trim() === "" || v.entry.trim() === "" || v.stop.trim() === "";
  const res = incomplete
    ? null
    : calcRisk({ balance: n(v.balance), riskPct: n(v.riskPct), entry: n(v.entry), stop: n(v.stop), target: v.target.trim() === "" ? null : n(v.target), leverage: n(v.leverage) });

  return (
    <Panel title="Risk calculator" note="Position size from the amount you are willing to lose between entry and stop">
      <div className="grid gap-4 p-3 lg:grid-cols-2">
        <div className="grid grid-cols-2 gap-3 self-start">
          {FIELDS.map((f) => (
            <div key={f.id} className="space-y-1">
              <Label htmlFor={`r-${f.id}`} className="text-[11px] uppercase tracking-wide text-muted-foreground">{f.label}</Label>
              <Input id={`r-${f.id}`} inputMode="decimal" value={v[f.id]} onChange={(e) => setV((p) => ({ ...p, [f.id]: e.target.value }))} className="h-9 font-mono text-sm" />
            </div>
          ))}
          {lastPrice !== null && (
            <Button variant="outline" size="sm" className="col-span-2 justify-self-start" onClick={() => setV((p) => ({ ...p, entry: String(lastPrice) }))}>
              Use {symbol} last price ({fmtPrice(lastPrice)}) as entry
            </Button>
          )}
        </div>
        <div className="space-y-3">
          {res === null ? (
            <p className="text-sm text-muted-foreground">Enter account balance, entry price and stop loss to calculate.</p>
          ) : !res.ok ? (
            <ul role="alert" className="list-disc space-y-1 pl-5 text-sm text-down">
              {res.errors.map((e) => <li key={e}>{e}</li>)}
            </ul>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-2">
                <Out label="Direction" value={res.side === "long" ? "Long (stop below entry)" : "Short (stop above entry)"} />
                <Out label="Risk amount" value={`${fmtNumber(res.riskAmount)} USDT`} />
                <Out label="Position notional" value={`${fmtNumber(res.notional)} USDT`} />
                <Out label="Estimated margin" value={`${fmtNumber(res.margin)} USDT`} />
                <Out label="Quantity" value={fmtNumber(res.quantity, 6)} />
                <Out label="Stop distance" value={`${fmtNumber(res.stopDistancePct)}%`} />
                <Out label="Reward at target" value={res.rewardAmount === null ? "N/A (no target)" : `${fmtNumber(res.rewardAmount)} USDT`} />
                <Out label="Reward : risk" value={res.rr === null ? "N/A (no target)" : `${fmtNumber(res.rr)} : 1`} />
              </dl>
              {res.warnings.map((w) => <p key={w} className="text-sm text-warn">{w}</p>)}
            </>
          )}
          <p className="text-xs text-muted-foreground">
            Not included: trading fees, funding, slippage and the liquidation price. Margin is notional ÷ leverage only; Binance's real margin and liquidation rules depend on the contract's tiers. A stop can fill worse than its price.
          </p>
        </div>
      </div>
    </Panel>
  );
}