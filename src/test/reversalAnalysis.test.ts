import { describe, expect, it } from "vitest";
import { reversal, intervalMs, combinedReversalScore, type ReversalTimeframe } from "@/components/terminal/reversalAnalysis";
import type { Kline } from "@/lib/binance/parse";

function sample(tf: ReversalTimeframe): {bars: Kline[];now:number} {
 const step=intervalMs(tf);
 const bars=Array.from({length:100},(_,i)=>{
  // A declining but oscillating series produces a non-degenerate Stoch RSI.
  const close=i===99?100-98*.5+3*Math.sin(98/4)+.15:100-i*.5+3*Math.sin(i/4);
  return {openTime:i*step,closeTime:(i+1)*step-1,open:close,high:close+.1,low:close-.1,close,quoteVolume:1000,takerBuyQuote:500};
 });
 return {bars,now:99*step+step/2};
}

describe("Early Reversal multi-timeframe",()=>{
 it("uses the correct 4H and 15M candle spacing",()=>{
  for(const tf of ["4h","15m"] as const){
   const {bars,now}=sample(tf);
   const hit=reversal(bars,now,3,5,tf);
   expect(hit).not.toBeNull();
   expect(hit?.slope).toBeGreaterThan(0);
   expect(hit?.provisional).toBe(true);
   expect(hit?.history).toHaveLength(24);
   expect(reversal(bars,now,3,5,tf==="4h"?"15m":"4h")).toBeNull();
  }
 });
 it("rejects stale and missing candle data",()=>{
  const {bars,now}=sample("15m");
  expect(reversal(bars,now+intervalMs("15m"),3,5,"15m")).toBeNull();
  expect(reversal(bars.filter((_,i)=>i!==80),now,3,5,"15m")).toBeNull();
 });
 it("rejects a price that is already extended",()=>{
  const {bars,now}=sample("15m");
  bars[99]={...bars[99],close:70,high:70};
  expect(reversal(bars,now,3,1.5,"15m")).toBeNull();
 });
 it("reserves 15 points for a 15M trigger and does not reward missing data",()=>{
  expect(combinedReversalScore(60,60,40)).toBe(100);
  expect(combinedReversalScore(60,null,40)).toBe(85);
  expect(combinedReversalScore(0,0,0)).toBe(0);
 });
});
