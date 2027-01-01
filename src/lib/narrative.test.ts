import { describe, expect, it } from "vitest";
import { GROUPS, point, windowAt, historyTimes, coinMetrics, priceHistory, type Bar } from "./narrative.server";
const H=3600000;
const end=60*H;
function make(ret:number,delta:number,vol=100):Bar[]{
 return Array.from({length:60},(_,i)=>({t:(i+1)*H,open:100,close:100+ret,vol,delta}));
}
describe("narrative rotation",()=>{
 it("computes signed spot delta and rolling volume",()=>{
  expect(windowAt(make(2,30),end,4)).toEqual({ret:expect.closeTo(2),vol:400,delta:120});
 });
 it("rejects missing or non-contiguous candles",()=>{
  expect(windowAt(make(2,30).filter(b=>b.t!==end-H),end,4)).toBeNull();
 });
 it("does not manufacture scores without BTC or minimum sector coverage",()=>{
  const g=GROUPS[0];
  expect(point(g,new Map(),end)).toBeNull();
  expect(point(g,new Map([["BTC",make(0,0)],[g.symbols[0],make(2,30)]]),end)).toBeNull();
 });
 it("ranks buy pressure and outperformance above sell pressure",()=>{
  const g=GROUPS[0];
  const positive=new Map<string,Bar[]>([["BTC",make(0,0)],...g.symbols.map(s=>[s,make(3,50)] as [string,Bar[]])]);
  const negative=new Map<string,Bar[]>([["BTC",make(0,0)],...g.symbols.map(s=>[s,make(-3,-50)] as [string,Bar[]])]);
  expect(point(g,positive,end)!.score).toBeGreaterThan(point(g,negative,end)!.score);
  expect(point(g,positive,end)!.breadth).toBe(100);
  expect(point(g,negative,end)!.delta).toBeLessThan(0);
 });
});

describe("narrative period and directory",()=>{
 it("returns real 24h, 7d and 30d history spans",()=>{
  for(const [p,hours,count] of [["1D",24,25],["1W",168,43],["1M",720,31]] as const){const t=historyTimes(end,p);expect(t.length).toBe(count);expect(t.at(-1)).toBe(end);expect(t.at(0)).toBe(end-hours*H);}
 });
 it("keeps a missing coin in the directory without inventing metrics",()=>{
  expect(coinMetrics("ONDO",new Map(),end,"1M")).toEqual({symbol:"ONDO",ret:null,delta:null,volume:null,relative:null,hasRecentData:false});
 });
 it("computes 30-day delta from complete hourly data and rejects incomplete history",()=>{
  const bars:Bar[]=Array.from({length:720},(_,i)=>({t:(i+1)*H,open:100,close:101,vol:100,delta:10}));
  const data=new Map([["ONDO",bars],["BTC",bars]]);
  expect(coinMetrics("ONDO",data,720*H,"1M").delta).toBe(7200);
  expect(coinMetrics("ONDO",data,719*H,"1M").delta).toBeNull();
 });
});

describe("separate price performance",()=>{
 it("uses a fixed complete cohort and starts at zero",()=>{
  const g=GROUPS[0];
  const bars:Bar[]=Array.from({length:60},(_,i)=>({t:(i+1)*H,open:100,close:110,vol:100,delta:5}));
  const data=new Map(g.symbols.map(s=>[s,bars] as [string,Bar[]]));
  const p=priceHistory(g,data,end,"1D");
  expect(p.history[0].ret).toBe(0);expect(p.ret).toBeCloseTo(10);
  expect(p.coverage).toBe(g.symbols.length);expect(p.volumeChange).toBe(0);
 });
 it("does not substitute zero for a missing basket or insufficient volume history",()=>{
  expect(priceHistory(GROUPS[0],new Map(),end,"1D").ret).toBeNull();
  expect(priceHistory(GROUPS[0],new Map(),end,"1M").volumeChange).toBeNull();
 });
});
