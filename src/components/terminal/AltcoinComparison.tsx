import { useEffect, useState } from "react";
import { fetchChartKlines } from "@/lib/binance/api";
import { LineChart, Line, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer } from "recharts";
import type { TerminalRow } from "./types";

const COLORS = ["#38bdf8", "#a78bfa", "#34d399", "#fbbf24", "#fb7185", "#94a3b8"];
type Point = { t: number; [symbol: string]: number };
export function AltcoinComparison({ rows, onSelect }: { rows: TerminalRow[]; onSelect: (symbol: string) => void }) {
  const ranked = rows.filter((r) => r.baseAsset !== "BTC" && r.relPerf !== null).sort((a,b) => (b.relPerf ?? 0) - (a.relPerf ?? 0));
  const [selection, setSelection] = useState("");
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; points: Point[]; symbols: string[]; failed: string[] } | null>(null);
  const [all, setAll] = useState(false);
  const key = selection;
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const symbols = key.split(",");
    void (async () => {
      const end = Math.floor(Date.now() / 900000) * 900000;
      const start = end - 16 * 900000;
      const points: Point[] = Array.from({ length: 16 }, (_, i) => ({ t: start + i * 900000 }));
      const ok: string[] = [];
      const failed: string[] = [];
      for (const symbol of symbols) {
        if (controller.signal.aborted) return;
        try {
          const bars = await fetchChartKlines(symbol, "15m", controller.signal);
          const map = new Map(bars.map((b) => [b.openTime, b]));
          const first = map.get(start);
          if (!first || first.open <= 0 || points.some((p) => !map.has(p.t))) { failed.push(symbol); continue; }
          for (const p of points) p[symbol] = ((map.get(p.t)?.close ?? first.open) / first.open - 1) * 100;
          ok.push(symbol);
        } catch { failed.push(symbol); }
      }
      if (!controller.signal.aborted) setResult({ key, points, symbols: ok, failed });
    })();
    return () => controller.abort();
  }, [key, revision]);
  const current = result?.key === key ? result : null;
  return (
    <section className="space-y-3 border-b p-3">
      <h3 className="text-sm font-semibold">Altcoin Strength Comparison</h3>
      <p className="text-xs text-muted-foreground">All matching altcoins ranked by rolling 24h performance vs BTC (not a win probability). Compare top five using closed 15m candles over four hours. Missing flow is not zero.</p>
      <button type="button" className="rounded border px-3 py-1 text-xs" disabled={!ranked.length} onClick={() => { setResult(null); setRevision(v => v + 1); setSelection([...ranked.slice(0,5).map(r => r.symbol), "BTCUSDT"].join(",")); }}>Compare top 5 + BTC</button>
      {key && !current && <p className="text-xs">Loading comparison…</p>}
      {current && <div className="h-64 min-w-0"><ResponsiveContainer width="100%" height="100%"><LineChart data={current.points}><XAxis dataKey="t" tickFormatter={(t: number) => new Date(t).toISOString().slice(11,16)} /><YAxis unit="%" /><Tooltip labelFormatter={(t) => new Date(Number(t)).toISOString()} /><Legend />{current.symbols.map((s,i) => <Line key={s} dataKey={s} stroke={COLORS[i % COLORS.length]} dot={false} isAnimationActive={false} />)}</LineChart></ResponsiveContainer></div>}
      {current && <p className="text-xs text-muted-foreground">Snapshot of selected coins; refresh comparison after changing filters. UTC. {current.failed.length ? "Unavailable: " + current.failed.join(", ") : ""}</p>}
      <div className="max-h-72 overflow-auto"><table className="w-full text-left text-xs"><thead><tr><th>Rank / Coin</th><th>vs BTC 24h</th><th>Flow</th><th>Chart</th></tr></thead><tbody>{ranked.slice(0, all ? ranked.length : 10).map((r,i) => <tr key={r.symbol} className="border-t"><td>{i+1}. {r.symbol}</td><td>{r.relPerf?.toFixed(2)} pp</td><td>{r.flow?.oi && r.flow?.fut && r.flow?.spot ? "Available" : "Incomplete"}</td><td><button type="button" className="underline" onClick={() => onSelect(r.symbol)}>View chart</button></td></tr>)}</tbody></table></div>
      <button type="button" className="text-xs underline" onClick={() => setAll(v => !v)}>{all ? "Show top 10" : "Show all " + ranked.length}</button>
    </section>
  );
}
