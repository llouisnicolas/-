import {describe,it,expect} from "vitest";
import {parseGecko,parseDune,numberOrNull,parseCategoryMarket,sampleReturns} from "./narrative-sources.server";
describe("external source integrity",()=>{
 it("preserves zero and rejects non-numeric or missing values",()=>{expect(numberOrNull(0)).toBe(0);expect(numberOrNull("42")).toBeNull();expect(numberOrNull(NaN)).toBeNull();});
 it("deduplicates by CoinGecko ID, not ambiguous ticker, and preserves missing fields",()=>{
  const a={id:"foo",symbol:"abc",name:"Alpha",current_price:0};
  const b={...a,id:"bar",name:"Beta"};
  const coins=parseGecko([a,a,b,{id:"../bad",symbol:"x",name:"X"}]);
  expect(coins).toHaveLength(2);expect(coins[0].price).toBe(0);expect(coins[0].cap).toBeNull();expect(coins[1].id).toBe("bar");
 });
 it("rejects invalid, private or incompatible Dune rows",()=>{
  const row={narrative:"RWA",metric:"dex_volume",value:10,unit:"USD",timestamp:"2026-12-31T00:00:00Z",wallet:"not returned"};
  const result=parseDune([row,{...row,value:"10"},{...row,narrative:"unknown"},{...row,metric:"wallet"},{...row,timestamp:"invalid"}]);
  expect(result).toHaveLength(1);expect(result[0]).not.toHaveProperty("wallet");
 });
});
describe("category market comparison",()=>{
 it("reads cap change without pretending it is price return",()=>{
  const x=parseCategoryMarket([{id:"real-world-assets-rwa",name:"Real World Assets",market_cap:1000,market_cap_change_24h:-2,volume_24h:50}]);
  expect(x.RWA.capChange24h).toBe(-2);expect(x.RWA.volume24h).toBe(50);expect(x.RWA.updated).toBeNull();
 });
 it("computes sample returns only with adequate coverage",()=>{
  const coins=parseGecko([{id:"a",symbol:"a",name:"A",price_change_percentage_24h_in_currency:10},{id:"b",symbol:"b",name:"B",price_change_percentage_24h_in_currency:-4}]);
  expect(sampleReturns(coins)["1D"]).toEqual({ret:3,coverage:2,total:2});
  expect(sampleReturns(coins)["1W"].ret).toBeNull();
 });
});
