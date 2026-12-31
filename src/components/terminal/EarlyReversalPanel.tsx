import {useEffect,useRef,useState} from "react";
import {fetchChartKlines,fetchFlow} from "@/lib/binance/api";
import {timeframeById} from "@/lib/binance/calc";
import {reversal,flowScore} from "./reversalAnalysis";
import type {TerminalRow} from "./types";
import {LineChart,Line,XAxis,YAxis,Tooltip,ResponsiveContainer} from "recharts";
type Hit={symbol:string;at:number;signal:NonNullable<ReturnType<typeof reversal>>;flow:ReturnType<typeof flowScore>};
export function EarlyReversalPanel({rows,onSelect}:{rows:TerminalRow[];onSelect:(s:string)=>void}){
 const [hits,setHits]=useState<Hit[]>([]),[busy,setBusy]=useState(false),[progress,setProgress]=useState("Not scanned"),[query,setQuery]=useState(""),[minVol,setMinVol]=useState(50),[draw,setDraw]=useState(10),[bounce,setBounce]=useState(5),[selected,setSelected]=useState("");
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 const scan=async()=>{
 if(controller.current)return;
 const c=new AbortController();controller.current=c;setBusy(true);setHits([]);
 const universe=rows.filter(r=>(r.quoteVolume??0)>=minVol*1e6);
 let done=0,failed=0;const found:Hit[]=[];
 try{
 for(let i=0;i<universe.length&&!c.signal.aborted;i+=6){
 await Promise.all(universe.slice(i,i+6).map(async row=>{
 try{
 const bars=await fetchChartKlines(row.symbol,"4h",c.signal);
 const signal=reversal(bars,Date.now(),draw,bounce);if(!signal)return;
 const f=await fetchFlow([row.symbol],timeframeById("15m"),c.signal,()=>{});
 const at=Date.now();found.push({symbol:row.symbol,at,signal,flow:flowScore(f.bySymbol[row.symbol],row.fundingRate,at)});
 }catch{failed++;}finally{done++;}
 }));
 if(!c.signal.aborted){setHits([...found]);setProgress(done+"/"+universe.length+" scanned · "+failed+" failed");}
 }
 }finally{if(controller.current===c){controller.current=null;setBusy(false);if(c.signal.aborted)setProgress("Cancelled · partial results");}}
 };
 const ranked=hits.filter(h=>h.flow.coverage>=4&&h.symbol.includes(query.toUpperCase())).sort((a,b)=>b.signal.base+b.flow.score-a.signal.base-a.flow.score).slice(0,20);
 const active=hits.find(h=>h.symbol===selected);
 const fmt=(v:number|null)=>v===null?"N/A":v.toFixed(2);
 return <section className="space-y-3 rounded border p-3"><h2 className="font-mono text-lg text-brand">4H EARLY REVERSAL</h2><p className="text-xs text-muted-foreground">Pre-breakout watch only. 4H RSI / Stoch RSI + independent 15m OI, volume and taker CVD. Experimental score, not probability. Forming candles can repaint. Manual snapshots; refresh by rescanning.</p>
 <div className="flex flex-wrap gap-3 text-xs">{[{label:"Min 24h volume (M USDT)",value:minVol,set:setMinVol},{label:"Min drawdown %",value:draw,set:setDraw},{label:"Max rebound %",value:bounce,set:setBounce}].map(f=><label key={f.label}>{f.label}<input className="ml-2 w-20 rounded border bg-background p-1" type="number" min={0} value={f.value} disabled={busy} onChange={e=>f.set(Math.max(0,Number(e.target.value)))}/></label>)}</div>
 <div className="flex flex-wrap gap-2"><button className="rounded border px-3 py-1" disabled={busy} onClick={()=>void scan()}>Scan liquid contracts</button><button className="rounded border px-3 py-1" disabled={!busy} onClick={()=>controller.current?.abort()}>Cancel</button><input className="rounded border bg-background px-2" placeholder="Search coin" value={query} onChange={e=>setQuery(e.target.value)}/></div>
 <p className="text-xs">{progress} · {hits.length} oscillator candidates · {hits.filter(h=>h.flow.coverage<4).length} incomplete flow (excluded)</p>
 <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-xs"><thead><tr>{["Rank / Coin","Phase","Score","RSI / slope","Stoch K / D","Drawdown","Rebound","Vol Δ%","OI Δ%","Spot CVD","Fut CVD","Coverage","UTC"].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{ranked.map((h,i)=><tr key={h.symbol} className="border-t">{[<button className="underline" onClick={()=>setSelected(h.symbol)}>{i+1}. {h.symbol}</button>,h.signal.phase+(h.signal.provisional?" · live":" · closed"),Math.round(h.signal.base+h.flow.score),fmt(h.signal.rsi)+" / "+fmt(h.signal.slope),fmt(h.signal.k)+" / "+fmt(h.signal.d),fmt(h.signal.drawdown)+"%",fmt(h.signal.rebound)+"%",fmt(h.flow.volume),fmt(h.flow.oi),fmt(h.flow.spot),fmt(h.flow.futures),h.flow.coverage+"/5",new Date(h.at).toISOString().slice(11,19)].map((v,j)=><td key={j} className="p-2">{v}</td>)}</tr>)}</tbody></table></div>
 {active&&<><h3>{active.symbol} · 4H oscillator snapshot</h3><div className="h-56"><ResponsiveContainer width="100%" height="100%"><LineChart data={active.signal.history}><XAxis dataKey="time" tickFormatter={(t:number)=>new Date(t).toISOString().slice(5,13)}/><YAxis domain={[0,100]}/><Tooltip/><Line dataKey="rsi" stroke="#fbbf24" dot={false}/><Line dataKey="k" stroke="#38bdf8" dot={false}/><Line dataKey="d" stroke="#f87171" dot={false}/></LineChart></ResponsiveContainer></div><button className="underline" onClick={()=>onSelect(active.symbol)}>Open price chart</button></>}
 </section>;
}
