import {describe,it,expect} from "vitest";
import {parseGecko,parseDune,numberOrNull} from "./narrative-sources.server";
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