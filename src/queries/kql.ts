/**
 * KQL construction and escaping.
 *
 * Every query the app sends is assembled here. User input reaches Cribl Search
 * only through these helpers, which is the app's defence against query
 * injection: a username of `" | export to s3 ...` must end up as a literal
 * string comparison, never as pipeline syntax.
 *
 * The rule for the whole app: aggregate server-side. A panel asks for tens of
 * rows of summary, never for millions of raw events.
 *
 * DIALECT — verified live against the Cribl Search API, not assumed
 * ----------------------------------------------------------------
 * Cribl Search is a KUSTO dialect. It is NOT JavaScript, and the parser
 * rejects JS idioms outright (HTTP 400, `name: "KustoError"`). Each of the
 * following was confirmed by submitting both forms to
 * `POST /m/default_search/search/jobs` on a live org:
 *
 *   boolean    `a && b`                        -> 400 mismatched input '&'
 *              `a and b`                       -> 200                     USE
 *   sorting    `sort count desc`               -> 400 missing '=' at 'desc'
 *              `sort by count desc`            -> 200                     USE
 *   substring  `f.toString().includes("x")`    -> 400 mismatched input 'toString'
 *              `f contains "x"`                -> 200, case-INSENSITIVE   USE
 *   prefix     `f.toString().startsWith("x")`  -> 400
 *              `f startswith "x"`              -> 200                     USE
 *   null       `f != null`                     -> 200 but semantically weak
 *              `isnotnull(f)`                  -> 200                     USE
 *   casting    `policyid.toString() == "100"`  -> 400
 *              `tostring(policyid) == "100"`   -> 200                     USE
 *
 * No method may be called on a field. Use Kusto scalar functions
 * (`tolower`, `tostring`, `strlen`, `isnull`, `isnotnull`) and operators
 * (`contains`, `startswith`, `in`, `has`) instead.
 *
 * CASE SENSITIVITY — the trap that silently zeroes a panel
 * -------------------------------------------------------
 * Fortinet's `type` field is NOT reliably lowercase. A live sample shows
 * `type="traffic"`, `type="event"` and `type="waf"` lowercase alongside
 * `type="UTM"` uppercase (944 webfilter + 637 ips + 343 virus events, all
 * uppercase). `type=="utm"` therefore matches ZERO of them while looking
 * perfectly correct. Every comparison against `type` goes through
 * `tolower(...)`, which is why `CATEGORY_PREDICATES` reads the way it does.
 */

import type { InventoryMapping, UnitRecord } from '../types';
import { searchTime } from '../services/search-time';

/* ------------------------------------------------------------------ *
 * Escaping / validation primitives
 * ------------------------------------------------------------------ */

/**
 * Escapes a value for use inside a double-quoted KQL string literal.
 *
 * Backslash first, then the quote — reversing the order would double-escape
 * the backslashes we just inserted.
 */
export function escapeString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    // Control characters have no business in a query literal and can break the
    // line-oriented wire format.
    .replace(/[\u0000-\u001f\u007f]/g, '');
}

/** A double-quoted, fully escaped KQL string literal. */
export const quote = (value: string): string => `"${escapeString(value)}"`;

/**
 * Field/identifier names are never interpolated from free user input. Only
 * names matching this pattern are accepted; anything else is a programming
 * error or an injection attempt, and throws rather than degrading silently.
 */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.]{0,127}$/;

export function assertIdentifier(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`Unsafe KQL identifier: ${JSON.stringify(name)}`);
  }
  return name;
}

/** Dataset ids allow a slightly wider character set than field names. */
const DATASET_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

export function assertDatasetId(id: string): string {
  if (!DATASET_ID.test(id)) {
    throw new Error(`Unsafe dataset id: ${JSON.stringify(id)}`);
  }
  return id;
}

/** Numbers must be finite before they are pasted into a query. */
export function num(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`Non-finite number in query: ${value}`);
  return String(value);
}

/* ------------------------------------------------------------------ *
 * Predicates
 * ------------------------------------------------------------------ */

export type Predicate = string;

export const eq = (field: string, value: string | number): Predicate =>
  typeof value === 'number'
    ? `${assertIdentifier(field)}==${num(value)}`
    : `${assertIdentifier(field)}==${quote(value)}`;

export const neq = (field: string, value: string | number): Predicate =>
  typeof value === 'number'
    ? `${assertIdentifier(field)}!=${num(value)}`
    : `${assertIdentifier(field)}!=${quote(value)}`;

/**
 * Case-insensitive comparison, for fields whose casing varies across Fortinet
 * event types (`type` above all). `tolower` is a Kusto scalar function.
 */
export const eqInsensitive = (field: string, value: string): Predicate =>
  `tolower(${assertIdentifier(field)})==${quote(value.toLowerCase())}`;

