import type {Kline,OiPoint} from "./parse";
export type Burst={count:number;peak:number;ratios:number[];average:number;move:number;excursion:number;rangeMultiple:number;volume:number;cvd:number|null;start:number;end:number;expanded:boolean};
export function volumeBurst(klines:Kline[],now:number):Burst|null{
 const bars=klines.filter(k=>k.closeTime<now).slice(-23);
 if(bars.length!==23)return null;
 const last=bars[22],ms=last.closeTime-last.openTime+1;
 if(ms<=0||now-last.closeTime>2*ms||bars.some((k,i)=>k.open<=0||k.close<=0||k.high<k.low||k.quoteVolume<0||k.takerBuyQuote<0||k.takerBuyQuote>k.quoteVolume||!Object.values(k).every(Number.isFinite)||k.closeTime-k.openTime+1!==ms||(i>0&&k.openTime!==bars[i-1].closeTime+1)))return null;
 const base=bars.slice(0,20),recent=bars.slice(-3);
 const average=base.reduce((s,k)=>s+k.quoteVolume,0)/20;
 if(average<=0)return null;
 const ratios=recent.map(k=>k.quoteVolume/average);
 const hit=ratios.findIndex(v=>v>=2);
 if(hit<0)return null;
 const first=recent[hit],event=recent.slice(hit);
 const volume=event.reduce((s,k)=>s+k.quoteVolume,0);
 const move=100*(last.close/first.open-1);
 const excursion=Math.max(...event.map(k=>100*Math.max(Math.abs(k.high/first.open-1),Math.abs(k.low/first.open-1))));
 const typical=base.reduce((s,k)=>s+100*(k.high-k.low)/k.close,0)/20;
 if(typical<=0)return null;
 const rangeMultiple=excursion/typical;
 return {count:3-hit,peak:Math.max(...ratios),ratios,average,move,excursion,rangeMultiple,volume,cvd:volume>0?event.reduce((s,k)=>s+2*k.takerBuyQuote-k.quoteVolume,0)/volume:null,start:first.openTime,end:last.closeTime+1,expanded:excursion>=3||rangeMultiple>=4};
}
export function alignedOi(points:OiPoint[],start:number,end:number,ms:number):number|null{
 const at=(t:number)=>points.find(p=>p.t===t);
 const a=at(start),b=at(end);
 if(!a||!b||a.oi<=0||b.oi<=0||!Number.isFinite(a.oi)||!Number.isFinite(b.oi)||end<=start||(end-start)%ms!==0)return null;
 return 100*(b.oi/a.oi-1);
}
export function burstStatus(b:Burst,oi:number|null,spot:number|null){
 if(b.expanded)return "Already expanded";
 if(oi===null)return "Awaiting OI";
 if(b.cvd===null)return "Insufficient CVD";
 if(oi>=0.5&&b.cvd>0&&b.move>=0&&spot!==null&&spot>0)return "Early bullish watch";
 if(oi>=0.5&&b.cvd>0&&b.move>=0)return "Futures buildup watch";
 if(oi>0&&b.cvd<0)return "Sell pressure / OI up";
 if(oi<0)return "OI falling / possible closing";
 return "Volume burst only";
}
