// Throttled, read-only HTTP client for Binance PUBLIC market-data endpoints.
// Calls go straight from the browser (both hosts send CORS headers); no keys, no proxy.

export type Venue = "futures" | "spot";
export type ErrorKind =
  | "rate_limit"
  | "banned"
  | "region"
  | "network"
  | "timeout"
  | "http"
  | "parse"
  | "invalid_symbol"
  | "paused";

export class BinanceError extends Error {
  readonly kind: ErrorKind;
  readonly status: number | null;
  readonly code: number | null;
  constructor(
    kind: ErrorKind,
    message: string,
    status: number | null = null,
    code: number | null = null,
  ) {
    super(message);
    this.name = "BinanceError";
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

export const HOSTS: Record<Venue, string> = {
  futures: "https://fapi.binance.com",
  spot: "https://data-api.binance.vision",
};

export type BucketKey = "futuresWeight" | "futuresOiHist" | "spotWeight";

/** `limit` is Binance's documented per-IP limit; `budget` is the share this app allows itself. */
export const BUCKETS: Record<
  BucketKey,
  { windowMs: number; budget: number; limit: number; unit: string }
> = {
  futuresWeight: { windowMs: 60_000, budget: 1200, limit: 2400, unit: "weight / 1 min" },
  futuresOiHist: { windowMs: 300_000, budget: 600, limit: 1000, unit: "requests / 5 min" },
  spotWeight: { windowMs: 60_000, budget: 3000, limit: 6000, unit: "weight / 1 min" },
};

const usage: Record<BucketKey, { at: number; cost: number }[]> = {
  futuresWeight: [],
  futuresOiHist: [],
  spotWeight: [],
};

/** Usage counted by this app in the bucket's window (Binance's own usage header is not readable from a browser). */
export function usedIn(bucket: BucketKey, now: number = Date.now()): number {
  const arr = usage[bucket];
  const cutoff = now - BUCKETS[bucket].windowMs;
  for (;;) {
    const first = arr[0];
    if (!first || first.at > cutoff) break;
    arr.shift();
  }
  let sum = 0;
  for (const e of arr) sum += e.cost;
  return sum;
}

export type VenueState = "idle" | "ok" | "error" | "rate_limited" | "blocked";

export interface VenueStatus {
  state: VenueState;
  lastOkAt: number | null;
  lastError: { kind: ErrorKind; message: string; at: number } | null;
  pausedUntil: number | null;
  consecutiveFailures: number;
  requests: number;
  failures: number;
}

export type NetStatus = Record<Venue, VenueStatus>;

function blankVenue(): VenueStatus {
  return {
    state: "idle",
    lastOkAt: null,
    lastError: null,
    pausedUntil: null,
    consecutiveFailures: 0,
    requests: 0,
    failures: 0,
  };
}

const INITIAL: NetStatus = { futures: blankVenue(), spot: blankVenue() };
let status: NetStatus = INITIAL;
const listeners = new Set<() => void>();

function update(venue: Venue, patch: Partial<VenueStatus>) {
  status = { ...status, [venue]: { ...status[venue], ...patch } };
  for (const l of listeners) l();
}

export const netStore = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
  getSnapshot: () => status,
  getServerSnapshot: () => INITIAL,
};

/** Multiplier applied to auto-refresh intervals after consecutive failures (1, 2, 4, 8, 16). */
export function backoffMultiplier(venue: Venue): number {
  return 2 ** Math.min(status[venue].consecutiveFailures, 4);
}

class Gate {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly max: number;
  constructor(max: number) {
    this.max = max;
  }
  async acquire() {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }
  release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
}

const gates: Record<Venue, Gate> = { futures: new Gate(6), spot: new Gate(6) };
const TIMEOUT_MS = 12_000;

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function assertNotPaused(venue: Venue) {
  const until = status[venue].pausedUntil;
  if (until !== null && Date.now() < until) {
    const secs = Math.ceil((until - Date.now()) / 1000);
    const why = status[venue].lastError?.message ?? "previous error";
    throw new BinanceError("paused", `Requests paused for ${secs}s (backoff). Reason: ${why}`);
  }
}

function recordOk(venue: Venue) {
  const v = status[venue];
  update(venue, {
    state: "ok",
    lastOkAt: Date.now(),
    pausedUntil: null,
    consecutiveFailures: 0,
    requests: v.requests + 1,
  });
}

function recordFailure(venue: Venue, err: BinanceError, pauseMs: number) {
  const v = status[venue];
  const state: VenueState =
    err.kind === "rate_limit" || err.kind === "banned"
      ? "rate_limited"
      : err.kind === "region"
        ? "blocked"
        : "error";
  update(venue, {
    state,
    lastError: { kind: err.kind, message: err.message, at: Date.now() },
    pausedUntil: pauseMs > 0 ? Date.now() + pauseMs : v.pausedUntil,
    consecutiveFailures: v.consecutiveFailures + 1,
    requests: v.requests + 1,
    failures: v.failures + 1,
  });
}

export interface RequestOpts {
  /** Documented request weight of the endpoint. */
  weight: number;
  /** Extra buckets this request counts against (e.g. the openInterestHist 5-minute limit). */
  extraBucket?: BucketKey;
  signal?: AbortSignal;
}

async function waitForBudget(venue: Venue, opts: RequestOpts) {
  const checks: [BucketKey, number][] = [
    [venue === "futures" ? "futuresWeight" : "spotWeight", opts.weight],
  ];
  if (opts.extraBucket) checks.push([opts.extraBucket, 1]);
  for (const [bucket, cost] of checks) {
    while (usedIn(bucket) + cost > BUCKETS[bucket].budget) {
      await sleep(1000, opts.signal);
    }
  }
  const now = Date.now();
  for (const [bucket, cost] of checks) usage[bucket].push({ at: now, cost });
}

export async function binanceGet(
  venue: Venue,
  path: string,
  params: Record<string, string | number>,
  opts: RequestOpts,
): Promise<unknown> {
  assertNotPaused(venue);
  const gate = gates[venue];
  await gate.acquire();
  try {
    await waitForBudget(venue, opts);
    assertNotPaused(venue);
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const url = new URL(path, HOSTS[venue]);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));

    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, TIMEOUT_MS);
    const onAbort = () => ctrl.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    let res: Response;
    try {
      res = await fetch(url.toString(), { signal: ctrl.signal, cache: "no-store" });
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      const err = timedOut
        ? new BinanceError("timeout", `No response from ${url.host} within ${TIMEOUT_MS / 1000}s`)
        : new BinanceError(
            "network",
            `Could not reach ${url.host} from this browser (offline, blocked network, or a regional restriction).`,
          );
      recordFailure(venue, err, 0);
      throw err;
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }

    const text = await res.text();
    let body: unknown = null;
    let parsed = false;
    try {
      body = JSON.parse(text);
      parsed = true;
    } catch {
      parsed = false;
    }

    if (!res.ok) {
      const rec = parsed && body && typeof body === "object" ? (body as Record<string, unknown>) : {};
      const code = typeof rec["code"] === "number" ? rec["code"] : null;
      const msg = typeof rec["msg"] === "string" ? rec["msg"] : res.statusText || "no message";
      const retryAfter = Number(res.headers.get("retry-after"));
      const retryMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null;
      const n = status[venue].consecutiveFailures;

      if (res.status === 429) {
        const pause = retryMs ?? Math.min(60_000 * 2 ** n, 600_000);
        const err = new BinanceError("rate_limit", `Rate limit hit (HTTP 429): ${msg}`, 429, code);
        recordFailure(venue, err, pause);
        throw err;
      }
      if (res.status === 418) {
        const pause = retryMs ?? Math.min(300_000 * 2 ** n, 1_800_000);
        const err = new BinanceError("banned", `IP temporarily banned by Binance (HTTP 418): ${msg}`, 418, code);
        recordFailure(venue, err, pause);
        throw err;
      }
      if (res.status === 451 || res.status === 403) {
        const err = new BinanceError(
          "region",
          `Binance refused this location or network (HTTP ${res.status}): ${msg}. The app does not work around regional restrictions.`,
          res.status,
          code,
        );
        recordFailure(venue, err, 300_000);
        throw err;
      }
      if (code === -1121) {
        // The venue answered correctly: the symbol just does not exist there.
        recordOk(venue);
        throw new BinanceError("invalid_symbol", "Symbol not listed on this venue", res.status, code);
      }
      const err = new BinanceError("http", `HTTP ${res.status} from ${url.pathname}: ${msg}`, res.status, code);
      recordFailure(venue, err, 0);
      throw err;
    }

    if (!parsed) {
      const err = new BinanceError("parse", `Response from ${url.pathname} was not valid JSON`, res.status);
      recordFailure(venue, err, 0);
      throw err;
    }
    recordOk(venue);
    return body;
  } finally {
    gate.release();
  }
}

/** Marks a response whose JSON did not have the documented shape. */
export function reportParseFailure(venue: Venue, message: string): BinanceError {
  const err = new BinanceError("parse", message);
  recordFailure(venue, err, 0);
  return err;
}

export function resetNetForTests() {
  status = { futures: blankVenue(), spot: blankVenue() };
  for (const k of Object.keys(usage) as BucketKey[]) usage[k].length = 0;
}