/**
 * Substring match. Kusto's `contains` operator is already case-insensitive,
 * so no `tolower` wrapper is needed (and `contains_cs` is the case-sensitive
 * variant if ever required).
 */
export const contains = (field: string, value: string): Predicate =>
  `${assertIdentifier(field)} contains ${quote(value)}`;

/** Prefix match via the native operator. */
export const startsWith = (field: string, value: string): Predicate =>
  `${assertIdentifier(field)} startswith ${quote(value)}`;

/** Membership via the native `in` operator rather than a chain of ORs. */
export const isIn = (field: string, values: Array<string | number>): Predicate => {
  if (values.length === 0) return 'false';
  const literals = values.map((v) => (typeof v === 'number' ? num(v) : quote(v)));
  return `${assertIdentifier(field)} in (${literals.join(', ')})`;
};

/** Compares a numeric-or-string field as a string, e.g. `policyid`. */
export const eqAsString = (field: string, value: string): Predicate =>
  `tostring(${assertIdentifier(field)})==${quote(value)}`;

export const exists = (field: string): Predicate => {
  const f = assertIdentifier(field);
  return `isnotnull(${f}) and ${f}!=""`;
};

export const missing = (field: string): Predicate => {
  const f = assertIdentifier(field);
  return `isnull(${f}) or ${f}==""`;
};

const join = (operator: 'and' | 'or', parts: Array<Predicate | null | undefined | false>): Predicate => {
  const kept = parts.filter((p): p is Predicate => Boolean(p));
  if (kept.length === 0) return 'true';
  // Always parenthesize when combining, because a bare `isnull(f) or f==""`
  // would otherwise bind loosely and silently widen the filter.
  return kept.length === 1 ? kept[0] : kept.map((p) => `(${p})`).join(` ${operator} `);
};

export const and = (...parts: Array<Predicate | null | undefined | false>): Predicate =>
  join('and', parts);

export const or = (...parts: Array<Predicate | null | undefined | false>): Predicate =>
  join('or', parts);

export const not = (predicate: Predicate): Predicate => `not(${predicate})`;

/* ------------------------------------------------------------------ *
 * Input shape validation (used by the Investigation Center)
 * ------------------------------------------------------------------ */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6 = /^[0-9a-fA-F:]{2,45}$/;

export function isIpAddress(value: string): boolean {
  const v4 = IPV4.exec(value.trim());
  if (v4) return v4.slice(1).every((octet) => Number(octet) <= 255);
  return value.includes(':') && IPV6.test(value.trim());
}

/** CIDR, for subnet-scoped investigations. */
export function isCidr(value: string): boolean {
  const [addr, bits] = value.trim().split('/');
  if (!addr || bits === undefined) return false;
  const prefix = Number(bits);
  return isIpAddress(addr) && Number.isInteger(prefix) && prefix >= 0 && prefix <= 128;
}

export type InvestigationTermKind =
  | 'ip'
  | 'cidr'
  | 'user'
  | 'device'
  | 'policy'
  | 'session'
  | 'hostname'
  | 'url'
  | 'mac'
  | 'free-text';

/**
 * Infers what the analyst typed so the Investigation Center can scope the query
 * without making them pick a field first. Inference only ever *narrows* to a
 * safe predicate; it never changes the literal they typed, and the UI shows
 * which field was inferred so they can override it.
 */
export function inferTermKind(raw: string): InvestigationTermKind {
  const value = raw.trim();
  if (!value) return 'free-text';
  if (isCidr(value)) return 'cidr';
  if (isIpAddress(value)) return 'ip';
  if (/^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/.test(value)) return 'mac';
  if (/^\d{1,10}$/.test(value)) return 'policy';
  if (/^(https?:\/\/|\/)/.test(value)) return 'url';
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/.test(value)) return 'hostname';
  if (/^FGT[0-9A-Z]+$/i.test(value) || /^[A-Za-z0-9-]+-FGT-\d+$/i.test(value)) return 'device';
  if (/^[A-Za-z0-9._\\@-]+$/.test(value)) return 'user';
  return 'free-text';
}

