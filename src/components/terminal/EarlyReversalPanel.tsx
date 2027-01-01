import {useEffect,useRef,useState} from "react";
import {fetchChartKlines,fetchFlow} from "@/lib/binance/api";
import {timeframeById} from "@/lib/binance/calc";
import {reversal,flowScore,combinedReversalScore,type ReversalTimeframe} from "./reversalAnalysis";
import type {TerminalRow} from "./types";
import {LineChart,Line,XAxis,YAxis,Tooltip,ResponsiveContainer} from "recharts";

type Mode="4h"|"15m"|"multi";
type Signal=NonNullable<ReturnType<typeof reversal>>;
type Hit={symbol:string;at:number;signal:Signal;trigger:Signal|null;triggerUnavailable:boolean;flow:ReturnType<typeof flowScore>;funding:number|null;mode:Mode};
const modes:{id:Mode;label:string}[]=[{id:"4h",label:"4H Early Reversal"},{id:"15m",label:"15M Fast Reversal"},{id:"multi",label:"4H + 15M Confirmation"}];
const score=(h:Hit)=>h.mode==="multi"?combinedReversalScore(h.signal.base,h.trigger?.base??null,h.flow.score):h.signal.base+h.flow.score;
const timeframe=(m:Mode):ReversalTimeframe=>m==="15m"?"15m":"4h";
const status=(s:Signal)=>s.provisional?"forming":"closed";

