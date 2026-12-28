import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, fetchForwardKlines, fetchRadarDeep, fetchRadarKlines } from "@/lib/binance/api";
import { backoffMultiplier, usedIn } from "@/lib/binance/http";
import {
  addSignal,
  buildReclaimSignal,
  buildSignal,
  evaluate,
  evaluateDeviation,
  forwardReturns,
  needsForwardCheck,
  radarMetrics,
  radarWindow,
  type RadarConfig,
  type RadarDeep,
  type RadarMetrics,
  type RadarWindowId,
  type Signal,
} from "@/lib/binance/radar";

export const RADAR_BATCH = 30;
export const RADAR_TICK_MS = 5000;
export const RADAR_MAX_DEEP = 6;
export const SIGNAL_COOLDOWN_MS = 2 * 60 * 60_000;
export const MAX_SIGNALS = 300;
const STORE_KEY = "pnz.radar.signals.v1";
/** The radar leaves this much of the app's own budgets to the other screens. */
const WEIGHT_CEILING = 800;
const OI_CEILING = 450;

export interface RadarEntry {
  symbol: string;
  scannedAt: number;
  m: RadarMetrics | null;
  /** Why `m` is missing. */
  note: string | null;
  deep: RadarDeep | null;
  /** Trigger-candle close the deep data belongs to. */
  deepFor: number | null;
}

function isAbort(e: unknown) {
  return e instanceof DOMException && e.name === "AbortError";
}

function readStore(): Signal[] {
  const raw = window.localStorage.getItem(STORE_KEY);
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (x): x is Signal =>
      typeof x === "object" && x !== null && typeof (x as Signal).id === "string" && typeof (x as Signal).symbol === "string" &&
      typeof (x as Signal).candleClose === "number" && typeof (x as Signal).price === "number" && typeof (x as Signal).fwd === "object" &&
      (x as Signal).fwd !== null && Array.isArray((x as Signal).reasons),
  );
}

