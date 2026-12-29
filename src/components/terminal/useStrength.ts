import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText, fetchStrengthKlines, fetchStrengthRaw } from "@/lib/binance/api";
import { analyzeStrength, closedBars, filterUniverse, normalizedSeries, type NormPoint, type StrengthRow } from "@/lib/binance/strength";
import type { TerminalRow } from "./types";

const BATCH = 8;

export interface StrengthScan {
  status: "idle" | "scanning" | "done" | "cancelled" | "error";
  done: number;
  total: number;
  rows: Record<string, StrengthRow>;
  btc: NormPoint[] | null;
  /** Contracts whose futures candle request failed. */
  failed: number;
  error: string | null;
  finishedAt: number | null;
}

const IDLE: StrengthScan = { status: "idle", done: 0, total: 0, rows: {}, btc: null, failed: 0, error: null, finishedAt: null };

export function parseMinVol(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n * 1e6 : null;
}

/** Manual, cancellable scan: contracts are requested in small batches through the shared Binance limiter. */
export function useStrength(rows: TerminalRow[]) {
  const [search, setSearch] = useState("");
  const [minVolM, setMinVolM] = useState("50");
  const [scan, setScan] = useState<StrengthScan>(IDLE);
  const ctrlRef = useRef<AbortController | null>(null);

  const universe = useMemo(() => filterUniverse(rows, search, parseMinVol(minVolM)), [rows, search, minVolM]);

  useEffect(() => () => ctrlRef.current?.abort(), []);

  const start = useCallback(() => {
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    const list = universe.map((r) => ({ symbol: r.symbol, fundingRate: r.fundingRate }));
    const live = () => ctrlRef.current === ctrl && !ctrl.signal.aborted;
    setScan({ ...IDLE, status: "scanning", total: list.length });

    void (async () => {
      try {
        const btcClosed = closedBars(await fetchStrengthKlines("BTCUSDT", ctrl.signal), Date.now());
        const btc = normalizedSeries(btcClosed);
        if (!btc) throw new Error("BTCUSDT returned fewer than 16 closed 15m candles, so there is no baseline");
        if (!live()) return;
        setScan((s) => ({ ...s, btc }));
        for (let i = 0; i < list.length; i += BATCH) {
          const batch = list.slice(i, i + BATCH);
          const raws = await Promise.all(batch.map((x) => fetchStrengthRaw(x.symbol, x.fundingRate, ctrl.signal)));
          if (!live()) return;
          const now = Date.now();
          const add: Record<string, StrengthRow> = {};
          for (const r of raws) add[r.symbol] = analyzeStrength(r, btcClosed, now);
          const failures = raws.filter((r) => r.fut === null);
          setScan((s) => ({ ...s, done: i + batch.length, rows: { ...s.rows, ...add }, failed: s.failed + failures.length }));
          if (failures.length === raws.length) {
            throw new Error(`Scan stopped: every candle request in the last batch failed. ${failures[0]?.futNote ?? ""}`);
          }
        }
        setScan((s) => ({ ...s, status: "done", finishedAt: Date.now() }));
      } catch (e) {
        if (!live()) return;
        setScan((s) => ({ ...s, status: "error", error: errorText(e), finishedAt: Date.now() }));
      }
    })();
  }, [universe]);

  const cancel = useCallback(() => {
    ctrlRef.current?.abort();
    ctrlRef.current = null;
    setScan((s) => (s.status === "scanning" ? { ...s, status: "cancelled", finishedAt: Date.now() } : s));
  }, []);

  return { search, setSearch, minVolM, setMinVolM, universe, scan, start, cancel };
}

export type StrengthApi = ReturnType<typeof useStrength>;