/**
 * Coercion and validation primitives shared by the adapters.
 *
 * This file exists because of one rule from the app's charter: *missing data
 * must stay representable as missing*. Every helper here returns `undefined`
 * (or `null`) when the input cannot be honestly interpreted, and NEVER a
 * placeholder like `0`, `""` or `"unknown"`. A zero that came from a parse
 * failure is indistinguishable from a measured zero once it reaches a chart,
 * and that is exactly the class of bug this app is built to avoid.
 *
 * It also centralizes the Fortinet-specific "absent" tokens. FortiGate does not
 * omit fields it has no value for — it emits `user="N/A"`, `assignip=N/A`,
 * `hostname="N/A"`, `snprev="N/A"`. Verified on real Smart Fit syslog: 623 of
 * 1000 events carry a `user` key and a large share of those are the literal
 * string `N/A`. Treating that as a username would invent an identity and put a
 * fake "N/A" row at the top of every top-users table.
 */

/* ------------------------------------------------------------------ *
 * Absent-value tokens
 * ------------------------------------------------------------------ */

/**
 * Values FortiGate uses to mean "this field has no value".
 *
 * Deliberately NOT in this list: `unknown`, `unknown.tcp`, `Reserved`,
 * `Unknown Issuer`. Those are real FortiGate values with real meaning
 * (unauthenticated user, unclassified application, RFC1918 source) and
 * collapsing them into "missing" would hide a genuine finding.
 */
const ABSENT_TOKENS = new Set(['n/a', 'na', 'null', 'undefined', '-', '(null)']);

/** True when a raw source value should be treated as absent rather than data. */
export function isAbsentToken(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed === '' || ABSENT_TOKENS.has(trimmed.toLowerCase());
}

/* ------------------------------------------------------------------ *
 * Scalar coercion
 * ------------------------------------------------------------------ */

/**
 * A source value as a trimmed string, or `undefined`.
 *
 * Numbers and booleans are stringified on purpose: Cribl Search returns
 * `policyid` as a number (`100`) while the raw syslog line carries it as text
 * (`policyid=100`), and the normalized event declares it a string. Coercing in
 * one place is what stops two panels keying the same policy differently.
 */
export function toStr(value: unknown): string | undefined {
  if (isAbsentToken(value)) return undefined;
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value === 'boolean') return String(value);
  return undefined;
}

/**
 * A source value as a finite number, or `undefined`.
 *
 * Returns `undefined` — never `0` — for a value that is present but not
 * numeric, so the caller can report "invalid numeric field" as a data-quality
 * finding instead of silently contributing a zero to a `sum()`.
 */
