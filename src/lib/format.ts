export const NA = "N/A";

export function fmtPrice(n: number | null): string {
  if (n === null) return NA;
  const a = Math.abs(n);
  if (a >= 100) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (a >= 1) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return n.toLocaleString("en-US", { maximumSignificantDigits: 5 });
}

export function fmtPct(n: number | null, digits = 2, signed = true): string {
  if (n === null) return NA;
  const s = n.toFixed(digits);
  return `${signed && n > 0 ? "+" : ""}${s}%`;
}

export function fmtPp(n: number | null): string {
  if (n === null) return NA;
  return `${n > 0 ? "+" : ""}${n.toFixed(2)} pp`;
}

/** Compact USDT amount: 1.23B, 45.6M, 7.8K. */
export function fmtUsd(n: number | null, signed = false): string {
  if (n === null) return NA;
  const a = Math.abs(n);
  const sign = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  let body: string;
  if (a >= 1e9) body = `${(a / 1e9).toFixed(2)}B`;
  else if (a >= 1e6) body = `${(a / 1e6).toFixed(2)}M`;
  else if (a >= 1e3) body = `${(a / 1e3).toFixed(1)}K`;
  else body = a.toFixed(0);
  return `${sign}${body}`;
}

export function fmtNumber(n: number, maxDigits = 2): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: maxDigits });
}

export function fmtTimeUtc(ms: number | null): string {
  if (ms === null) return "—";
  return `${new Date(ms).toISOString().slice(11, 19)} UTC`;
}

export function fmtDateTimeUtc(ms: number | null): string {
  if (ms === null) return "—";
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function fmtCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p = (v: number) => String(v).padStart(2, "0");
  return `${p(h)}:${p(m)}:${p(s)}`;
}

export function fmtAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s ago`;
  return `${Math.floor(m / 60)}h ${m % 60}m ago`;
}