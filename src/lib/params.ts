// Query parameters read the one safe way.
//
// `Number("1.5") || 10` hands a fraction to `LIMIT ?`, and SQLite rejects a fractional LIMIT —
// a 500 for something the caller typed. `"abc"` reaches SQL as NaN the same way, and
// `new Date(Number("9".repeat(30)))` throws a RangeError instead of answering. Every list
// surface uses these two helpers so the rule is one rule: a value that is not a plain integer
// is the default, a plain integer is clamped, and a date that cannot exist is "no filter".
const MAX_EPOCH_MS = 8_640_000_000_000_000; // Date's own range, a year past 275760

/**
 * A bounded integer from a query string.
 *
 * Only plain decimal integers are accepted: `1.5`, `1e9`, `abc`, `Infinity` and `%00` all take
 * the fallback instead of reaching SQL. `+7` and `007` are still integers and are read as 7.
 */
export function intParam(raw: string | undefined | null, fallback: number, min: number, max: number): number {
  const text = String(raw ?? "").trim();
  if (!/^[+-]?\d{1,12}$/.test(text)) return fallback;
  const value = Number(text);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

/**
 * `intParam` that also says whether the caller's number had to be clamped to the allowed range,
 * so a list answer can carry `limit_clamped: true` instead of silently returning fewer rows than
 * were asked for. An absent or non-numeric value takes the fallback and is not a clamp.
 */
export function intParamClamped(
  raw: string | undefined | null,
  fallback: number,
  min: number,
  max: number,
): { value: number; clamped: boolean } {
  const text = String(raw ?? "").trim();
  if (!text || !/^[+-]?\d{1,12}$/.test(text)) return { value: fallback, clamped: false };
  const value = Number(text);
  if (!Number.isFinite(value)) return { value: fallback, clamped: false };
  const truncated = Math.trunc(value);
  if (truncated < min) return { value: min, clamped: true };
  if (truncated > max) return { value: max, clamped: true };
  return { value: truncated, clamped: false };
}

/**
 * `since=` as an ISO timestamp for the `updated_at > ?` filters.
 *
 * Epoch milliseconds are accepted because that is what the older clients sent. A value outside
 * Date's range is dropped rather than thrown: the caller gets the unfiltered first page instead
 * of a 500, which is the same answer an absent `since` gives.
 */
export function isoSinceParam(raw: string | undefined | null): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  if (/^\d{1,16}$/.test(text)) {
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0 || value > MAX_EPOCH_MS) return "";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toISOString();
  }
  // A caller may send its own ISO string; keep it only when it parses.
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return "";
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? "" : text;
}

/** `decodeURIComponent` that answers null instead of throwing on a stray `%`. */
export function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}
