/** Normalize user-entered Binance symbol text without rewriting the contract suffix. */
export function normalizeCoinQuery(input: string): string {
  return input.trim().toUpperCase().replace(/\s+/g, "");
}

/** Search the full exchange market list, including contracts outside the top-60 flow scan. */
export function findCoinMatches<T extends { symbol: string }>(rows: readonly T[], query: string, limit = 12): T[] {
  const needle = normalizeCoinQuery(query);
  if (!needle) return [];
  return rows
    .filter((r) => r.symbol.toUpperCase().includes(needle))
    .sort((a, b) => {
      const aStarts = a.symbol.toUpperCase().startsWith(needle) ? 0 : 1;
      const bStarts = b.symbol.toUpperCase().startsWith(needle) ? 0 : 1;
      return aStarts - bStarts || a.symbol.localeCompare(b.symbol);
    })
    .slice(0, limit);
}