export function toNum(value: unknown): number | undefined {
  if (isAbsentToken(value)) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    // Reject anything that is not a plain decimal number. `Number("")` is 0 and
    // `Number("0x10")` is 16; neither is a safe reading of a log field.
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** A non-negative integer, or `undefined`. Used for ports and counters. */
export function toInt(value: unknown): number | undefined {
  const n = toNum(value);
  if (n === undefined) return undefined;
  return Number.isInteger(n) ? n : Math.trunc(n);
}

/**
 * True when a value was present in the source but could not be read as a
 * number. This is the signal behind the "invalid numeric field" finding.
 */
export const isInvalidNumeric = (value: unknown): boolean =>
  !isAbsentToken(value) && toNum(value) === undefined;

/* ------------------------------------------------------------------ *
 * Timestamps
 * ------------------------------------------------------------------ */

/**
 * Normalizes any timestamp FortiGate or Cribl Search can hand us to epoch
 * milliseconds, or `undefined` when it cannot be read.
 *
 * Four magnitudes occur in real data and they are only distinguishable by size:
 *   - `_time: 1784841911.495`         epoch SECONDS, fractional (Cribl Search)
 *   - `_time: 1784841911495`          epoch milliseconds
 *   - `eventtime: 1784841911495893`   MICROSECONDS (acme_fortigate_demo)
 *   - `eventtime: 1792458028459053044` NANOSECONDS (real Smart Fit FortiGate 7.4)
 * Guessing the unit wrong puts every event in 1970 or in the year 58000, which
 * silently empties every time-bucketed panel, so the thresholds below are
 * deliberately wide and explicit rather than clever.
 */
const SEC_MAX = 1e11; // ~year 5138 in seconds
const MS_MAX = 1e14; // ~year 5138 in milliseconds
const US_MAX = 1e17; // ~year 5138 in microseconds

export function toEpochMs(value: unknown): number | undefined {
  if (isAbsentToken(value)) return undefined;

  if (typeof value === 'number' || /^[+-]?\d+\.?\d*$/.test(String(value).trim())) {
    const n = toNum(value);
    if (n === undefined || n <= 0) return undefined;
    if (n < SEC_MAX) return Math.round(n * 1000);
    if (n < MS_MAX) return Math.round(n);
    if (n < US_MAX) return Math.round(n / 1000);
    return Math.round(n / 1_000_000);
  }

  // ISO-8601 and anything else Date can parse. `Date.parse` returns NaN rather
  // than throwing, which we convert to `undefined` so it cannot leak into a chart.
  const parsed = Date.parse(String(value).trim());
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Builds epoch ms from FortiGate's split `date`/`time`/`tz` fields.
 *
 * Last resort only: these are the device's own clock rendering, and the `tz`
 * offset is what makes them interpretable at all. Without `tz` we refuse rather
 * than assume UTC, because Smart Fit spans -0300, -0500 and -0600 and a wrong
 * assumption would smear events across hours.
 */
export function fromDateTimeTz(
  date: unknown,
  time: unknown,
  tz: unknown,
): number | undefined {
  const d = toStr(date);
  const t = toStr(time);
  const z = toStr(tz);
  if (!d || !t || !z) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}:\d{2}$/.test(t)) return undefined;
  if (!/^[+-]\d{4}$/.test(z)) return undefined;
  const offset = `${z.slice(0, 3)}:${z.slice(3)}`;
  const parsed = Date.parse(`${d}T${t}${offset}`);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/* ------------------------------------------------------------------ *
 * Geographic coordinates
 * ------------------------------------------------------------------ */

/**
 * A latitude in range, or `undefined`.
 *
 * `0` is a valid latitude, so the range check cannot be a truthiness check.
 * But a *missing* coordinate must never become `0`: (0, 0) is in the Gulf of
 * Guinea, and a map marker there for a São Paulo gym is a fabricated location.
 */
export function toLatitude(value: unknown): number | undefined {
  const n = toNum(value);
  if (n === undefined) return undefined;
  return n >= -90 && n <= 90 ? n : undefined;
}

/** A longitude in range, or `undefined`. Same (0,0) reasoning as latitude. */
export function toLongitude(value: unknown): number | undefined {
  const n = toNum(value);
  if (n === undefined) return undefined;
  return n >= -180 && n <= 180 ? n : undefined;
}

/**
 * A coordinate pair, or `undefined` when either half is unusable.
 *
 * Half a coordinate is not a location, so we never keep one of the two.
 */
export function toCoordinates(
  latitude: unknown,
  longitude: unknown,
): { latitude: number; longitude: number } | undefined {
  const lat = toLatitude(latitude);
  const lon = toLongitude(longitude);
  if (lat === undefined || lon === undefined) return undefined;
  return { latitude: lat, longitude: lon };
}

/* ------------------------------------------------------------------ *
 * Identifier shapes
 * ------------------------------------------------------------------ */

/**
 * FortiGate serial numbers / device ids, e.g. `FGT40FTK22072614`,
 * `FWF40FTK23007552`, `FG2H0GT924906829` (all observed on real Smart Fit data)
 * and `FGTACME010000000001` (demo dataset). Deliberately loose — a device id we
 * do not recognize is still a device id, and rejecting it would drop telemetry.
 */
export const isPlausibleDevid = (value: string): boolean =>
  /^[A-Z0-9][A-Z0-9_-]{5,63}$/i.test(value.trim());

/** A MAC address in colon or hyphen form. */
export const isMacAddress = (value: string): boolean =>
  /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(value.trim());

/* ------------------------------------------------------------------ *
 * Issue reporting
 * ------------------------------------------------------------------ */

/**
 * A validation problem with enough context to show the user which input caused
 * it. `row` is 1-based and counts the header, matching what a spreadsheet shows.
 */
export interface ValidationIssue {
  row?: number;
  field?: string;
  message: string;
}

export const issue = (message: string, row?: number, field?: string): ValidationIssue => ({
  message,
  row,
  field,
});

/** Renders issues as the flat `string[]` the inventory parser contract uses. */
export const issueText = (i: ValidationIssue): string =>
  [i.row !== undefined ? `row ${i.row}` : null, i.field ? `field "${i.field}"` : null, i.message]
    .filter(Boolean)
    .join(': ');

/* ------------------------------------------------------------------ *
 * Counting helper used by data-quality detection
 * ------------------------------------------------------------------ */

/**
 * Counts occurrences of a key. Returned as a `Map` so callers can report the
 * *measured* variants they found rather than a hardcoded expectation.
 */
export function tally<T>(values: Iterable<T>): Map<T, number> {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

/** `tally` output as a descending, bounded list — ready to put in a message. */
export function topTally<T>(counts: Map<T, number>, limit = 10): Array<[T, number]> {
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}
