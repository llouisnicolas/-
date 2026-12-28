import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText, fetchFlow, fetchMarket, type FlowSnapshot, type MarketSnapshot } from "@/lib/binance/api";
import { timeframeById, type TimeframeId } from "@/lib/binance/calc";
import { backoffMultiplier } from "@/lib/binance/http";
import type { TerminalRow } from "./types";

export const FLOW_SYMBOLS = 60;
export const MARKET_EVERY_MS = 30_000;
export const FLOW_EVERY_MS = 180_000;

/** Loads the market scan and the top-60 flow scan, with auto-refresh that slows down after failures. */
export function useTerminal() {
  const [market, setMarket] = useState<MarketSnapshot | null>(null);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [marketLoading, setMarketLoading] = useState(false);
  const [flow, setFlow] = useState<FlowSnapshot | null>(null);
  const [flowError, setFlowError] = useState<string | null>(null);
  const [flowProgress, setFlowProgress] = useState<{ done: number; total: number } | null>(null);
  const [tfId, setTfId] = useState<TimeframeId>("1h");
  const [auto, setAuto] = useState(true);

  const symbolsRef = useRef<string[]>([]);
  const marketBusy = useRef(false);
  const flowCtrl = useRef<AbortController | null>(null);
  const lastMarketAt = useRef(0);
  const lastFlowAt = useRef(0);

  const loadMarket = useCallback(async () => {
    if (marketBusy.current) return;
    marketBusy.current = true;
    lastMarketAt.current = Date.now();
    setMarketLoading(true);
    try {
      const snap = await fetchMarket();
      symbolsRef.current = snap.rows.slice(0, FLOW_SYMBOLS).map((r) => r.symbol);
      setMarket(snap);
      setMarketError(null);
    } catch (e) {
      setMarketError(errorText(e));
    } finally {
      marketBusy.current = false;
      setMarketLoading(false);
    }
  }, []);

  const loadFlow = useCallback(async (id: TimeframeId) => {
    const symbols = symbolsRef.current;
    if (symbols.length === 0) return;
    flowCtrl.current?.abort();
    const ctrl = new AbortController();
    flowCtrl.current = ctrl;
    lastFlowAt.current = Date.now();
    setFlowError(null);
    setFlowProgress({ done: 0, total: symbols.length * 3 });
    try {
      const snap = await fetchFlow(symbols, timeframeById(id), ctrl.signal, (done, total) => {
        if (flowCtrl.current === ctrl) setFlowProgress({ done, total });
      });
      if (flowCtrl.current === ctrl) setFlow(snap);
    } catch (e) {
      if (!ctrl.signal.aborted) setFlowError(errorText(e));
    } finally {
      if (flowCtrl.current === ctrl) {
        flowCtrl.current = null;
        setFlowProgress(null);
      }
    }
  }, []);

  useEffect(() => {
    void loadMarket();
  }, [loadMarket]);

  const marketReady = market !== null;
  useEffect(() => {
    if (marketReady) void loadFlow(tfId);
  }, [marketReady, tfId, loadFlow]);

  useEffect(() => () => flowCtrl.current?.abort(), []);

  useEffect(() => {
    if (!auto) return;
    const id = setInterval(() => {
      if (document.hidden) return;
      const now = Date.now();
      const mult = backoffMultiplier("futures");
      if (now - lastMarketAt.current >= MARKET_EVERY_MS * mult) void loadMarket();
      if (flowCtrl.current === null && now - lastFlowAt.current >= FLOW_EVERY_MS * mult) void loadFlow(tfId);
    }, 5000);
    return () => clearInterval(id);
  }, [auto, tfId, loadMarket, loadFlow]);

  const refresh = useCallback(() => {
    void loadMarket().then(() => loadFlow(tfId));
  }, [loadMarket, loadFlow, tfId]);

  const activeFlow = flow && flow.timeframe.id === tfId ? flow : null;
  const rows = useMemo<TerminalRow[]>(
    () => (market ? market.rows.map((r) => ({ ...r, flow: activeFlow?.bySymbol[r.symbol] ?? null })) : []),
    [market, activeFlow],
  );

  return { market, marketError, marketLoading, flow: activeFlow, flowError, flowProgress, tfId, setTfId, auto, setAuto, refresh, rows };
}