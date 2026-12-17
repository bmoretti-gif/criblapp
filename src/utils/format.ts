/**
 * Formatting. One implementation, so a byte count reads the same on every
 * screen and an unknown value is always an em dash — never a zero.
 */

/** The only placeholder for "we do not have this value". */
export const UNKNOWN = '—';
let displayLocale: string | undefined;
export function setDisplayLocale(locale: 'en' | 'pt-BR' | 'es'): void { displayLocale = locale; }

const isNum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/* ------------------------------------------------------------------ *
 * Numbers
 * ------------------------------------------------------------------ */

export function formatNumber(value: number | null | undefined, maximumFractionDigits = 0): string {
  if (!isNum(value)) return UNKNOWN;
  return value.toLocaleString(displayLocale, { maximumFractionDigits });
}

/** Compact form for KPI cards: 41.7M, 1.2K. */
export function formatCompact(value: number | null | undefined): string {
  if (!isNum(value)) return UNKNOWN;
  if (Math.abs(value) < 1000) return formatNumber(value);
  return value.toLocaleString(displayLocale, {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
}

/**
 * Bytes in IEC units.
 *
 * Stream reports fractional bytes (an estimated per-event size), so values
 * below 1 KiB keep one decimal rather than rounding a real 0.4 to "0 B".
 */
export function formatBytes(value: number | null | undefined, fractionDigits?: number): string {
  if (!isNum(value)) return UNKNOWN;
  const negative = value < 0;
  let bytes = Math.abs(value);
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit += 1;
  }
  const digits = fractionDigits ?? (unit === 0 ? (Number.isInteger(bytes) ? 0 : 1) : bytes < 10 ? 2 : 1);
  return `${negative ? '-' : ''}${bytes.toFixed(digits)} ${units[unit]}`;
}

/** Decimal GB, which is how storage and licensing are quoted commercially. */
export function formatGb(value: number | null | undefined, fractionDigits = 1): string {
  if (!isNum(value)) return UNKNOWN;
  return `${value.toLocaleString(displayLocale, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })} GB`;
}

export const bytesToGb = (bytes: number): number => bytes / 1_000_000_000;

/**
 * A percentage.
 *
 * `null` is rendered as an em dash on purpose: "reduction unavailable" and
 * "0% reduction" are different claims, and conflating them is how a dashboard
 * starts lying.
 */
export function formatPercent(
  value: number | null | undefined,
  fractionDigits = 1,
  options: { signed?: boolean } = {},
): string {
  if (!isNum(value)) return UNKNOWN;
  const sign = options.signed && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(fractionDigits)}%`;
}

/** Fixed-width ratio, e.g. "1:2" for sampling. */
export const formatRatio = (ratio: number | null | undefined): string =>
  isNum(ratio) ? `1:${ratio.toFixed(ratio < 10 ? 1 : 0).replace(/\.0$/, '')}` : UNKNOWN;

/**
 * Currency. Returns `null` when no amount or no currency is configured, so
 * callers must handle the "pricing not supplied" case rather than printing $0.
 */
export function formatCurrency(
  value: number | null | undefined,
  currency: string | null | undefined,
): string | null {
  if (!isNum(value) || !currency) return null;
  try {
    return value.toLocaleString(displayLocale, {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    });
  } catch {
    return `${currency} ${formatNumber(value)}`;
  }
}

/* ------------------------------------------------------------------ *
 * Time
 * ------------------------------------------------------------------ */

const pad = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM-DD HH:mm:ss`, in the requested zone. */
export function formatTimestamp(
  epochMs: number | null | undefined,
  timezone: 'Local' | 'UTC' = 'Local',
  options: { seconds?: boolean } = {},
): string {
  if (!isNum(epochMs)) return UNKNOWN;
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return UNKNOWN;
  const get = (unit: 'FullYear' | 'Month' | 'Date' | 'Hours' | 'Minutes' | 'Seconds'): number =>
    timezone === 'UTC'
      ? (d[`getUTC${unit}` as const] as () => number).call(d)
      : (d[`get${unit}` as const] as () => number).call(d);
  const date = `${get('FullYear')}-${pad(get('Month') + 1)}-${pad(get('Date'))}`;
  const time = `${pad(get('Hours'))}:${pad(get('Minutes'))}${
    options.seconds === false ? '' : `:${pad(get('Seconds'))}`
  }`;
  return `${date} ${time}`;
}

/** Short axis label: `HH:mm` within a day, `MM-DD` across days. */
export function formatAxisTime(
  epochMs: number,
  spanMs: number,
  timezone: 'Local' | 'UTC' = 'Local',
): string {
  const d = new Date(epochMs);
  const utc = timezone === 'UTC';
  const hours = utc ? d.getUTCHours() : d.getHours();
  const minutes = utc ? d.getUTCMinutes() : d.getMinutes();
  const month = (utc ? d.getUTCMonth() : d.getMonth()) + 1;
  const day = utc ? d.getUTCDate() : d.getDate();
  if (spanMs > 7 * 86_400_000) return `${pad(month)}-${pad(day)}`;
  if (spanMs > 2 * 86_400_000) return `${pad(day)} ${pad(hours)}:00`;
  return `${pad(hours)}:${pad(minutes)}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (!isNum(ms) || ms < 0) return UNKNOWN;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${Math.round(seconds % 60)}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** "3 minutes ago" — used for dataset freshness. */
export function formatRelative(epochMs: number | null | undefined, now = Date.now()): string {
  if (!isNum(epochMs)) return UNKNOWN;
  const delta = now - epochMs;
  const future = delta < 0;
  const abs = Math.abs(delta);
  const units: Array<[number, string]> = [
    [86_400_000, 'day'],
    [3_600_000, 'hour'],
    [60_000, 'minute'],
    [1_000, 'second'],
  ];
  for (const [ms, label] of units) {
    if (abs >= ms) {
      const count = Math.floor(abs / ms);
      return `${future ? 'in ' : ''}${count} ${label}${count === 1 ? '' : 's'}${future ? '' : ' ago'}`;
    }
  }
  return 'just now';
}

/* ------------------------------------------------------------------ *
 * Time-range resolution
 * ------------------------------------------------------------------ */

const RELATIVE = /^-(\d+)(ms|s|m|h|d|w)$/;

const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

/**
 * Resolves a Cribl time expression to epoch ms.
 *
 * Only the forms the app itself produces are supported; anything else returns
 * `null` so the caller can report the range as unresolvable instead of
 * defaulting to "now" and quietly querying the wrong window.
 */
export function resolveCriblTime(value: string | number, now = Date.now()): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const trimmed = value.trim();
  if (trimmed === 'now') return now;
  const match = RELATIVE.exec(trimmed);
  if (match) return now - Number(match[1]) * UNIT_MS[match[2]];
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Range width in ms, or `null` when either bound cannot be resolved. */
export function rangeDurationMs(
  earliest: string | number,
  latest: string | number,
  now = Date.now(),
): number | null {
  const start = resolveCriblTime(earliest, now);
  const end = resolveCriblTime(latest, now);
  if (start === null || end === null) return null;
  const duration = end - start;
  return duration > 0 ? duration : null;
}

/* ------------------------------------------------------------------ *
 * Identity redaction
 * ------------------------------------------------------------------ */

/**
 * Masks a username while keeping it distinguishable, so an analyst can still
 * correlate rows without the identity being readable over a shared screen.
 */
export function redactUser(user: string | null | undefined, enabled: boolean): string {
  if (!user) return UNKNOWN;
  if (!enabled) return user;
  const [local, domain] = user.split('@');
  const head = local.slice(0, 2);
  const masked = `${head}${'•'.repeat(Math.max(2, local.length - 2))}`;
  return domain ? `${masked}@${domain}` : masked;
}

/** Masks the host portion of an IPv4 address, keeping the /16 network. */
export function redactIp(ip: string | null | undefined, enabled: boolean): string {
  if (!ip) return UNKNOWN;
  if (!enabled) return ip;
  const parts = ip.split('.');
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.x.x`;
  const segments = ip.split(':');
  return segments.length > 2 ? `${segments.slice(0, 2).join(':')}::` : ip;
}

/* ------------------------------------------------------------------ *
 * CSV
 * ------------------------------------------------------------------ */

/**
 * Serializes rows to CSV for evidence export.
 *
 * Values starting with a formula character are prefixed with a quote so a
 * spreadsheet treats them as text — an exported log line beginning with `=`
 * must never execute in Excel.
 */
export function toCsv(columns: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const escape = (value: string | number | null | undefined): string => {
    if (value === null || value === undefined) return '';
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [columns.map(escape).join(','), ...rows.map((row) => row.map(escape).join(','))].join('\n');
}
