import {useEffect,useMemo,useState} from "react";
import {burstStatus} from "@/lib/binance/burst";
import {RADAR_WINDOWS} from "@/lib/binance/radar";
import {useNow} from "@/lib/clock";
import type {Radar} from "./useRadar";
type Protocol={symbol:string;protocol:string;tvl:number;change1d:number|null;change7d:number|null;url:string};
type Group={name:string;fundamentals?:Protocol[]};
type Onchain={groups:Group[];fundamentalAt?:number|null;fundamentalError?:string|null;sources?:{llamaFees?:{data?:{slug:string;fees24h:number|null;fees7d:number|null}[]|null}}};
const pct=(v:number|null|undefined)=>v==null?"N/A":(v>0?"+":"")+v.toFixed(2)+"%";
const usd=(v:number|null|undefined)=>v==null?"N/A":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",notation:"compact"}).format(v);
const stamp=(v:number)=>new Date(v).toLocaleString("en-GB",{timeZone:"Asia/Taipei",hour12:false});
export function VolumeBurstPanel({radar,total,auto,onSelect}:{radar:Radar;total:number;auto:boolean;onSelect:(s:string)=>void}){
 const now=useNow();
 const [query,setQuery]=useState("");
 const [min,setMin]=useState("2");
 const [showExpanded,setShowExpanded]=useState(false);
 const [chosen,setChosen]=useState<string|null>(null);
 const [chain,setChain]=useState<Onchain|null>(null);
 const [chainError,setChainError]=useState<string|null>(null);
 const win=RADAR_WINDOWS.find(w=>w.id===radar.winId)!;
 useEffect(()=>{
   let alive=true;let busy=false;const ctrl=new AbortController();
   async function load(){
    if(busy)return;busy=true;
    try{const r=await fetch("/api/pnz-narrative",{signal:ctrl.signal,cache:"no-store"});const body=await r.json();if(!r.ok||!body.snapshot)throw Error(body.error??"Source unavailable");if(alive){setChain(body.snapshot);setChainError(null);}}
    catch(e){if(alive)setChainError(e instanceof Error?e.message:"Source unavailable");}finally{busy=false;}
   }
   void load();const id=setInterval(()=>void load(),60000);
   return()=>{alive=false;ctrl.abort();clearInterval(id);};
 },[]);
 const all=useMemo(()=>Object.values(radar.entries).flatMap(e=>{
   const b=e.m?.burst;if(!b||now===0||now-b.end>2*win.ms)return [];
   const deep=e.deepFor===e.m?.candleClose?e.deep:null;
   const oi=deep?.burstOi??null,spot=deep?.burstSpotCvd??null;
   return [{e,b,oi,spot,status:burstStatus(b,oi,spot)}];
 }),[radar.entries,now,win.ms]);
 const order=(s:string)=>s==="Early bullish watch"?4:s==="Futures buildup watch"?3:s==="Awaiting OI"?2:s==="Already expanded"?0:1;
 const rows=all.filter(x=>x.b.peak>=Math.max(2,Number(min)||2)&&(showExpanded||!x.b.expanded)&&x.e.symbol.includes(query.toUpperCase())).sort((a,b)=>order(b.status)-order(a.status)||b.b.peak-a.b.peak);
 const selected=rows.find(x=>x.e.symbol===chosen)??rows[0];
 const context=selected?chain?.groups.flatMap(g=>(g.fundamentals??[]).filter(p=>p.symbol+"USDT"===selected.e.symbol).map(p=>({...p,sector:g.name})))??[]:[];
 const unique=[...new Map(context.map(p=>[p.url,p])).values()];
 return <section className="space-y-3">
  <div className="rounded border p-3"><h2 className="font-mono text-lg font-bold text-brand">EARLY VOLUME BURST</h2>
   <p className="text-xs text-muted-foreground">Find unusual futures quote-volume in the last 1–3 closed candles before large expansion. Shared Binance scan · no additional per-contract requests.</p>
   <div className="my-3 flex flex-wrap items-center gap-2">{RADAR_WINDOWS.map(w=><button key={w.id} aria-pressed={w.id===radar.winId} className={"rounded border px-3 py-1 text-xs "+(w.id===radar.winId?"border-brand text-brand":"")} onClick={()=>radar.setWinId(w.id)}>{w.id}</button>)}
    <label className="flex items-center gap-1 text-xs">Min peak RVOL <input type="number" min="2" step=".5" value={min} onChange={e=>setMin(e.target.value)} className="w-16 rounded border bg-background p-1"/></label>
    <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={showExpanded} onChange={e=>setShowExpanded(e.target.checked)}/> Include already expanded</label></div>
   <input className="w-full rounded border bg-background p-2 text-sm" placeholder="Search contract, e.g. HEMI" value={query} onChange={e=>setQuery(e.target.value)}/>
   <p className="mt-2 text-xs text-muted-foreground">{Object.keys(radar.entries).length}/{total} scanned · {all.length} recent bursts · {rows.length} displayed · {radar.pass.completed} full passes · {auto?"Auto scan while visible":"Paused"}. {radar.scanNote??""}</p>
   <details className="mt-2 text-xs text-muted-foreground"><summary>Detection rules</summary><p>Baseline = average quote volume of 20 closed candles before last 3. Trigger = any of last 3 at least 2× baseline. Burst window begins at first qualifying candle. Already expanded if absolute high/low excursion from trigger open ≥3% or ≥4× baseline mean range. OI measured in base units at exact burst boundaries; missing OI or spot coverage stays N/A. Early bullish watch requires OI ≥+0.5%, futures and spot CVD positive, nonnegative price move, and no expansion. Heuristic, not a forecast.</p></details>
  </div>
  <div className="overflow-x-auto rounded border"><table className="w-full whitespace-nowrap text-left text-xs font-mono"><thead className="border-b text-muted-foreground"><tr>{["Contract","Flag","Burst bars","RVOL last 3","Peak RVOL","Move","Max excursion","OI Δ burst","Fut CVD share","Spot CVD share","Quote volume","Candle close","Chart"].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead><tbody>{rows.map(x=><tr className="border-b" key={x.e.symbol}><td className="p-2"><button className="font-semibold text-brand underline" onClick={()=>setChosen(x.e.symbol)}>{x.e.symbol}</button></td><td className={"p-2 "+(x.status==="Early bullish watch"?"text-up":x.b.expanded?"text-warn":"")}>{x.status}</td><td className="p-2">{x.b.count}</td><td className="p-2">{x.b.ratios.map(v=>v.toFixed(1)+"×").join(" / ")}</td><td className="p-2">{x.b.peak.toFixed(2)}×</td><td className="p-2">{pct(x.b.move)}</td><td className="p-2">{pct(x.b.excursion)}</td><td className="p-2">{pct(x.oi)}</td><td className="p-2">{pct(x.b.cvd==null?null:x.b.cvd*100)}</td><td className="p-2">{pct(x.spot==null?null:x.spot*100)}</td><td className="p-2">{usd(x.b.volume)}</td><td className="p-2">{stamp(x.b.end)}</td><td className="p-2"><button className="underline text-brand" onClick={()=>onSelect(x.e.symbol)}>Open chart</button></td></tr>)}</tbody></table>{!rows.length&&<p className="p-4 text-sm text-muted-foreground">No recent matching bursts yet. Scan coverage and filters above.</p>}</div>
  {selected&&<div className="rounded border p-3"><h3 className="font-semibold">{selected.e.symbol} · On-chain context</h3><p className="text-xs text-muted-foreground">DefiLlama mapped protocol only, not exchange CVD or token transfers. Updates slower than candles; never treated as a 15m confirmation. {chain?.fundamentalAt?"Fetched "+stamp(chain.fundamentalAt):"No verified timestamp"}{chainError?" · "+chainError:""}{chain?.fundamentalError?" · "+chain.fundamentalError:""}</p>
   {unique.length?unique.map(p=>{const fee=chain?.sources?.llamaFees?.data?.find(f=>f.slug===p.url.split("/").at(-1));return <div key={p.url} className="mt-2 rounded border p-2 text-xs"><a className="font-semibold underline" href={p.url} target="_blank" rel="noreferrer">{p.protocol}</a> · {p.sector}<div>TVL {usd(p.tvl)} · 24h TVL {pct(p.change1d)} · 7d TVL {pct(p.change7d)}</div><div>24h protocol fees {usd(fee?.fees24h)} · 7d {usd(fee?.fees7d)}</div></div>}):<p className="mt-2 text-sm text-muted-foreground">N/A — no verified token-to-protocol mapping or live response. Coin-level DEX trades, whale transfers and active addresses are not connected.</p>}
  </div>}
  <p className="text-xs text-muted-foreground">OI increases do not identify longs by themselves. No order execution. Signal accuracy not backtested.</p>
 </section>;
}
