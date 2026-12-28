import { describe, expect, it } from "vitest";
import { findCoinMatches, normalizeCoinQuery } from "@/lib/binance/activitySearch";

const contracts = [
  { symbol: "BTCUSDT" },
  { symbol: "ETHUSDT" },
  { symbol: "WBTCUSDT" },
  { symbol: "CETUSUSDT" }, // can sit outside the top-60 flow scan
];

describe("Activity Watch symbol search", () => {
  it("normalizes typed coin symbols and is case-insensitive", () => {
    expect(normalizeCoinQuery("  cetus usdt ")).toBe("CETUSUSDT");
    expect(findCoinMatches(contracts, "bTc").map((r) => r.symbol)).toEqual(["BTCUSDT", "WBTCUSDT"]);
  });
  it("finds contracts outside the top-60 flow scan from the complete market list", () => {
    expect(findCoinMatches(contracts, "cetus").map((r) => r.symbol)).toEqual(["CETUSUSDT"]);
  });
  it("returns no fabricated contract for an invalid symbol", () => {
    expect(findCoinMatches(contracts, "NOTACOIN")).toEqual([]);
  });
  it("returns no suggestions for a blank query", () => {
    expect(findCoinMatches(contracts, "  ")).toEqual([]);
  });
});