export function EarlyReversalPanel({rows,onSelect}:{rows:TerminalRow[];onSelect:(s:string)=>void}){
 const [mode,setMode]=useState<Mode>("4h");
 const [hits,setHits]=useState<Hit[]>([]),[busy,setBusy]=useState(false),[progress,setProgress]=useState("Not scanned"),[query,setQuery]=useState(""),[minVol,setMinVol]=useState(50),[draw,setDraw]=useState(10),[bounce,setBounce]=useState(5),[fastDraw,setFastDraw]=useState(3),[fastBounce,setFastBounce]=useState(1.5),[selected,setSelected]=useState("");
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 const invalidate=()=>{setHits([]);setSelected("");setProgress("Settings changed · rescan required");};
 const selectMode=(m:Mode)=>{if(m!==mode){setMode(m);invalidate();}};
 const scan=async()=>{
  if(controller.current)return;
  const c=new AbortController();controller.current=c;setBusy(true);setHits([]);setSelected("");setProgress("Scanning…");
  const universe=rows.filter(r=>(r.quoteVolume??0)>=minVol*1e6);
  const tf=timeframe(mode);
  let done=0,failed=0,oscillatorCandidates=0,triggerErrors=0;const found:Hit[]=[];
  try{
   for(let i=0;i<universe.length&&!c.signal.aborted;i+=6){
    await Promise.all(universe.slice(i,i+6).map(async row=>{
     try{
      const bars=await fetchChartKlines(row.symbol,tf,c.signal);
      const signal=reversal(bars,Date.now(),mode==="15m"?fastDraw:draw,mode==="15m"?fastBounce:bounce,tf);if(!signal)return;
      oscillatorCandidates++;
      let trigger:Signal|null=null,triggerUnavailable=false;
      if(mode==="multi"){
       try{
        const fast=await fetchChartKlines(row.symbol,"15m",c.signal);
        trigger=reversal(fast,Date.now(),0,fastBounce,"15m",true);
       }catch{triggerErrors++;triggerUnavailable=true;}
      }
      if(c.signal.aborted)return;
      const f=await fetchFlow([row.symbol],timeframeById("15m"),c.signal,()=>{});
      const at=Date.now();found.push({symbol:row.symbol,at,signal,trigger,triggerUnavailable,flow:flowScore(f.bySymbol[row.symbol],row.fundingRate,at),funding:row.fundingRate,mode});
     }catch{if(!c.signal.aborted)failed++;}finally{done++;}
    }));
    if(!c.signal.aborted){setHits([...found]);setProgress(done+"/"+universe.length+" scanned · "+failed+" failed · "+oscillatorCandidates+" oscillator candidates"+(mode==="multi"?" · "+triggerErrors+" trigger errors":""));}
   }
   if(!universe.length)setProgress("No contracts meet the minimum volume");
  }finally{if(controller.current===c){controller.current=null;setBusy(false);if(c.signal.aborted)setProgress("Cancelled · partial results");}}
 };
 const ranked=hits.filter(h=>h.flow.coverage>=4&&h.symbol.includes(query.toUpperCase())).sort((a,b)=>Number(!!b.trigger)-Number(!!a.trigger)||score(b)-score(a)||a.symbol.localeCompare(b.symbol)).slice(0,20);
 const active=hits.find(h=>h.symbol===selected);
 const fmt=(v:number|null)=>v===null?"N/A":v.toFixed(2);
 const fastSettings=mode==="15m";
 const fields=[{label:"Min 24h volume (M USDT)",value:minVol,set:setMinVol},{label:fastSettings?"15M min drawdown %":"4H min drawdown %",value:fastSettings?fastDraw:draw,set:fastSettings?setFastDraw:setDraw},{label:fastSettings?"15M max rebound %":"4H max rebound %",value:fastSettings?fastBounce:bounce,set:fastSettings?setFastBounce:setBounce},...(mode==="multi"?[{label:"15M trigger max rebound %",value:fastBounce,set:setFastBounce}]:[])];
 const chart=(signal:Signal,tf:string)=><div key={tf}><h3>{active?.symbol} · {tf} oscillator · {status(signal)}</h3><div className="h-56"><ResponsiveContainer width="100%" height="100%"><LineChart data={signal.history}><XAxis dataKey="time" tickFormatter={(t:number)=>new Date(t).toISOString().slice(5,16).replace("T"," ")}/><YAxis domain={[0,100]}/><Tooltip labelFormatter={t=>new Date(Number(t)).toISOString()}/><Line dataKey="rsi" stroke="#fbbf24" dot={false}/><Line dataKey="k" stroke="#38bdf8" dot={false}/><Line dataKey="d" stroke="#f87171" dot={false}/></LineChart></ResponsiveContainer></div></div>;
 return <section className="space-y-3 rounded border p-3"><h2 className="font-mono text-lg text-brand">EARLY REVERSAL · {mode==="multi"?"4H + 15M":mode.toUpperCase()}</h2>
 <div className="flex flex-wrap gap-2">{modes.map(m=><button key={m.id} type="button" aria-pressed={mode===m.id} disabled={busy} className={"rounded border px-3 py-2 text-xs "+(mode===m.id?"border-primary bg-primary text-primary-foreground":"")} onClick={()=>selectMode(m.id)}>{m.label}</button>)}</div>
 <p className="text-xs text-muted-foreground">{mode==="multi"?"4H setup plus 15M oscillator trigger; confirmed triggers rank first, unconfirmed setups remain watch-only. ":mode==="15m"?"Fast 15M RSI / Stoch RSI reversal; higher noise and false-signal risk. ":"4H RSI / Stoch RSI reversal. "}All modes use 15M OI, volume and taker CVD plus funding. Experimental score, not probability. Forming candles can repaint. Manual scan snapshots.</p>
 <div className="flex flex-wrap gap-3 text-xs">{fields.map(f=><label key={f.label}>{f.label}<input className="ml-2 w-20 rounded border bg-background p-1" type="number" min={0} step={0.1} value={f.value} disabled={busy} onChange={e=>{f.set(Math.max(0,Number(e.target.value)));invalidate();}}/></label>)}</div>
 <div className="flex flex-wrap gap-2"><button className="rounded border px-3 py-1" disabled={busy} onClick={()=>void scan()}>Scan liquid contracts</button><button className="rounded border px-3 py-1" disabled={!busy} onClick={()=>controller.current?.abort()}>Cancel</button><input className="rounded border bg-background px-2" placeholder="Search coin" value={query} onChange={e=>setQuery(e.target.value)}/></div>
 <p className="text-xs">{progress} · {hits.filter(h=>h.flow.coverage<4).length} incomplete flow (excluded){mode==="multi"?" · "+hits.filter(h=>h.trigger).length+" 15M trigger candidates":""}</p>
 <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-xs"><thead><tr>{["Rank / Coin","Phase","Score",timeframe(mode).toUpperCase()+" RSI / slope","Stoch K / D",...(mode==="multi"?["15M trigger","15M RSI / slope","15M K / D"]:[]),"Drawdown","Rebound","Vol Δ%","OI Δ%","Spot CVD","Fut CVD","Funding %","Coverage","UTC"].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{ranked.map((h,i)=><tr key={h.symbol} className="border-t">{[<button className="underline" onClick={()=>setSelected(h.symbol)}>{i+1}. {h.symbol}</button>,h.signal.phase+" · "+status(h.signal),Math.round(score(h)),fmt(h.signal.rsi)+" / "+fmt(h.signal.slope),fmt(h.signal.k)+" / "+fmt(h.signal.d),...(mode==="multi"?[h.trigger?"Trigger · "+status(h.trigger):h.triggerUnavailable?"Unavailable · watch":"Not confirmed · watch",h.trigger?fmt(h.trigger.rsi)+" / "+fmt(h.trigger.slope):"—",h.trigger?fmt(h.trigger.k)+" / "+fmt(h.trigger.d):"—"]:[]),fmt(h.signal.drawdown)+"%",fmt(h.signal.rebound)+"%",fmt(h.flow.volume),fmt(h.flow.oi),fmt(h.flow.spot),fmt(h.flow.futures),h.funding===null?"N/A":(100*h.funding).toFixed(4)+"%",h.flow.coverage+"/5",new Date(h.at).toISOString().slice(11,19)].map((v,j)=><td key={j} className="p-2">{v}</td>)}</tr>)}</tbody></table></div>
 {!ranked.length&&!busy&&<p className="text-xs text-muted-foreground">No matching results. Scan or adjust filters; no signal is implied.</p>}
 {active&&<>{chart(active.signal,timeframe(active.mode).toUpperCase())}{active.trigger&&chart(active.trigger,"15M")}<button className="underline" onClick={()=>onSelect(active.symbol)}>Open price chart</button></>}
 </section>;
}
