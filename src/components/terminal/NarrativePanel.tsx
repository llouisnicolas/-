import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
type Headline={title:string;url:string;time:number};
type Point={time:number;score:number;relative:number;breadth:number;relativeVolume:number;pressure:number;delta:number;day:number|null;coverage:number;coins:{symbol:string;ret:number;delta:number}[]};
type Group={name:string;total:number;history:Point[];latest:Point|null;change:number|null;status:string;news:Headline[]|null};
type Snapshot={fetchedAt:number;candleEnd:number;groups:Group[];newsCount:number|null;newsError:string|null;redditStatus:string};
const COLORS=["#ef4444","#eab308","#22c55e","#38bdf8","#a78bfa","#fb923c","#f472b6"];
const fmt=(n:number|null|undefined,d=1)=>n==null?"N/A":n.toFixed(d);
const money=(n:number|null|undefined)=>n==null?"N/A":new Intl.NumberFormat("en-US",{notation:"compact",maximumFractionDigits:2,signDisplay:"always"}).format(n)+" USDT";
const time=(n:number)=>new Date(n).toLocaleString("en-GB",{timeZone:"Asia/Taipei",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
export function NarrativePanel(){
  const [snap,setSnap]=useState<Snapshot|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [selected,setSelected]=useState<string|null>(null);
  useEffect(()=>{
    let alive=true,busy=false;
    let ctrl:AbortController|null=null;
    async function load(){
      if(busy)return;
      busy=true;ctrl=new AbortController();
      try{
        const res=await fetch("/api/pnz-narrative",{signal:ctrl.signal,cache:"no-store"});
        const data=await res.json() as {snapshot:Snapshot|null;error:string|null};
        if(!alive)return;
        if(data.snapshot)setSnap(data.snapshot);
        setError(data.error??(!res.ok?"Collector unavailable":null));
      }catch(e){if(alive)setError(e instanceof Error?e.message:"Collector unavailable");}
      finally{busy=false;}
    }
    void load();
    const id=setInterval(()=>void load(),60000);
    return()=>{alive=false;ctrl?.abort();clearInterval(id);};
  },[]);
  const groups=useMemo(()=>[...(snap?.groups??[])].sort((a,b)=>(b.change??-Infinity)-(a.change??-Infinity)),[snap]);
  const chart=useMemo(()=>{
    if(!snap)return [];
    const map=new Map<number,Record<string,number>>();
    for(const g of snap.groups)for(const p of g.history){
      const row=map.get(p.time)??{time:p.time};row[g.name]=p.score;map.set(p.time,row);
    }
    return [...map.values()].sort((a,b)=>a.time-b.time);
  },[snap]);
  const focus=groups.find(g=>g.name===selected)??groups[0];
  return <section className="space-y-4">
    <div className="rounded-md border p-3">
      <h2 className="font-mono text-lg font-semibold text-brand">NARRATIVE INTELLIGENCE</h2>
      <p className="text-xs text-muted-foreground">Automatic 15-minute server collection · 1h closed candles · 4h rotation signal · rolling 24h news and spot delta · Taiwan time</p>
      {snap&&<p className="mt-2 text-xs">Last successful scan: {time(snap.fetchedAt)} · Candle end: {time(snap.candleEnd)} {Date.now()-snap.fetchedAt>30*60000?" · STALE":""}</p>}
      {error&&<p role="alert" className="mt-2 text-sm text-down">Scan issue: {error}. {snap?"Showing last successful data.":"No live data."}</p>}
    </div>
    {!snap?<p className="text-sm text-muted-foreground">{error?"Waiting for the next automatic attempt.":"Collecting live sector data…"}</p>:<>
      <div className="rounded-md border p-3">
        <h3 className="mb-2 text-sm font-semibold">24h Narrative rotation · market momentum score (0–100)</h3>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chart} margin={{top:8,right:12,left:-16,bottom:4}}>
              <CartesianGrid stroke="#444" strokeDasharray="3 3"/>
              <XAxis dataKey="time" tickFormatter={(n:number)=>new Date(n).toLocaleTimeString("en-GB",{timeZone:"Asia/Taipei",hour:"2-digit",minute:"2-digit"})} tick={{fill:"#aaa",fontSize:10}} minTickGap={30}/>
              <YAxis domain={[0,100]} tick={{fill:"#aaa",fontSize:10}}/>
              <Tooltip labelFormatter={v=>time(Number(v))} contentStyle={{background:"#111",border:"1px solid #444",color:"#fff"}}/>
              {snap.groups.map((g,i)=><Line key={g.name} dataKey={g.name} stroke={COLORS[i%COLORS.length]} strokeWidth={selected===g.name?3:1.8} dot={false} connectNulls={false} hide={selected!==null&&selected!==g.name}/>)}
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <button className="rounded border px-2 py-1" onClick={()=>setSelected(null)}>All</button>
          {snap.groups.map((g,i)=><button key={g.name} className="rounded border px-2 py-1" style={{color:COLORS[i%COLORS.length]}} onClick={()=>setSelected(g.name)}>{g.name}</button>)}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Historical score uses Binance spot data only, not Kaito mindshare. Missing candles are excluded; membership may differ over time.</p>
      </div>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full whitespace-nowrap text-left font-mono text-xs">
          <thead className="border-b text-muted-foreground"><tr>{["Narrative","Score","4h Δ score","Status","4h spot delta","24h spot delta","RS vs BTC (4h)","Relative vol.","Breadth","Coverage","News 24h"].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead>
          <tbody>{groups.map(g=><tr key={g.name} className="border-b hover:bg-muted/30">
            <td className="p-2"><button className="font-semibold text-brand" onClick={()=>setSelected(g.name)}>{g.name}</button></td>
            <td className="p-2">{fmt(g.latest?.score)}</td><td className="p-2">{fmt(g.change)}</td>
            <td className={g.status==="Early rotation"?"p-2 font-bold text-up":"p-2"}>{g.status}</td>
            <td className="p-2">{money(g.latest?.delta)}</td><td className="p-2">{money(g.latest?.day)}</td>
            <td className="p-2">{fmt(g.latest?.relative)} pp</td><td className="p-2">{fmt(g.latest?.relativeVolume)}x</td>
            <td className="p-2">{fmt(g.latest?.breadth,0)}%</td><td className="p-2">{g.latest?.coverage??0}/{g.total}</td>
            <td className="p-2">{g.news?.length??"N/A"}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="rounded-md border p-3">
        <h3 className="font-semibold">{focus?.name??"Narrative"} · CoinDesk catalysts</h3>
        <p className="text-xs text-muted-foreground">Headlines matched by sector keywords; not verified bullish sentiment or fundamental valuation. {snap.newsError?"RSS unavailable: "+snap.newsError:"RSS headlines within 24h: "+snap.newsCount} · Reddit: {snap.redditStatus}</p>
        {focus?.news?.length?<ul className="mt-2 space-y-2 text-sm">{focus.news.map(n=><li key={n.url}><a className="underline" href={n.url} target="_blank" rel="noreferrer">{n.title}</a><span className="ml-2 text-xs text-muted-foreground">{time(n.time)}</span></li>)}</ul>:<p className="mt-2 text-sm text-muted-foreground">{focus?.news===null?"News unavailable":"No matching headlines in fetched feed."}</p>}
        <h4 className="mt-3 text-sm font-semibold">Tracked coins · 4h</h4>
        <div className="flex flex-wrap gap-2">{focus?.latest?.coins.map(c=><span key={c.symbol} className="rounded border p-2 text-xs">{c.symbol}: {fmt(c.ret)}% · {money(c.delta)}</span>)}</div>
      </div>
      <p className="text-xs text-muted-foreground">Spot delta = aggressive buy quote volume minus aggressive sell quote volume, not actual capital deposits or net exchange flows. Curated Binance spot baskets only. Early rotation is a heuristic watch signal, not a pump prediction. No trades are placed.</p>
    </>}
  </section>;
}
