import type { Kline } from "@/lib/binance/parse";
import type { TerminalRow } from "./types";

export function technical(bars: Kline[], now: number) {
  const b = bars.filter(k => k.closeTime < now).slice(-48);
  if (b.length < 48 || now - b[47].closeTime > 1800000 || b.some((k,i) => i > 0 && k.openTime - b[i-1].openTime !== 900000)) return null;
  const recent = b.slice(-24), prior = b.slice(0,24);
  const high = Math.max(...recent.map(k => k.high)), low = Math.min(...recent.map(k => k.low));
  const ph = Math.max(...prior.map(k => k.high)), pl = Math.min(...prior.map(k => k.low));
  const trend = high > ph && low > pl ? "Bullish" : high < ph && low < pl ? "Bearish" : "Neutral";
  const hi = recent.findIndex(k => k.high === high), lo = recent.findIndex(k => k.low === low);
  const last = b[47].close;
  const direction = trend === "Bullish" && lo < hi ? 1 : trend === "Bearish" && hi < lo ? -1 : 0;
  const entry = direction === 1 ? high - .618*(high-low) : direction === -1 ? low + .618*(high-low) : null;
  const stop = direction === 1 ? low*.999 : direction === -1 ? high*1.001 : null;
  const target = direction === 1 ? high*.999 : direction === -1 ? low*1.001 : null;
  const rr = entry !== null && stop !== null && target !== null && entry !== stop ? Math.abs(target-entry)/Math.abs(entry-stop) : null;
  return {trend,high,low,last,entry,stop,target,rr};
}

export function strength(row: TerminalRow, tf: string) {
  const f = row.flow;
  if (tf !== "15m" || !f?.fut || !f.spot || !f.oi || row.relPerf === null || row.fundingRate === null || f.fut.volume <= 0 || f.spot.volume <= 0 || f.fut.volChangePct === null || f.fut.pricePct === null) return null;
  const clamp = (x:number) => Math.max(-1,Math.min(1,x));
  const direction = Math.sign(f.fut.pricePct);
  return Math.round(50 + 50*(.25*clamp(row.relPerf/5)+.25*clamp(f.spot.cvd/f.spot.volume/.15)+.20*clamp(f.fut.cvd/f.fut.volume/.15)+.15*direction*clamp(f.oi.pct/2)+.10*direction*clamp(f.fut.volChangePct/100)-.05*clamp(row.fundingRate/.0005)));
}