/** Builds the predicate for an investigation term of a known kind. */
export function predicateForTerm(kind: InvestigationTermKind, value: string): Predicate {
  const v = value.trim();
  switch (kind) {
    case 'ip':
      return or(eq('srcip', v), eq('dstip', v));
    case 'cidr': {
      // A `cidr_match`-style function is not assumed to exist on every Cribl
      // Search version, so we do prefix matching on the network portion. This
      // is only exact on octet boundaries — the UI states that, rather than
      // pretending to do real subnet arithmetic.
      const [addr, bitsRaw] = v.split('/');
      const bits = Number(bitsRaw);
      const octets = addr.split('.');
      const keep = Math.max(1, Math.floor(bits / 8));
      const prefix = `${octets.slice(0, keep).join('.')}.`;
      return or(startsWith('srcip', prefix), startsWith('dstip', prefix));
    }
    case 'mac':
      return or(eq('srcmac', v), eq('stamac', v));
    case 'user':
      return eq('user', v);
    case 'device':
      return or(eq('devname', v), eq('devid', v));
    case 'policy':
      // `policyid` arrives as a number on some events and a string on others.
      return eqAsString('policyid', v);
    case 'session':
      return eqAsString('sessionid', v);
    case 'hostname':
      return or(eq('hostname', v), contains('url', v));
    case 'url':
      return contains('url', v);
    case 'free-text':
    default:
      return contains('_raw', v);
  }
}

/* ------------------------------------------------------------------ *
 * Fortinet event categories
 * ------------------------------------------------------------------ */

/**
 * Category predicates, derived from Fortinet's own `type`/`subtype` taxonomy.
 *
 * This is the one place the app decides "what counts as wireless", so the
 * Executive Overview and the Wi-Fi module can never disagree on a count.
 *
 * Two live-data facts shape these definitions:
 *  1. `type` casing varies, so every `type` test uses `tolower`.
 *  2. SSL inspection events appear BOTH as top-level `type="ssl"`
 *     (e.g. `ssl/ssl-handshake`, `ssl/ssl-server-cert-info`) AND under UTM
 *     (`UTM/ssl-exempt`). Matching only one of the two under-counts, so the
 *     predicate accepts either.
 */
export const CATEGORY_PREDICATES = {
  'traffic-forward': `tolower(type)=="traffic" and tolower(subtype)=="forward"`,
  'traffic-local': `tolower(type)=="traffic" and tolower(subtype)=="local"`,
  'app-control': `tolower(type)=="utm" and tolower(subtype)=="app-ctrl"`,
  'web-filter': `tolower(type)=="utm" and tolower(subtype) startswith "webfilter"`,
  auth: `tolower(type)=="event" and tolower(subtype)=="user"`,
  wireless: `tolower(type)=="event" and tolower(subtype)=="wireless"`,
  vpn: `tolower(type)=="event" and tolower(subtype)=="vpn"`,
  ssl: `tolower(type)=="ssl" or (tolower(type)=="utm" and tolower(subtype) startswith "ssl")`,
  system: `tolower(type)=="event" and tolower(subtype)=="system"`,
} as const satisfies Record<string, Predicate>;

export type CategoryKey = keyof typeof CATEGORY_PREDICATES;

/* ------------------------------------------------------------------ *
 * Query assembly
 * ------------------------------------------------------------------ */

export interface QueryParts {
  dataset: string;
  /** Predicates ANDed into the leading `where`. */
  where?: Array<Predicate | null | undefined | false>;
  /** Pipeline stages appended verbatim. Built by this module only. */
  stages?: string[];
}

/**
 * Assembles a dataset-scoped query.
 *
 * The leading `dataset="..."` term is what lets Cribl Search push the filter
 * down to the dataset provider, so it always comes first.
 */
export function buildQuery({ dataset, where = [], stages = [] }: QueryParts): string {
  const head = `dataset=${quote(assertDatasetId(dataset))}`;
  const filters = where.filter((p): p is Predicate => Boolean(p));
  const segments = [head];
  if (filters.length) segments.push(`where ${and(...filters)}`);
  segments.push(...stages);
  return segments.join('\n| ');
}

/** `summarize count() by <field>` with a bounded, sorted result. */
export function countBy(field: string, limit = 20, alias = 'count'): string[] {
  const f = assertIdentifier(field);
  const a = assertIdentifier(alias);
  return [`summarize ${a}=count() by ${f}`, `sort by ${a} desc`, `limit ${num(limit)}`];
}

/**
 * Count plus measured raw bytes, for volume-contribution analysis.
 *
 * `strlen(_raw)` measures the event as Search sees it. It is an honest proxy
 * for telemetry volume but is NOT the same as the bytes Stream routes or the
 * bytes FortiAnalyzer is licensed on — callers label it accordingly.
 */
export function countAndBytesBy(field: string, limit = 20): string[] {
  const f = assertIdentifier(field);
  return [
    `summarize count=count(), bytes=sum(strlen(_raw)) by ${f}`,
    `sort by bytes desc`,
    `limit ${num(limit)}`,
  ];
}

/**
 * A time-bucketed series.
 *
 * `span` is a KQL duration literal and is validated, not interpolated freely.
 */
const SPAN = /^\d{1,4}(ms|s|m|h|d)$/;

