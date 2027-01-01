import type { Kline } from "@/lib/binance/parse";
import type { FlowRow } from "@/lib/binance/api";
const clamp=(x:number)=>Math.max(0,Math.min(1,x));
export function rsiSeries(prices:number[], n=14) {
 const out:number[]=[]; if(prices.length<=n)return out;
 let g=0,l=0; for(let i=1;i<=n;i++){const d=prices[i]-prices[i-1];g+=Math.max(d,0)/n;l+=Math.max(-d,0)/n;}
 const value=()=>l===0?(g===0?50:100):100-100/(1+g/l);
 out.push(value()); for(let i=n+1;i<prices.length;i++){const d=prices[i]-prices[i-1];g=(g*(n-1)+Math.max(d,0))/n;l=(l*(n-1)+Math.max(-d,0))/n;out.push(value());}return out;
}
const avg=(a:number[])=>a.reduce((s,v)=>s+v,0)/a.length;
export type ReversalTimeframe = "4h" | "15m";
export const intervalMs = (tf:ReversalTimeframe) => tf==="4h"?14400000:900000;
export function reversal(bars:Kline[], now:number, minDrawdown=10,maxRebound=5,tf:ReversalTimeframe="4h",triggerOnly=false){
 const step=intervalMs(tf);
 const b=bars.filter(k=>k.openTime<=now).slice(-100);
 if(b.length<60 || now-b[b.length-1].openTime>=step || b.some((k,i)=>i>0&&k.openTime-b[i-1].openTime!==step))return null;
 const r=rsiSeries(b.map(k=>k.close));const raw=r.slice(13).map((v,i)=>{const w=r.slice(i,i+14),lo=Math.min(...w),hi=Math.max(...w);return hi===lo?50:100*(v-lo)/(hi-lo);});
 const ks=raw.slice(2).map((_,i)=>avg(raw.slice(i,i+3)));const ds=ks.slice(2).map((_,i)=>avg(ks.slice(i,i+3)));
 const k=ks[ks.length-1],d=ds[ds.length-1],rsi=r[r.length-1],slope=rsi-r[r.length-2];
 const last=b[b.length-1],recent=b.slice(-12),low=Math.min(...recent.map(x=>x.low)),high=Math.max(...b.slice(-42,-12).map(x=>x.high));
 const drawdown=100*(1-low/high),rebound=100*(last.close/low-1);
 const resistance=Math.max(...b.slice(-7,-1).map(x=>x.high));
 const pumped=rebound>maxRebound||last.close>resistance;
 if(!Number.isFinite(drawdown+rebound+rsi+k+d)||low<=0||drawdown<minDrawdown||pumped||slope<=0||Math.min(...r.slice(-4))>(triggerOnly?55:40)||Math.min(...ks.slice(-4))>(triggerOnly?50:30)||k<=ks[ks.length-2])return null;
 return {rsi,slope,k,d,drawdown,rebound,provisional:last.closeTime>=now,phase:k>=d?"Pre-breakout":"Early watch",base:25*clamp(slope/5)+20*clamp((k-d+10)/20)+15*clamp(drawdown/30),history:b.slice(-24).map((x,i)=>({time:x.openTime,price:x.close,rsi:r[r.length-24+i],k:ks[ks.length-24+i],d:ds[ds.length-24+i]}))};
}
export function flowScore(f:FlowRow|undefined, funding:number|null,now:number){
 const fut=f?.fut,spot=f?.spot,oi=f?.oi;
 const v=fut&&now-fut.to<120000?fut:null;
 const s=spot&&now-spot.to<120000?spot:null;
 const o=oi&&now-oi.to<600000?oi:null;
 const parts=[v?.volChangePct!=null?15*clamp(v.volChangePct/100):null,v&&v.volume>0?5*clamp((v.cvd/v.volume+.1)/.2):null,s&&s.volume>0?5*clamp((s.cvd/s.volume+.1)/.2):null,o&&v?.pricePct!=null?10*clamp(o.pct/2)*clamp(v.pricePct/.5):null,funding!=null?5*clamp((.0005-funding)/.001):null];
 return {score:parts.reduce<number>((a,x)=>a+(x??0),0),coverage:parts.filter(x=>x!==null).length,volume:v?.volChangePct??null,futures:v?.cvd??null,spot:s?.cvd??null,oi:o?.pct??null};
}

/** Multi-timeframe score: 4H setup 45, 15m trigger 15, flow 40. Missing or unconfirmed trigger earns no points. */
export function combinedReversalScore(setupBase:number,triggerBase:number|null,flow:number){
 return .75*setupBase + .25*(triggerBase??0) + flow;
}
