import {describe,it,expect} from "vitest";
import {volumeBurst,alignedOi,burstStatus} from "./burst";
import type {Kline,OiPoint} from "./parse";
const ms=900000;
const make=(ratios:number[],jump=false):Kline[]=>Array.from({length:23},(_,i)=>({openTime:i*ms,closeTime:(i+1)*ms-1,open:100,close:i===22&&jump?105:100.1,high:i===22&&jump?106:100.5,low:99.5,quoteVolume:100*(i>=20?ratios[i-20]:1),takerBuyQuote:60*(i>=20?ratios[i-20]:1)}));
describe("early volume burst",()=>{
 it("detects the first of last 3 without inflating baseline",()=>{const b=volumeBurst(make([1,3,2]),23*ms)!;expect(b.count).toBe(2);expect(b.peak).toBe(3);expect(b.average).toBe(100);expect(b.start).toBe(21*ms);expect(b.expanded).toBe(false);expect(burstStatus(b,1,.1)).toBe("Early bullish watch");});
 it("excludes forming candles and rejects data gaps",()=>{expect(volumeBurst(make([1,1,5]),22*ms)).toBeNull();expect(volumeBurst(make([1,3,2]).filter((_,i)=>i!==10),23*ms)).toBeNull();});
 it("flags expanded rather than early, even after a wick",()=>{expect(burstStatus(volumeBurst(make([1,3,5],true),23*ms)!,2,.1)).toBe("Already expanded");});
 it("does not confirm missing OI and aligns exact boundaries",()=>{const b=volumeBurst(make([1,3,2]),23*ms)!;expect(burstStatus(b,null,.2)).toBe("Awaiting OI");const pts=[{t:b.start,oi:100,oiValue:100},{t:b.end,oi:102,oiValue:102}] as OiPoint[];expect(alignedOi(pts,b.start,b.end,ms)).toBeCloseTo(2);expect(alignedOi(pts,b.start,b.end+ms,ms)).toBeNull();});
});