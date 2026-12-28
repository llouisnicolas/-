import type { FlowRow } from "@/lib/binance/api";
import type { MarketRow } from "@/lib/binance/calc";

export type TerminalRow = MarketRow & {
  /** Null when the contract is outside the scanned top-60 or the flow scan has not finished. */
  flow: FlowRow | null;
};