export function timechart(span: string, aggregation = 'count()', by?: string): string[] {
  if (!SPAN.test(span)) throw new Error(`Unsafe timechart span: ${JSON.stringify(span)}`);
  const stage = by
    ? `timestats span=${span} ${aggregation} by ${assertIdentifier(by)}`
    : `timestats span=${span} ${aggregation}`;
  return [stage];
}

/**
 * Picks a bucket width that yields roughly `targetBuckets` points for the
 * selected range, so a 1-hour view and a 30-day view both stay readable and
 * neither over-fetches.
 */
export function spanForRange(rangeMs: number, targetBuckets = 60): string {
  const candidates: Array<[number, string]> = [
    [1_000, '1s'],
    [10_000, '10s'],
    [30_000, '30s'],
    [60_000, '1m'],
    [300_000, '5m'],
    [600_000, '10m'],
    [1_800_000, '30m'],
    [3_600_000, '1h'],
    [10_800_000, '3h'],
    [21_600_000, '6h'],
    [43_200_000, '12h'],
    [86_400_000, '1d'],
  ];
  const ideal = rangeMs / Math.max(1, targetBuckets);
  for (const [ms, label] of candidates) {
    if (ms >= ideal) return label;
  }
  return '1d';
}

/* ------------------------------------------------------------------ *
 * Global filter translation
 * ------------------------------------------------------------------ */

/**
 * Turns the global filter state into predicates.
 *
 * `unitId` and `country` can only become a device-level predicate by resolving
 * the unit to its devids through the inventory. When a unit filter is set but
 * no inventory is loaded, this returns `null` for that filter rather than
 * silently dropping it — the caller must then tell the user the filter was not
 * applied. Quietly widening a unit-scoped panel to the whole estate would make
 * every number on the screen wrong in a way nobody would notice.
 */
export interface GlobalFilterInput {
  importSourceSha256?: string | null;
  country: string | null;
  region: string | null;
  unitId: string | null;
  devid: string | null;
  search: string | null;
}

export interface TranslatedFilters {
  predicates: Predicate[];
  /** Filters that could not be expressed, for honest disclosure in the UI. */
  unapplied: string[];
}

export function translateFilters(
  filters: GlobalFilterInput,
  inventory?: InventoryMapping | null,
): TranslatedFilters {
  const predicates: Predicate[] = [];
  const unapplied: string[] = [];
  const unitPredicate = (unit: UnitRecord): Predicate | null => {
    const ids = unit.devids ?? [];
    if (!ids.length) return null;
    if (unit.srcintf) return and(isIn('devid', ids), eqInsensitive('srcintf', unit.srcintf));
    // A shared concentrator cannot safely attribute a whole device to a gym.
    if (ids.some(id => (inventory?.units.filter(u => u.devids?.includes(id)).length ?? 0) > 1)) return null;
    return isIn('devid', ids);
  };
  const scopedUnits = (units: UnitRecord[], label: string): void => {
    const scopes=units.map(unitPredicate);
    if (!scopes.length || scopes.some(scope=>scope===null)) {
      predicates.push('false');
      unapplied.push(`${label} requires unambiguous device/interface inventory mapping. The query is blocked from widening to other units.`);
    } else predicates.push(or(...scopes));
  };

  if (filters.importSourceSha256) predicates.push(eq('sf_import_source_sha256', filters.importSourceSha256));
  if (filters.devid) predicates.push(eq('devid', filters.devid));

  if (filters.unitId) {
    const unit = inventory?.units.find((u) => u.unitId === filters.unitId);
    scopedUnits(unit ? [unit] : [], `Unit filter "${filters.unitId}"`);
  }

  if (filters.country) {
    scopedUnits((inventory?.units ?? []).filter(u=>u.country===filters.country), `Operational country filter "${filters.country}"`);
  }

  if (filters.region) {
    const unitsInRegion = (inventory?.units ?? []).filter((u) => u.state === filters.region);
    scopedUnits(unitsInRegion, `Region filter "${filters.region}"`);
  }

  if (filters.search) predicates.push(contains('_raw', filters.search));

  return { predicates, unapplied };
}

/* ------------------------------------------------------------------ *
 * Deep links into native Cribl Search
 * ------------------------------------------------------------------ */

/**
 * Builds a Leader-UI URL that opens the given query in Cribl Search.
 *
 * Rendered with `target="_top"`, this is how an analyst escalates from a panel
 * to the full search experience with the exact query the panel ran.
 */
export function searchDeepLink(
  query: string,
  earliest: string | number,
  latest: string | number,
): string {
  const params = new URLSearchParams({
    query,
    earliest: String(searchTime(earliest)),
    latest: String(searchTime(latest)),
  });
  return `/search?${params.toString()}`;
}
