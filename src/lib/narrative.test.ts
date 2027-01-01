import { describe, expect, it } from "vitest";
import { GROUPS, point, windowAt, type Bar } from "./narrative.server";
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