/** Rotating scan of every listed contract, deeper OI/spot requests for anomalies, and the local signal history. */
export function useRadar(symbols: string[], auto: boolean) {
  const [winId, setWinIdState] = useState<RadarWindowId>("5m");
  const [cfg, setCfg] = useState<RadarConfig>({ minRvol: 2, minScore: 50, minReclaimVol: 1.5 });
  const [entries, setEntries] = useState<Record<string, RadarEntry>>({});
  const [pass, setPass] = useState<{ completed: number; lastMs: number | null; lastAt: number | null }>({ completed: 0, lastMs: null, lastAt: null });
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);

  const symbolsRef = useRef(symbols);
  symbolsRef.current = symbols;
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const entriesRef = useRef<Record<string, RadarEntry>>({});
  const signalsRef = useRef<Signal[]>([]);
  const loadedRef = useRef(false);
  const unreadableStoreRef = useRef(false);

  const setWinId = useCallback((id: RadarWindowId) => {
    entriesRef.current = {};
    setEntries({});
    setPass({ completed: 0, lastMs: null, lastAt: null });
    setWinIdState(id);
  }, []);

  useEffect(() => {
    try {
      const list = readStore();
      signalsRef.current = list;
      setSignals(list);
    } catch (e) {
      unreadableStoreRef.current = true;
      setStorageError(`Saved signal history could not be read: ${errorText(e)}`);
    }
    loadedRef.current = true;
    setLoaded(true);
  }, []);

  useEffect(() => {
    signalsRef.current = signals;
    if (!loaded || unreadableStoreRef.current) return;
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(signals));
      setStorageError(null);
    } catch (e) {
      setStorageError(`Signal history could not be saved on this device: ${errorText(e)}`);
    }
  }, [signals, loaded]);

  const ready = symbols.length > 0;
  useEffect(() => {
    if (!auto || !ready) return;
    const ctrl = new AbortController();
    const win = radarWindow(winId);
    let busy = false;
    let cursor = 0;
    let order: string[] = [];
    let passStart = 0;
    let lastTick = 0;

    const run = async () => {
      if (busy || document.hidden) return;
      const now = Date.now();
      if (now - lastTick < RADAR_TICK_MS * backoffMultiplier("futures")) return;
      if (usedIn("futuresWeight") > WEIGHT_CEILING) {
        setScanNote("Scan waiting: the app's own futures request budget is nearly used, the other screens come first.");
        return;
      }
      busy = true;
      lastTick = now;
      try {
        if (cursor === 0) {
          order = [...symbolsRef.current];
          passStart = now;
        }
        const batch = order.slice(cursor, cursor + RADAR_BATCH);
        let failures = 0;
        let firstError: string | null = null;
        const scanned = await Promise.all(
          batch.map(async (symbol): Promise<RadarEntry> => {
            const old = entriesRef.current[symbol];
            try {
              const res = radarMetrics(await fetchRadarKlines(symbol, win, ctrl.signal), Date.now());
              if (!res.ok) {
                const note = res.reason === "stale" ? "No recent candles" : "Fewer than 21 closed candles for this window";
                return { symbol, scannedAt: Date.now(), m: null, note, deep: null, deepFor: null };
              }
              const keep = old && old.deepFor === res.m.candleClose;
              return { symbol, scannedAt: Date.now(), m: res.m, note: null, deep: keep ? old.deep : null, deepFor: keep ? old.deepFor : null };
            } catch (e) {
              if (isAbort(e)) throw e;
              failures++;
              firstError ??= errorText(e);
              return { symbol, scannedAt: Date.now(), m: null, note: errorText(e), deep: null, deepFor: null };
            }
          }),
        );

        // Deeper OI / spot requests only for the strongest anomalies of this batch.
        const c = cfgRef.current;
        const wanted = scanned
          .filter((e) => e.m && e.deepFor === null)
          .map((e) => ({ e, ev: evaluate(e.m as RadarMetrics, null, c) }))
          .filter((x) => ((x.e.m as RadarMetrics).rvol ?? 0) >= c.minRvol || x.ev.score >= c.minScore - 15)
          .sort((a, b) => b.ev.score - a.ev.score);
        const room = Math.max(0, OI_CEILING - usedIn("futuresOiHist"));
        const take = wanted.slice(0, Math.min(RADAR_MAX_DEEP, room));
        for (const x of wanted.slice(take.length)) {
          const why = room === 0 ? "OI history budget reached, not fetched" : `Not fetched: more than ${RADAR_MAX_DEEP} anomalies in this batch`;
          x.e.deep = { oi: null, oiNote: why, spotCvdShare: null, spotNote: why, at: Date.now() };
        }
        await Promise.all(
          take.map(async (x) => {
            const m = x.e.m as RadarMetrics;
            x.e.deep = await fetchRadarDeep(x.e.symbol, win, m.candleClose, ctrl.signal);
            x.e.deepFor = m.candleClose;
          }),
        );
        if (ctrl.signal.aborted) return;

        const next = { ...entriesRef.current };
        for (const e of scanned) next[e.symbol] = e;
        entriesRef.current = next;
        setEntries(next);
        setScanNote(failures > 0 ? `${failures} of ${batch.length} requests in the last batch failed: ${firstError ?? "unknown error"}` : null);

        if (loadedRef.current) {
          const fresh: Signal[] = [];
          for (const e of scanned) {
            if (!e.m) continue;
            const ev = evaluate(e.m, e.deep, c);
            if (ev.status === "bullish" || ev.status === "bearish") fresh.push(buildSignal(e.symbol, win.id, e.m, e.deep, ev, ev.status, Date.now()));
            const dev = evaluateDeviation(e.m.dev, c.minReclaimVol);
            if (dev.state === "confirmed") fresh.push(buildReclaimSignal(e.symbol, win.id, e.m, e.deep, ev, dev, Date.now()));
          }
          if (fresh.length > 0) {
            setSignals((prev) => fresh.reduce((list, s) => addSignal(list, s, SIGNAL_COOLDOWN_MS, MAX_SIGNALS), prev));
          }
        }

        cursor += RADAR_BATCH;
        if (cursor >= order.length) {
          cursor = 0;
          const end = Date.now();
          setPass((p) => ({ completed: p.completed + 1, lastMs: end - passStart, lastAt: end }));
        }
      } catch (e) {
        if (!isAbort(e)) setScanNote(errorText(e));
      } finally {
        busy = false;
      }
    };
    void run();
    const id = setInterval(() => void run(), 1000);
    return () => {
      ctrl.abort();
      clearInterval(id);
    };
  }, [auto, ready, winId]);

  // Forward returns from Binance's own 5m candles, also for signals found before the tab was closed.
  useEffect(() => {
    if (!loaded) return;
    const ctrl = new AbortController();
    let busy = false;
    const run = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const due = signalsRef.current.filter((s) => needsForwardCheck(s, Date.now())).slice(0, 4);
        for (const s of due) {
          let fwd = s.fwd;
          try {
            fwd = forwardReturns(s, await fetchForwardKlines(s.symbol, s.candleClose + 1, ctrl.signal), Date.now());
          } catch (e) {
            if (isAbort(e)) return;
          }
          setSignals((prev) => prev.map((x) => (x.id === s.id ? { ...x, fwd, fwdCheckedAt: Date.now() } : x)));
        }
      } finally {
        busy = false;
      }
    };
    void run();
    const id = setInterval(() => void run(), 30_000);
    return () => {
      ctrl.abort();
      clearInterval(id);
    };
  }, [loaded]);

  const clearSignals = useCallback(() => {
    unreadableStoreRef.current = false;
    setStorageError(null);
    setSignals([]);
  }, []);

  return { winId, setWinId, cfg, setCfg, entries, pass, scanNote, signals, clearSignals, storageError };
}

export type Radar = ReturnType<typeof useRadar>;