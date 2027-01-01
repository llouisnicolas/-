import { externalSources } from "./narrative-sources.server";
// Narrative radar: curated Binance spot baskets, not an exhaustive market index.
export const GROUPS = [
  { name: "AI & Agents", symbols: ["FET","TAO","RENDER","VIRTUAL"], words: /\b(ai agents?|artificial intelligence|bittensor|fetch\.ai|render network|virtuals protocol)\b/i },
  { name: "RWA", symbols: ["ONDO","POLYX","PENDLE","CFG"], words: /\b(real.world assets?|tokeni[sz]ation|ondo|centrifuge|tokenized treasur(?:y|ies))\b/i },
  { name: "DePIN", symbols: ["HNT","IOTX","FIL","AR"], words: /\b(depin|decentralized physical infrastructure|helium network|filecoin|arweave|iotex)\b/i },
  { name: "DeFi", symbols: ["AAVE","UNI","MKR","CRV","COMP"], words: /\b(defi|decentralized finance|aave|uniswap|curve finance|makerdao|compound finance)\b/i },
  { name: "Layer 2", symbols: ["ARB","OP","STRK","ZK"], words: /\b(layer[ -]?2|rollups?|arbitrum|optimism|starknet|zksync)\b/i },
  { name: "Meme", symbols: ["DOGE","SHIB","PEPE","BONK","WIF"], words: /\b(meme\s?coins?|dogecoin|shiba inu|pepe coin|bonk|dogwifhat)\b/i },
  { name: "Privacy", symbols: ["ZEC","DASH","ZEN","XMR"], words: /\b(privacy coins?|zcash|monero|horizen|privacy tokens?)\b/i },
];
const HOUR = 3600000;
const REFRESH = 15 * 60000;
export const PERIODS = { "1D": { hours:24, step:1 }, "1W": { hours:168, step:4 }, "1M": { hours:720, step:24 } } as const;
export type Period = keyof typeof PERIODS;
export function historyTimes(last:number, period:Period) {
  const {hours,step}=PERIODS[period];
  return Array.from({length:hours/step+1},(_,i)=>last-(hours-i*step)*HOUR);
}
export function coinMetrics(symbol:string,data:Map<string,Bar[]>,last:number,period:Period) {
  const n=PERIODS[period].hours;
  const stats=windowAt(data.get(symbol)??[],last,n);
  const btc=windowAt(data.get("BTC")??[],last,n);
  return {symbol,ret:stats?.ret??null,delta:stats?.delta??null,volume:stats?.vol??null,relative:stats&&btc?stats.ret-btc.ret:null,hasRecentData:!!windowAt(data.get(symbol)??[],last,1)};
}
export type Bar = { t: number; open: number; close: number; vol: number; delta: number };
type Headline = { title: string; url: string; time: number };
const clamp = (x: number) => Math.max(0,Math.min(100,x));
const mean = (xs: number[]) => xs.reduce((a,b)=>a+b,0)/xs.length;
const sum = (xs: number[]) => xs.reduce((a,b)=>a+b,0);
async function bars(symbol: string): Promise<Bar[]> {
  const url = "https://data-api.binance.vision/api/v3/klines?symbol="+symbol+"USDT&interval=1h&limit=760";
  const res = await fetch(url,{signal:AbortSignal.timeout(12000)});
  if (!res.ok) throw new Error("Binance "+res.status);
  const raw: unknown = await res.json();
  if (!Array.isArray(raw)) throw new Error("Invalid klines");
  return raw.filter(k=>Array.isArray(k)&&Number(k[6])<Date.now()).map(k=>({t:Number(k[0]),open:Number(k[1]),close:Number(k[4]),vol:Number(k[7]),delta:2*Number(k[10])-Number(k[7])})).filter(k=>Object.values(k).every(Number.isFinite)&&k.open>0&&k.close>0&&k.vol>=0);
}
function decode(s:string) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,"$1").replace(/<[^>]*>/g,"").replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,"<").replace(/&gt;/g,">").trim();
}
async function headlines():Promise<Headline[]> {
  const res=await fetch("https://www.coindesk.com/arc/outboundfeeds/rss/",{signal:AbortSignal.timeout(12000)});
  if(!res.ok) throw new Error("CoinDesk "+res.status);
  const xml=await res.text();
  if(!/<rss\b/i.test(xml)) throw new Error("Unexpected RSS");
  const get=(s:string,tag:string)=>decode(s.match(new RegExp("<"+tag+"(?:\\s[^>]*)?>([\\s\\S]*?)</"+tag+">","i"))?.[1]??"");
  const cutoff=Date.now()-24*HOUR;
  const seen=new Set<string>();
  return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].flatMap(m=>{
    const title=get(m[1],"title"), url=get(m[1],"link"), time=Date.parse(get(m[1],"pubDate"));
    if(!title||!/^https:\/\/(?:www\.)?coindesk\.com\//i.test(url)||!Number.isFinite(time)||time<cutoff||seen.has(url)) return [];
    seen.add(url);return [{title,url,time}];
  });
}
export function windowAt(b:Bar[],end:number,n:number) {
  const window=b.filter(x=>x.t>end-n*HOUR&&x.t<=end);
  if(window.length!==n||window[0].t!==end-(n-1)*HOUR||window[n-1].t!==end||window.some((x,i)=>x.t!==window[0].t+i*HOUR))return null;
  return {ret:100*(window[n-1].close/window[0].open-1),vol:sum(window.map(x=>x.vol)),delta:sum(window.map(x=>x.delta))};
}
export function point(group:typeof GROUPS[number], data:Map<string,Bar[]>, t:number) {
  const btc=windowAt(data.get("BTC")??[],t,4);
  const coins=group.symbols.flatMap(symbol=>{
    const b=data.get(symbol)??[], cur=windowAt(b,t,4),prev=windowAt(b,t-4*HOUR,4);
    return cur&&prev&&prev.vol>0&&cur.vol>0?[{symbol,...cur,ratio:cur.vol/prev.vol,day:windowAt(b,t,24)}]:[];
  });
  if(!btc||coins.length<Math.max(2,Math.ceil(group.symbols.length/2)))return null;
  const vol=sum(coins.map(c=>c.vol)), delta=sum(coins.map(c=>c.delta));
  const relative=mean(coins.map(c=>c.ret-btc.ret)), breadth=100*coins.filter(c=>c.ret>0).length/coins.length;
  const relativeVolume=mean(coins.map(c=>Math.min(c.ratio,5)));
  const pressure=100*delta/vol;
  const score=.35*clamp(50+relative*8)+.30*clamp(50+pressure*2)+.20*clamp(50+(relativeVolume-1)*35)+.15*breadth;
  const day=coins.every(c=>c.day!==null)?sum(coins.map(c=>c.day!.delta)):null;
  return {time:t+HOUR,score:Math.round(score*10)/10,relative,breadth,relativeVolume,pressure,delta,day,coverage:coins.length,coins:coins.map(c=>({symbol:c.symbol,ret:c.ret,delta:c.delta}))};
}
// Protocol TVL is separate from exchange momentum, and not a net capital-flow measure.
const PROTOCOLS:Record<string,string>={ONDO:"ondo-finance",PENDLE:"pendle",AAVE:"aave",UNI:"uniswap",CRV:"curve-finance",COMP:"compound-finance",MKR:"makerdao",CFG:"centrifuge"};
type Fundamental={symbol:string;protocol:string;tvl:number;change1d:number|null;change7d:number|null;url:string};
let fundamentalsCache:{at:number;items:Fundamental[]}|null=null;
async function fundamentals():Promise<{items:Fundamental[];at:number|null;error:string|null}>{
 if(fundamentalsCache&&Date.now()-fundamentalsCache.at<60*60000)return {...fundamentalsCache,error:null};
 try{
  const response=await fetch("https://api.llama.fi/protocols",{signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw Error("DefiLlama "+response.status);
  const rows:unknown=await response.json();
  if(!Array.isArray(rows))throw Error("Invalid DefiLlama response");
  const items:Fundamental[]=Object.entries(PROTOCOLS).flatMap(([symbol,slug])=>{
    const p=rows.find(x=>x?.slug===slug&&typeof x.tvl==="number"&&Number.isFinite(x.tvl)&&x.tvl>=0);
    const metric=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)?n:null;
    return p?[{symbol,protocol:String(p.name),tvl:p.tvl,change1d:metric(p.change_1d),change7d:metric(p.change_7d),url:"https://defillama.com/protocol/"+slug}]:[];
  });
  if(!items.length)throw Error("No matching protocols in feed");
  fundamentalsCache={at:Date.now(),items};
  return {...fundamentalsCache,error:null};
 }catch(e){return {items:fundamentalsCache?.items??[],at:fundamentalsCache?.at??null,error:e instanceof Error?e.message:"DefiLlama unavailable"};}
}
// Fixed complete-history cohort for a retrospective equal-weight spot price basket.
// Return is based on each constituent's price at the beginning of the window.
export function priceHistory(group:typeof GROUPS[number],data:Map<string,Bar[]>,last:number,period:Period){
 const {hours}=PERIODS[period];
 const cohort=group.symbols.filter(s=>windowAt(data.get(s)??[],last,hours)!==null);
 const sufficient=cohort.length>=Math.max(2,Math.ceil(group.symbols.length/2));
 const start=last-hours*HOUR;
 const history=historyTimes(last,period).map(t=>{
  const n=(t-start)/HOUR;
  const values=sufficient&&n>0?cohort.map(s=>windowAt(data.get(s)??[],t,n)?.ret??null):[];
  const ret=!sufficient?null:n===0?0:values.every(v=>v!==null)?mean(values as number[]):null;
  return {time:t+HOUR,ret};
 });
 const current=cohort.map(s=>windowAt(data.get(s)??[],last,hours)!);
 const previous=cohort.map(s=>windowAt(data.get(s)??[],start,hours));
 const prevVol=previous.every(v=>v!==null)?sum(previous.map(v=>v!.vol)):0;
 const volumeChange=sufficient&&prevVol>0?100*(sum(current.map(v=>v.vol))/prevVol-1):null;
 return {history,ret:history.at(-1)?.ret??null,coverage:cohort.length,volumeChange,volume:sufficient?sum(current.map(v=>v.vol)):null};
}
async function collect() {
  const symbols=[...new Set(["BTC",...GROUPS.flatMap(g=>g.symbols)])];
  const data=new Map<string,Bar[]>();
  const sourceTask=externalSources(GROUPS);
  const fundamentalTask=fundamentals();
  const newsTask=headlines().then(items=>({items,error:null as string|null}),e=>({items:null,error:e instanceof Error?e.message:"News unavailable"}));
  // Limited concurrency and fixed basket; no extra requests from individual viewers.
  for(let i=0;i<symbols.length;i+=5) await Promise.allSettled(symbols.slice(i,i+5).map(async s=>{data.set(s,await bars(s));}));
  const observed=data.get("BTC")?.at(-1)?.t;
  const marketError=observed===undefined||Date.now()-(observed+HOUR)>2*HOUR?"BTC spot candles missing or stale; market score unavailable":null;
  const last=marketError?Math.floor(Date.now()/HOUR)*HOUR-HOUR:observed!;
  if(marketError)data.clear();
  const [fundamental,sources,newsResult]=await Promise.all([fundamentalTask,sourceTask,newsTask]);
  const news=newsResult.items,newsError=newsResult.error;
  const groups=GROUPS.map(g=>{
    const latest=point(g,data,last), prior=point(g,data,last-4*HOUR);
    const histories=Object.fromEntries((Object.keys(PERIODS) as Period[]).map(p=>[p,historyTimes(last,p).map(t=>{
      const v=point(g,data,t);
      return {time:t+HOUR,score:v?.score??null,coverage:v?.coverage??0};
    })]));
    const coinLists=Object.fromEntries((Object.keys(PERIODS) as Period[]).map(p=>[p,g.symbols.map(s=>coinMetrics(s,data,last,p))]));
    const history=histories["1D"];
    const priceHistories=Object.fromEntries((Object.keys(PERIODS) as Period[]).map(p=>[p,priceHistory(g,data,last,p)]));
    const periodStats=Object.fromEntries((Object.keys(PERIODS) as Period[]).map(p=>{
      const old=point(g,data,last-PERIODS[p].hours*HOUR);
      const comparable=latest&&old&&latest.coins.length===old.coins.length&&latest.coins.every(c=>old.coins.some(k=>k.symbol===c.symbol));
      const covered=coinLists[p].filter(c=>c.delta!==null);
      return [p,{scoreChange:comparable?latest!.score-old!.score:null,delta:covered.length?sum(covered.map(c=>c.delta!)):null,coverage:covered.length}];
    }));
    const change=latest&&prior&&latest.coverage===prior.coverage&&latest.coins.every(c=>prior.coins.some(p=>p.symbol===c.symbol))?latest.score-prior.score:null;
    const status=!latest||change===null?"Insufficient data":change>=10&&prior!.score<=55&&latest.pressure>0&&latest.breadth>=60&&latest.relative>0&&latest.relativeVolume>=1?"Early rotation":change<=-10?"Cooling":latest.score>=65?"Strong":"Watch";
    const matched=news?.filter(n=>g.words.test(n.title))??null;
    return {name:g.name,total:g.symbols.length,history,histories,priceHistories,coinLists,periodStats,latest,change,status,news:matched,fundamentals:fundamental.items.filter(x=>g.symbols.includes(x.symbol))};
  });
  return {fetchedAt:Date.now(),candleEnd:last+HOUR,groups,sources,marketError,fundamentalAt:fundamental.at,fundamentalError:fundamental.error,newsError,newsCount:news?.length??null,redditStatus:sources.redditSample.detail};
}
type Snapshot=Awaited<ReturnType<typeof collect>>;
let snapshot:Snapshot|null=null;
let failure:string|null=null;
let pending:Promise<void>|null=null;
let timer:ReturnType<typeof setInterval>|null=null;
function refresh(){
  if(pending)return pending;
  pending=collect().then(s=>{snapshot=s;failure=null;},e=>{failure=e instanceof Error?e.message:"Scan failed";}).finally(()=>{pending=null;});
  return pending;
}
export function startNarrativeCollector(){
  if(timer)return;
  void refresh();
  timer=setInterval(()=>void refresh(),REFRESH);
  // Node processes may exit normally if the host shuts down.
  (timer as unknown as {unref?:()=>void}).unref?.();
}
export async function narrativeResponse(){
  startNarrativeCollector();
  if(!snapshot&&pending)await pending;
  return Response.json({snapshot,error:failure},{status:snapshot?200:503,headers:{"Cache-Control":"no-store"}});
}
