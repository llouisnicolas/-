// Public market metadata and opt-in, authorized external sources. Never fabricate values.
type State="ok"|"unavailable"|"not_configured";
export type Feed<T>={state:State;at:number|null;data:T|null;detail:string};
const HOUR=3600000;
export const numberOrNull=(v:unknown):number|null=>typeof v==="number"&&Number.isFinite(v)?v:null;
const unavailable=<T>(detail:string):Feed<T>=>({state:"unavailable",at:null,data:null,detail});
const missing=<T>(detail:string):Feed<T>=>({state:"not_configured",at:null,data:null,detail});
const ok=<T>(data:T,detail:string):Feed<T>=>({state:"ok",at:Date.now(),data,detail});
async function json(url:string,init?:RequestInit):Promise<any>{
 const r=await fetch(url,{...init,signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error("HTTP "+r.status);
 return r.json();
}
const message=(e:unknown)=>e instanceof Error?e.message:"Request failed";
const categories:Record<string,string[]>={"AI & Agents":["artificial-intelligence","ai-agents"],RWA:["real-world-assets-rwa"],DePIN:["depin"],DeFi:["decentralized-finance-defi"],"Layer 2":["layer-2"],Meme:["meme-token"],Privacy:["privacy-coins"]};
export type CategoryMarket={id:string;name:string;cap:number|null;capChange24h:number|null;volume24h:number|null;updated:string|null};
export function parseCategoryMarket(rows:unknown):Record<string,CategoryMarket>{
 if(!Array.isArray(rows))throw Error("Invalid category market feed");
 const out:Record<string,CategoryMarket>={};
 for(const [sector,ids] of Object.entries(categories)){
  const r=ids.map(id=>rows.find(x=>x?.id===id)).find(Boolean);
  if(r&&typeof r.name==="string")out[sector]={id:r.id,name:r.name,cap:numberOrNull(r.market_cap),capChange24h:numberOrNull(r.market_cap_change_24h),volume24h:numberOrNull(r.volume_24h),updated:typeof r.updated_at==="string"?r.updated_at:null};
 }
 return out;
}
async function categoryMarket():Promise<Feed<Record<string,CategoryMarket>>>{
 const key=process.env.COINGECKO_DEMO_API_KEY;
 const headers:Record<string,string>={Accept:"application/json"};
 if(key)headers["x-cg-demo-api-key"]=key;
 try{
  const data=parseCategoryMarket(await json("https://api.coingecko.com/api/v3/coins/categories",{headers}));
  if(!Object.keys(data).length)throw Error("No matched category market data");
  return ok(data,"Official category market cap, 24h cap change and 24h trading volume; not price index return");
 }catch(e){return unavailable(message(e)+(key?"":"; demo API key may be required"));}
}
export type GeckoCoin={id:string;symbol:string;name:string;price:number|null;cap:number|null;volume:number|null;change1d:number|null;change7d:number|null;change30d:number|null;updated:string|null};
export type SampleReturn={ret:number|null;coverage:number;total:number};
export function sampleReturns(coins:GeckoCoin[]){
 const periods={ "1D":"change1d","1W":"change7d","1M":"change30d" } as const;
 return Object.fromEntries(Object.entries(periods).map(([period,key])=>{
  const values=coins.flatMap(c=>c[key]===null?[]:[c[key]!]);
  const sufficient=values.length>=2&&values.length>=Math.ceil(coins.length*.8);
  return [period,{ret:sufficient?values.reduce((a,b)=>a+b,0)/values.length:null,coverage:values.length,total:coins.length}];
 }));
}
type GeckoSector={category:string;coins:GeckoCoin[];capped:boolean;sampleReturns:Record<string,SampleReturn>};
export type GeckoData=Record<string,GeckoSector>;
export function parseGecko(rows:unknown):GeckoCoin[]{
 if(!Array.isArray(rows))throw Error("Unexpected CoinGecko response");
 const out:GeckoCoin[]=[];const seen=new Set<string>();
 for(const r of rows){
  if(!r||typeof r.id!=="string"||! /^[a-z0-9][a-z0-9_-]*$/i.test(r.id)||typeof r.symbol!=="string"||typeof r.name!=="string"||seen.has(r.id))continue;
  seen.add(r.id);out.push({id:r.id,symbol:r.symbol.toUpperCase(),name:r.name,price:numberOrNull(r.current_price),cap:numberOrNull(r.market_cap),volume:numberOrNull(r.total_volume),change1d:numberOrNull(r.price_change_percentage_24h_in_currency),change7d:numberOrNull(r.price_change_percentage_7d_in_currency),change30d:numberOrNull(r.price_change_percentage_30d_in_currency),updated:typeof r.last_updated==="string"?r.last_updated:null});
 }
 return out;
}
async function gecko():Promise<Feed<GeckoData>>{
 const key=process.env.COINGECKO_DEMO_API_KEY;
 const headers:Record<string,string>={Accept:"application/json"};
 if(key)headers["x-cg-demo-api-key"]=key;
 try{
  const list=await json("https://api.coingecko.com/api/v3/coins/categories/list",{headers});
  if(!Array.isArray(list))throw Error("Invalid category list");
  const valid=new Set(list.map(x=>x.category_id));
  const data:GeckoData={};let failed=0;
  // Cap at 100 per sector and cache for one hour to stay below demo quotas.
  for(const [name,ids] of Object.entries(categories)){
   const id=ids.find(x=>valid.has(x));
   if(!id){failed++;continue;}
   try{
    const q=new URLSearchParams({vs_currency:"usd",category:id,order:"market_cap_desc",per_page:"100",page:"1",sparkline:"false",price_change_percentage:"24h,7d,30d"});
    const coins=parseGecko(await json("https://api.coingecko.com/api/v3/coins/markets?"+q,{headers}));
    data[name]={category:id,coins,capped:coins.length>=100,sampleReturns:sampleReturns(coins)};
   }catch{failed++;}
  }
  if(!Object.keys(data).length)throw Error("No category data returned; check API access");
  return ok(data,failed?failed+" category feeds unavailable; no substitute values":"Top 100 by market cap per matched category; not all global coins");
 }catch(e){return unavailable(message(e)+(key?"":"; demo API key may be required"));}
}
export type Fee={slug:string;fees24h:number|null;fees7d:number|null};
async function fees():Promise<Feed<Fee[]>>{
 try{
  const raw=await json("https://api.llama.fi/overview/fees?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true&dataType=dailyFees");
  if(!Array.isArray(raw?.protocols))throw Error("Invalid fee feed");
  return ok(raw.protocols.flatMap((r:any)=>typeof r?.slug==="string"?[{slug:r.slug,fees24h:numberOrNull(r.total24h),fees7d:numberOrNull(r.total7d)}]:[]),"Protocol fees, USD; not token-holder revenue");
 }catch(e){return unavailable(message(e));}
}
// Optional Dune result: only a user-configured, public query with numeric sector metrics.
// Expected columns: narrative, metric, value, unit, timestamp. No wallet or private row contents.
export type DuneMetric={narrative:string;metric:string;value:number;unit:string;timestamp:string};
export function parseDune(rows:unknown):DuneMetric[]{
 if(!Array.isArray(rows))throw Error("Missing Dune result rows");
 return rows.flatMap(r=>{
  if(!r||!Object.hasOwn(categories,r.narrative)||typeof r.metric!=="string"||!["dex_volume","transactions","active_addresses","net_transfer_usd"].includes(r.metric)||typeof r.unit!=="string"||!["USD","count"].includes(r.unit)||typeof r.timestamp!=="string"||!Number.isFinite(Date.parse(r.timestamp))||numberOrNull(r.value)===null)return [];
  return [{narrative:r.narrative,metric:r.metric,value:r.value,unit:r.unit,timestamp:r.timestamp}];
 });
}
async function dune():Promise<Feed<DuneMetric[]>>{
 const key=process.env.DUNE_API_KEY, id=process.env.DUNE_PUBLIC_QUERY_ID;
 if(!key||!id||!/^\d+$/.test(id))return missing("Requires authorized Dune API key and a public query ID with the PNZ metric schema; no paid access purchased.");
 try{
  const raw=await json("https://api.dune.com/api/v1/query/"+id+"/results?limit=100",{headers:{"X-Dune-API-Key":key}});
  const metrics=parseDune(raw?.result?.rows);
  if(!metrics.length)throw Error("No compatible sector metrics");
  return ok(metrics,"Latest saved execution; metric timestamps are shown, not real-time execution");
 }catch(e){return unavailable(message(e));}
}
// Approved Reddit OAuth application only. Counts are a bounded sample, not total mindshare.
export type Social={posts:number;comments:number;sampleSize:number;windowHours:number;truncated:boolean};
async function reddit(groups:{name:string;words:RegExp}[]):Promise<Feed<Record<string,Social>>>{
 const id=process.env.REDDIT_CLIENT_ID, secret=process.env.REDDIT_CLIENT_SECRET, agent=process.env.REDDIT_USER_AGENT;
 if(!id||!secret||!agent)return missing("Approved Reddit Data API OAuth credentials required");
 try{
  const token=await json("https://www.reddit.com/api/v1/access_token",{method:"POST",headers:{Authorization:"Basic "+Buffer.from(id+":"+secret).toString("base64"),"User-Agent":agent,"Content-Type":"application/x-www-form-urlencoded"},body:"grant_type=client_credentials"});
  if(typeof token.access_token!=="string")throw Error("OAuth token missing");
  const raw=await json("https://oauth.reddit.com/r/CryptoCurrency/new?limit=100&raw_json=1",{headers:{Authorization:"Bearer "+token.access_token,"User-Agent":agent}});
  if(!Array.isArray(raw?.data?.children))throw Error("Invalid Reddit listing");
  const cutoff=Date.now()/1000-86400;
  const rows=raw.data.children.map((x:any)=>x.data).filter((r:any)=>typeof r?.created_utc==="number"&&r.created_utc>=cutoff&&typeof r.title==="string");
  const data:Record<string,Social>={};
  for(const g of groups){
   const matched=rows.filter((r:any)=>g.words.test(r.title));
   data[g.name]={posts:matched.length,comments:matched.reduce((s:number,r:any)=>s+(numberOrNull(r.num_comments)??0),0),sampleSize:rows.length,windowHours:24,truncated:!!raw.data.after};
  }
  return ok(data,"Keyword matches in up to 100 recent r/CryptoCurrency posts; not platform-wide mindshare");
 }catch(e){return unavailable(message(e));}
}
let cache:{at:number;data:Awaited<ReturnType<typeof fetchSources>>}|null=null;
async function fetchSources(groups:{name:string;words:RegExp}[]){
 const [coingecko,llamaFees,duneMetrics,redditSample,categoryMarkets]=await Promise.all([gecko(),fees(),dune(),reddit(groups),categoryMarket()]);
 return {coingecko,llamaFees,duneMetrics,redditSample,categoryMarkets};
}
export async function externalSources(groups:{name:string;words:RegExp}[]){
 if(cache&&Date.now()-cache.at<HOUR)return cache.data;
 const data=await fetchSources(groups);cache={at:Date.now(),data};return data;
}
