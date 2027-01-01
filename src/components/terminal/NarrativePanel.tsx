import { NarrativeSources, type Sources } from "./NarrativeSources";
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
type Headline={title:string;url:string;time:number};
type Point={time:number;score:number;relative:number;breadth:number;relativeVolume:number;pressure:number;delta:number;day:number|null;coverage:number;coins:{symbol:string;ret:number;delta:number}[]};
type Period="1D"|"1W"|"1M";
type HistoryPoint={time:number;score:number|null;coverage:number};
type Coin={symbol:string;ret:number|null;delta:number|null;volume:number|null;relative:number|null;hasRecentData:boolean};
type Fundamental={symbol:string;protocol:string;tvl:number;change1d:number|null;change7d:number|null;url:string};
type PricePerformance={history:{time:number;ret:number|null}[];ret:number|null;coverage:number;volumeChange:number|null;volume:number|null};
type Group={priceHistories?:Record<Period,PricePerformance>;name:string;total:number;history:HistoryPoint[];histories?:Record<Period,HistoryPoint[]>;coinLists?:Record<Period,Coin[]>;periodStats?:Record<Period,{scoreChange:number|null;delta:number|null;coverage:number}>;latest:Point|null;change:number|null;status:string;news:Headline[]|null;fundamentals?:Fundamental[]};
type Snapshot={fetchedAt:number;candleEnd:number;groups:Group[];newsCount:number|null;newsError:string|null;redditStatus:string;fundamentalAt?:number|null;fundamentalError?:string|null;sources?:Sources;marketError?:string|null};
const COLORS=["#ef4444","#eab308","#22c55e","#38bdf8","#a78bfa","#fb923c","#f472b6"];
const fmt=(n:number|null|undefined,d=1)=>n==null?"N/A":n.toFixed(d);
const money=(n:number|null|undefined)=>n==null?"N/A":new Intl.NumberFormat("en-US",{notation:"compact",maximumFractionDigits:2,signDisplay:"always"}).format(n)+" USDT";
const time=(n:number)=>new Date(n).toLocaleString("en-GB",{timeZone:"Asia/Taipei",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
export function NarrativePanel(){
  const [snap,setSnap]=useState<Snapshot|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [selected,setSelected]=useState<string|null>(null);
  const [hidden,setHidden]=useState<string[]>([]);
  const [filtersReady,setFiltersReady]=useState(false);
  useEffect(()=>{
    try {
      const raw:unknown=JSON.parse(window.localStorage.getItem("pnz:narrative:hidden:v1")??"[]");
      if(Array.isArray(raw))setHidden(raw.filter((x):x is string=>typeof x==="string"));
    } catch { /* Use default visibility when storage is unavailable. */ }
    setFiltersReady(true);
  },[]);
  useEffect(()=>{
    if(!filtersReady)return;
    try { window.localStorage.setItem("pnz:narrative:hidden:v1",JSON.stringify(hidden)); } catch { /* Filters still work for this session. */ }
  },[hidden,filtersReady]);
  const toggleNarrative=(name:string)=>setHidden(prev=>prev.includes(name)?prev.filter(x=>x!==name):[...prev,name]);
  const [period,setPeriod]=useState<Period>("1D");
  const [metric,setMetric]=useState<"price"|"momentum">("price");
  const [coinSearch,setCoinSearch]=useState("");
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
  const groups=useMemo(()=>[...(snap?.groups??[])].sort((a,b)=>metric==="price"?(b.priceHistories?.[period].ret??-Infinity)-(a.priceHistories?.[period].ret??-Infinity):(b.periodStats?.[period].scoreChange??-Infinity)-(a.periodStats?.[period].scoreChange??-Infinity)),[snap,period,metric]);
  const chart=useMemo(()=>{
    if(!snap)return [];
    const map=new Map<number,Record<string,number|null>>();
    for(const g of snap.groups){
      const points=metric==="price"?(g.priceHistories?.[period].history??[]).map(p=>({time:p.time,value:p.ret})):(g.histories?.[period]??(period==="1D"?g.history:[])).map(p=>({time:p.time,value:p.score}));
      for(const p of points){const row=map.get(p.time)??{time:p.time};row[g.name]=p.value;map.set(p.time,row);}
    }
    return [...map.values()].sort((a,b)=>a.time-b.time);
  },[snap,period,metric]);
  const visibleGroups=groups.filter(g=>!hidden.includes(g.name));
  const focus=visibleGroups.find(g=>g.name===selected)??visibleGroups[0];
  const coins=[...(focus?.coinLists?.[period]??[])].filter(c=>c.symbol.toLowerCase().includes(coinSearch.toLowerCase())).sort((a,b)=>(b.relative??-Infinity)-(a.relative??-Infinity));
  return <section className="space-y-4">
    <div className="rounded-md border p-3">
      <h2 className="font-mono text-lg font-semibold text-brand">NARRATIVE INTELLIGENCE</h2>
      <p className="text-xs text-muted-foreground">Automatic 15-minute server collection · 1h closed candles · 4h rotation signal · rolling 24h news and spot delta · Taiwan time</p>
      {snap&&<p className="mt-2 text-xs">Last successful scan: {time(snap.fetchedAt)} · Candle end: {time(snap.candleEnd)} {Date.now()-snap.fetchedAt>30*60000?" · STALE":""}</p>}
      {snap?.marketError&&<p role="alert" className="mt-2 text-sm text-warn">{snap.marketError}. Other feeds are independent.</p>}
      {error&&<p role="alert" className="mt-2 text-sm text-down">Scan issue: {error}. {snap?"Showing last successful data.":"No live data."}</p>}
    </div>
    {!snap?<p className="text-sm text-muted-foreground">{error?"Waiting for the next automatic attempt.":"Collecting live sector data…"}</p>:<>
      <div className="rounded-md border p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">{metric==="price"?"Spot basket price performance (%)":"PNZ momentum score (0–100)"} · {period}</h3><div role="group" aria-label="Chart history period" className="flex gap-1">{(["1D","1W","1M"] as const).map(p=><button key={p} aria-pressed={period===p} className={"rounded border px-3 py-1 text-xs "+(period===p?"border-brand text-brand font-semibold":"text-muted-foreground")} onClick={()=>setPeriod(p)}>{p}</button>)}</div></div>
        <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Chart metric">
          {(["price","momentum"] as const).map(m=><button key={m} type="button" aria-pressed={metric===m} className={"rounded border px-3 py-1 text-xs "+(metric===m?"border-brand text-brand font-bold":"text-muted-foreground")} onClick={()=>setMetric(m)}>{m==="price"?"Price performance %":"Momentum score"}</button>)}
        </div>
        <p className="mb-2 text-xs text-muted-foreground">{metric==="price"?"Equal-weight tracked Binance spot basket. Not the full CoinGecko category; starts at 0% at the beginning of each period.":"4h composite momentum score, not a price return or net capital inflow."}</p>
        <fieldset className="mb-3 rounded-md border p-2">
          <legend className="px-1 text-xs font-semibold">Visible narratives · {visibleGroups.length}/{groups.length}</legend>
          <div className="mb-2 flex flex-wrap gap-2 text-xs">
            <button type="button" className="rounded border px-2 py-1" onClick={()=>setHidden([])}>Select all</button>
            <button type="button" className="rounded border px-2 py-1" onClick={()=>setHidden(snap.groups.map(g=>g.name))}>Clear all</button>
          </div>
          <div className="flex flex-wrap gap-2">
            {snap.groups.map((g,i)=><label key={g.name} className={"flex cursor-pointer items-center gap-2 rounded border px-2 py-1.5 text-xs "+(hidden.includes(g.name)?"opacity-60":"")}><input type="checkbox" className="size-4 accent-primary" checked={!hidden.includes(g.name)} onChange={()=>toggleNarrative(g.name)}/><span aria-hidden="true" className="size-2 rounded-full" style={{backgroundColor:COLORS[i%COLORS.length]}}/>{g.name}</label>)}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">Uncheck to hide from chart and rankings. Saved in this browser; underlying data stays intact.</p>
        </fieldset>
        {visibleGroups.length===0?<div className="flex h-72 items-center justify-center text-sm text-muted-foreground">Select at least one narrative to display the chart.</div>:<div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chart} margin={{top:8,right:12,left:-16,bottom:4}}>
              <CartesianGrid stroke="#444" strokeDasharray="3 3"/>
              <XAxis dataKey="time" tickFormatter={(n:number)=>period==="1D"?new Date(n).toLocaleTimeString("en-GB",{timeZone:"Asia/Taipei",hour:"2-digit",minute:"2-digit"}):new Date(n).toLocaleDateString("en-GB",{timeZone:"Asia/Taipei",day:"2-digit",month:"short"})} tick={{fill:"#aaa",fontSize:10}} minTickGap={30}/>
              <YAxis domain={metric==="momentum"?[0,100]:["auto","auto"]} tickFormatter={n=>metric==="price"?Number(n).toFixed(1)+"%":String(n)} tick={{fill:"#aaa",fontSize:10}}/>
              <Tooltip formatter={v=>v==null?"N/A":Number(v).toFixed(2)+(metric==="price"?"%":" pts")} labelFormatter={v=>time(Number(v))} contentStyle={{background:"#111",border:"1px solid #444",color:"#fff"}}/>
              {snap.groups.map((g,i)=><Line key={g.name} dataKey={g.name} stroke={COLORS[i%COLORS.length]} strokeWidth={focus?.name===g.name?3:1.8} dot={false} connectNulls={false} hide={hidden.includes(g.name)}/>)}
            </LineChart>
          </ResponsiveContainer>
        </div>}
        <p className="mt-2 text-xs text-muted-foreground">{metric==="price"?"Same complete-history coin cohort throughout each selected period. 1D, 1W and 1M may have different cohorts. Missing data remains N/A.":"Historical chart shows the same 4h momentum score sampled over 24h, 7d or 30d. Binance spot only; coverage can vary."}</p>
      </div>
      <div className="rounded-md border p-3">
        <h3 className="font-semibold">Market performance vs momentum</h3>
        <p className="text-xs text-muted-foreground">Binance basket price returns and matched CoinGecko category totals are independent. Market cap change is not price return or actual capital inflow. CoinGecko category totals are 24h regardless of selected chart period. CoinGecko sample return is an equal-weight average of up to 100 current category coins, not the official full category index. Interpretation refers only to the Binance basket and score.</p>
        <div className="mt-2 overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-xs font-mono">
          <thead className="border-b text-muted-foreground"><tr>{["Narrative",period+" basket return",period+" CoinGecko sample return","Sample coverage","PNZ score","Interpretation","Basket volume Δ "+period,"Basket coverage","CoinGecko category","Category cap USD","Cap Δ 24h","Volume USD 24h","Source time"].map(h=><th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{visibleGroups.map(g=>{
            const p=g.priceHistories?.[period],cg=snap.sources?.categoryMarkets?.data?.[g.name],ret=p?.ret,score=g.latest?.score,sample=snap.sources?.coingecko.data?.[g.name]?.sampleReturns?.[period];
            const note=ret==null||score==null?"Insufficient data":ret<=0&&score>=65?"High score / price not up":ret>0&&score>=65?"Positive return / high score":ret>0?"Positive return":"Non-positive return";
            const usd=(n:number|null|undefined)=>n==null?"N/A":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",notation:"compact"}).format(n);
            const pct=(n:number|null|undefined)=>n==null?"N/A":fmt(n,2)+"%";
            return <tr key={g.name} className="border-b"><td className="p-2"><button onClick={()=>setSelected(g.name)} className="text-brand font-semibold">{g.name}</button></td><td className={"p-2 "+(ret==null?"":ret>0?"text-up":ret<0?"text-down":"")}>{pct(ret)}</td><td className={"p-2 "+(sample?.ret==null?"":sample.ret>0?"text-up":sample.ret<0?"text-down":"")}>{pct(sample?.ret)}</td><td className="p-2">{sample?sample.coverage+"/"+sample.total:"N/A"}</td><td className="p-2">{fmt(score)}</td><td className="p-2">{note}</td><td className="p-2">{pct(p?.volumeChange)}</td><td className="p-2">{p?.coverage??0}/{g.total}</td><td className="p-2">{cg?<a className="underline" href={"https://www.coingecko.com/en/categories/"+cg.id} target="_blank" rel="noreferrer">{cg.name}</a>:"N/A"}</td><td className="p-2">{usd(cg?.cap)}</td><td className="p-2">{pct(cg?.capChange24h)}</td><td className="p-2">{usd(cg?.volume24h)}</td><td className="p-2">{cg?.updated&&Number.isFinite(Date.parse(cg.updated))?time(Date.parse(cg.updated)):"N/A"}</td></tr>;
          })}</tbody>
        </table></div>
        <p className="mt-2 text-xs text-muted-foreground">Volume change compares equal-length periods for the same coins. 30-day change requires 60 days of candles and is currently N/A. Category feed: {snap.sources?.categoryMarkets?.detail??"No response"}.</p>
      </div>
      <div className="overflow-x-auto rounded-md border">
        <p className="p-2 font-semibold text-sm">PNZ momentum diagnostics · not price performance</p>
        <table className="w-full whitespace-nowrap text-left font-mono text-xs">
          <thead className="border-b text-muted-foreground"><tr>{["Narrative","Score",period+" Δ score","Early rotation (4h)",period+" spot delta","Period coverage","RS vs BTC (4h)","Relative vol.","Breadth","Coverage","News 24h"].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead>
          <tbody>{visibleGroups.map(g=><tr key={g.name} className="border-b hover:bg-muted/30">
            <td className="p-2"><button aria-pressed={focus?.name===g.name} className={"font-semibold text-brand "+(focus?.name===g.name?"underline":"")} onClick={()=>setSelected(g.name)}>{g.name}</button></td>
            <td className="p-2">{fmt(g.latest?.score)}</td><td className="p-2">{fmt(g.periodStats?.[period].scoreChange)}</td>
            <td className={g.status==="Early rotation"?"p-2 font-bold text-up":"p-2"}>{g.status}</td>
            <td className="p-2">{money(g.periodStats?.[period].delta)}</td><td className="p-2">{g.periodStats?.[period].coverage??0}/{g.total}</td>
            <td className="p-2">{fmt(g.latest?.relative)} pp</td><td className="p-2">{fmt(g.latest?.relativeVolume)}x</td>
            <td className="p-2">{fmt(g.latest?.breadth,0)}%</td><td className="p-2">{g.latest?.coverage??0}/{g.total}</td>
            <td className="p-2">{g.news?.length??"N/A"}</td>
          </tr>)}{visibleGroups.length===0&&<tr><td colSpan={11} className="p-4 text-center text-muted-foreground">No narratives selected.</td></tr>}</tbody>
        </table>
      </div>
      {focus&&<>
      <div className="rounded-md border p-3">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{focus.name} · CoinDesk catalysts</h3><label className="flex items-center gap-2 text-xs">Inspect narrative<select aria-label="Inspect narrative" className="rounded border bg-background p-1" value={focus.name} onChange={e=>setSelected(e.target.value)}>{visibleGroups.map(g=><option key={g.name} value={g.name}>{g.name}</option>)}</select></label></div>
        <p className="text-xs text-muted-foreground">Headlines matched by sector keywords; not verified bullish sentiment or fundamental valuation. {snap.newsError?"RSS unavailable: "+snap.newsError:"RSS headlines within 24h: "+snap.newsCount} · Reddit: {snap.redditStatus}</p>
        {focus?.news?.length?<ul className="mt-2 space-y-2 text-sm">{focus.news.map(n=><li key={n.url}><a className="underline" href={n.url} target="_blank" rel="noreferrer">{n.title}</a><span className="ml-2 text-xs text-muted-foreground">{time(n.time)}</span></li>)}</ul>:<p className="mt-2 text-sm text-muted-foreground">{focus?.news===null?"News unavailable":"No matching headlines in fetched feed."}</p>}
        <h4 className="mt-4 text-sm font-semibold">{focus?.name} coin directory · {period} · {focus?.total??0} tracked</h4>
        <p className="text-xs text-muted-foreground">Curated membership, not all global category coins. Missing pairs remain listed as N/A. A coin may belong to more than one theme.</p>
        <input aria-label="Search narrative coins" placeholder="Search coin…" value={coinSearch} onChange={e=>setCoinSearch(e.target.value)} className="my-2 w-full rounded border bg-background px-2 py-1 text-sm"/>
        <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left font-mono text-xs">
          <thead className="border-b text-muted-foreground"><tr>{["Coin","Return","RS vs BTC","Spot delta","Spot volume","Chart"].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead>
          <tbody>{coins.map(c=><tr key={c.symbol} className="border-b"><td className="p-2 font-semibold">{c.symbol}</td><td className="p-2">{fmt(c.ret)}%</td><td className="p-2">{fmt(c.relative)} pp</td><td className="p-2">{money(c.delta)}</td><td className="p-2">{money(c.volume)}</td><td className="p-2">{c.hasRecentData?<a className="underline text-brand" href={"https://www.binance.com/en/trade/"+c.symbol+"_USDT?type=spot"} target="_blank" rel="noreferrer">Spot chart ↗</a>:"N/A"}</td></tr>)}</tbody>
        </table></div>
        <h4 className="mt-4 text-sm font-semibold">On-chain fundamentals · DefiLlama protocol TVL</h4>
        <p className="text-xs text-muted-foreground">{snap.fundamentalError?"Feed issue: "+snap.fundamentalError+" · ":""}{snap.fundamentalAt?"Fetched "+time(snap.fundamentalAt):"No verified data yet"} · Protocol USD TVL changes include price effects; not token inflows. Only mapped protocols.</p>
        {focus?.fundamentals?.length?<div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left font-mono text-xs"><thead className="border-b"><tr>{["Coin / protocol","TVL USD","1D change","7D change"].map(h=><th key={h} className="p-2">{h}</th>)}</tr></thead><tbody>{focus.fundamentals.map(f=><tr key={f.symbol} className="border-b"><td className="p-2"><a className="underline" href={f.url} target="_blank" rel="noreferrer">{f.symbol} / {f.protocol}</a></td><td className="p-2">{new Intl.NumberFormat("en-US",{notation:"compact",style:"currency",currency:"USD"}).format(f.tvl)}</td><td className="p-2">{fmt(f.change1d)}%</td><td className="p-2">{fmt(f.change7d)}%</td></tr>)}</tbody></table></div>:<p className="text-xs text-muted-foreground">N/A — no matched protocol TVL.</p>}
      </div>
      <NarrativeSources sources={snap.sources} sector={focus.name} period={period} protocols={focus.fundamentals??[]}/>
      </>}
      <p className="text-xs text-muted-foreground">Spot delta = aggressive buy quote volume minus aggressive sell quote volume, not actual capital deposits or net exchange flows. Curated Binance spot baskets only. Early rotation is a heuristic watch signal, not a pump prediction. No trades are placed.</p>
    </>}
  </section>;
}
