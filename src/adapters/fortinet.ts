/**
 * Fortinet event normalization — raw Cribl Search rows to `FortinetEvent`.
 *
 * This adapter is where the app absorbs the mess of real FortiGate telemetry so
 * that no module ever has to. Everything unusual in here was observed in real
 * data, not imagined; the comments say which dataset proved it.
 *
 * TWO SHAPES, ONE NORMALIZED EVENT
 * --------------------------------
 * The same product emits, through the same Cribl Search API, two very different
 * row shapes:
 *
 * A. "Pre-flattened JSON" (`acme_fortigate_demo`, 90 days / 30 000 events).
 *    Every field is present BOTH at the top level of the row AND inside `_raw`
 *    as a JSON string — and *that* JSON object has its own `_raw`, which is a
 *    key=value FortiGate syslog line. Three layers deep.
 *
 * B. "Syslog only" (real Smart Fit FortiGate 7.4, `fortigate_events_1000-01`).
 *    The row's top level carries only transport metadata — `host`, `severity`,
 *    `facility`, `_time` — plus the entire event as one key=value string in
 *    `_raw`/`message`, prefixed with a syslog priority such as `<189>`. Nothing
 *    useful is flattened. `type`, `subtype`, `devid`, `ssid`, `action` exist
 *    ONLY inside that string.
 *
 * A normalizer that only reads top-level fields works perfectly on (A) and
 * returns empty events for (B). So the merge order below is not a nicety — it
 * is the difference between the app working on the customer's actual data or
 * showing 14 empty modules.
 *
 * THINGS THAT WILL BITE YOU (all verified)
 * ----------------------------------------
 * - `type` is NOT consistently cased: `acme_fortigate_demo` emits `type="UTM"`
 *   (2 830 events) while the syslog form emits `type="utm"`. Every taxonomy
 *   comparison here lowercases first.
 * - SSL events arrive as `type="ssl"` top-level, not only as `type="utm"` with
 *   an `ssl-*` subtype. Both forms exist in the same dataset.
 * - `eventtime` is MICROSECONDS on the demo dataset and NANOSECONDS on real
 *   FortiGate 7.4. `_time` is fractional epoch seconds. See `toEpochMs`.
 * - FortiGate writes `N/A` instead of omitting a field. 390 wireless events
 *   carry `user="N/A"`; `encryption="N/A"`, `assignip=N/A`, `snprev="N/A"` are
 *   routine. `src/utils/validation.ts` maps those to absent.
 * - `ssid=" SMARTFIT - ALUMNOS "` really does have leading and trailing spaces
 *   on real data, which is why string values are trimmed.
 * - `action` vocabulary is wide and inconsistent across subtypes: 28 distinct
 *   values on the demo dataset, 36 on real Smart Fit data, including
 *   `probe-req-low-rssi` (287/1 000 events — the single most common action).
 */

import type { DataQualityFinding, FortinetCategory, FortinetEvent } from '../types';
import {
  fromDateTimeTz,
  isAbsentToken,
  isInvalidNumeric,
  tally,
  toEpochMs,
  toInt,
  toNum,
  topTally,
  toStr,
} from '../utils/validation';

/* ------------------------------------------------------------------ *
 * key=value syslog parser
 * ------------------------------------------------------------------ */

/** `<189>` / `<190>` — RFC 3164 priority, present on real Smart Fit syslog. */
const SYSLOG_PRI = /^<\d{1,3}>/;

/**
 * Parses a FortiGate key=value syslog line.
 *
 * Written as an explicit scanner rather than a regex because the hard part is
 * that quoted values legitimately contain the delimiter characters:
 *
 *   msg="Service prioritized by performance metric will be redirected..."
 *   ssid=" SMARTFIT - ALUMNOS "        <- spaces inside AND around the value
 *   seq="6,5"                          <- comma inside
 *   cookies="8f9f71666a35959f/0000000000000000"
 *   msg="scanunit=manager pid=180 ..." <- key=value INSIDE a quoted value
 *
 * A regex that splits on whitespace would shred the last one into bogus fields.
 * Unquoted values run to the next whitespace, which is correct for
 * `url=/search?q=telemetry` and `ip=172.16.127.6`.
 *
 * Returns raw strings only. Type coercion is the caller's job, so that a value
 * that fails to coerce can still be reported as "present but invalid".
 */
export function parseKeyValue(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  // Historical FortiAnalyzer CSV exports can wrap syslog using doubled,
  // backslash-escaped quotes. Decode that envelope only when it is CSV;
  // never rewrite ordinary syslog paths or the original evidence string.
  const decoded = /^\d{4}-\d{2}-\d{2},/.test(line)
    ? line.replace(/\\+"/g, '"').replace(/""/g, '"')
    : line;
  const text = decoded.replace(SYSLOG_PRI, '');
  const len = text.length;
  let i = 0;

  while (i < len) {
    // Skip separators.
    while (i < len && /[\s,;]/.test(text[i])) i += 1;
    if (i >= len) break;

    // Read the key up to '='. Anything without an '=' before the next
    // whitespace is free prose (e.g. a bare message fragment) and is skipped.
    const keyStart = i;
    while (i < len && /[A-Za-z0-9_.\-]/.test(text[i])) i += 1;
    if (i >= len || text[i] !== '=' || i === keyStart) {
      while (i < len && !/\s/.test(text[i])) i += 1;
      continue;
    }
    const key = text.slice(keyStart, i);
    i += 1; // consume '='

    let value: string;
    if (text[i] === '"') {
      i += 1;
      let buf = '';
      while (i < len) {
        const ch = text[i];
        if (ch === '\\' && i + 1 < len) {
          // FortiGate escapes embedded quotes and backslashes. Preserve any
          // other escape verbatim — inventing an interpretation would corrupt
          // Windows paths and regexes that appear inside `msg`.
          const next = text[i + 1];
          buf += next === '"' || next === '\\' ? next : `\\${next}`;
          i += 2;
          continue;
        }
        if (ch === '"') {
          i += 1;
          break;
        }
        buf += ch;
        i += 1;
      }
      value = buf;
    } else {
      const valueStart = i;
      while (i < len && !/\s/.test(text[i])) i += 1;
      value = text.slice(valueStart, i);
    }

    out[key] = value;
  }

  return out;
}

/* ------------------------------------------------------------------ *
 * Source layering
 * ------------------------------------------------------------------ */

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Flattens the up-to-three nested representations of one event into a single
 * lookup, with the most trustworthy layer winning.
 *
 * Precedence, widest-trust first:
 *   1. the row's own top-level fields      — these are what Cribl Search
 *                                            filters and aggregates on, so the
 *                                            adapter must agree with the queries
 *   2. `_raw` parsed as JSON               — the full pre-ingest event
 *   3. `_raw` (or the nested `_raw`) parsed as key=value syslog — last resort,
 *                                            and the ONLY source on real data
 *
 * Returning the layers separately (rather than merging blindly) is what lets
 * `normalizeEvents` report *where* a field came from if we ever need to debug a
 * disagreement between a panel and a raw event.
 */
export interface SourceLayers {
  /** Merged view, highest-precedence layer last-written. */
  merged: Record<string, unknown>;
  /** The original `_raw` text, kept for investigation views and byte sizing. */
  raw?: string;
  /** True when any field had to come from the key=value fallback. */
  usedSyslogFallback: boolean;
}

export function sourceLayers(row: Record<string, unknown>): SourceLayers {
  const rawText = typeof row._raw === 'string' ? row._raw : undefined;
  const messageText = typeof row.message === 'string' ? row.message : undefined;

  const layers: Array<Record<string, unknown>> = [];
  let usedSyslogFallback = false;

  function collect(text: string | undefined, depth = 0): void {
    if(depth>4)return;
    if (!text) return;
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if(typeof parsed==='string'){collect(parsed,depth+1);return;}
        if (isPlainObject(parsed)) {
          // The nested JSON has its own `_raw` syslog line one level deeper.
          collect(typeof parsed._raw==='string'?parsed._raw:undefined,depth+1);
          collect(typeof parsed.message==='string'?parsed.message:undefined,depth+1);
          if(isPlainObject(parsed.syslog))layers.push(parsed.syslog);
          if(isPlainObject(parsed.fortinet))layers.push(parsed.fortinet);
          layers.push(parsed);
          return;
        }
      } catch {
        // Not JSON after all — fall through to the key=value reading. A raw
        // line that merely starts with '{' must not cost us the whole event.
      }
    }
    const kv = parseKeyValue(trimmed);
    if (Object.keys(kv).length > 0) {
      layers.push(kv);
      usedSyslogFallback = true;
    }
  }
  // Lowest precedence first; later assignments overwrite earlier ones.
  for (const text of [rawText, messageText]) collect(text);
  if(isPlainObject(row.syslog))layers.push(row.syslog);
  if(isPlainObject(row.fortinet))layers.push(row.fortinet);

  layers.push(row);

  const merged: Record<string, unknown> = {};
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      // Never let a lower layer's real value be clobbered by a higher layer's
      // absent marker: the top-level row of the demo dataset is complete, but a
      // transport wrapper can carry `user=""` while the syslog line has a name.
      if (isAbsentToken(value) && !isAbsentToken(merged[key])) continue;
      merged[key] = value;
    }
  }

  return { merged, raw: rawText ?? messageText, usedSyslogFallback };
}

/* ------------------------------------------------------------------ *
 * Field mapping
 * ------------------------------------------------------------------ */

/**
 * Source keys consumed as plumbing rather than mapped to the normalized event.
 *
 * These are excluded from `unmapped` on purpose: they are either Cribl Search
 * transport fields or FortiGate log-format bookkeeping, and if they were
 * reported they would appear on 100% of events and bury the genuinely unmapped
 * fields that Data Quality exists to surface.
 */
const STRUCTURAL_KEYS = new Set([
  'fortinet','syslog','time_source','event_time',
  '_raw',
  '_time',
  'message',
  'source',
  'sourcetype',
  'dataset',
  'datatype',
  'data__time',
  'eventtime',
  'timestamp',
  'date',
  'time',
  'tz',
  'logver',
  'host',
  'severity',
  'severityName',
  'facility',
  'facilityName',
  'event_type',
  'vendor',
  'product',
  'ingest_source',
  'customer',
  'customer_name',
  'environment',
]);

type StringField = keyof FortinetEvent & string;

/**
 * `target field -> ordered list of source keys`.
 *
 * The list is an ordered fallback chain, first present value wins. Each
 * non-obvious alias is justified below rather than in a changelog nobody reads.
 */
const STRING_FIELDS: Array<[StringField, string[]]> = [
  ['type', ['type']],
  ['subtype', ['subtype']],
  ['logid', ['logid']],
  ['logdesc', ['logdesc']],
  ['action', ['action']],
  ['status', ['status', 'result']],
  ['level', ['level', 'severity_level']],
  ['eventtype', ['eventtype']],

  ['devname', ['devname']],
  ['devid', ['devid']],
  ['vd', ['vd']],
  // `policyid` is a number on the demo dataset and text in syslog; the
  // normalized event declares it a string so both key the same policy.
  ['policyid', ['policyid']],
  ['policyname', ['policyname']],
  ['poluuid', ['poluuid']],
  ['policytype', ['policytype']],

  ['srcip', ['srcip']],
  ['dstip', ['dstip']],
  ['srcintf', ['srcintf', 'src_int']],
  ['dstintf', ['dstintf', 'outintf']],
  ['srcintfrole', ['srcintfrole']],
  ['dstintfrole', ['dstintfrole']],
  ['srccountry', ['srccountry']],
  ['dstcountry', ['dstcountry']],

  ['sessionid', ['sessionid']],
  ['service', ['service']],

  // VPN events put the authenticated identity in `xauthuser` while `user` is
  // literally "N/A" (151 real events). Falling back is the only way the VPN
  // module can attribute a tunnel to a person.
  ['user', ['user', 'xauthuser', 'useralt']],
  ['group', ['group', 'xauthgroup']],
  ['authserver', ['authserver', 'server']],

  // app-ctrl logs name the matched application in `application`; traffic logs
  // use `app`. Same concept, two keys, one column in every table.
  ['app', ['app', 'application', 'cloudapp']],
  ['appcat', ['appcat', 'prompt_category']],
  ['appid', ['appid']],
  ['apprisk', ['apprisk']],
  ['applist', ['applist']],

  ['hostname', ['hostname', 'dst_host', 'qname']],
  ['url', ['url', 'httpurl']],
  ['httpmethod', ['httpmethod', 'method']],
  ['profile', ['profile']],
  // Web filter: `cat` is the numeric id, `category` the name. Real exports use
  // `category`/`catdesc`; keep both so neither module has to guess.
  ['cat', ['cat', 'category']],
  ['catdesc', ['catdesc']],

  ['ssid', ['ssid']],
  ['ap', ['ap']],
  ['apname', ['apname']],
  ['sn', ['sn']],
  ['srcmac', ['srcmac', 'mac']],
  ['stamac', ['stamac']],
  ['msg',['msg']],
  ['vpntunnel',['vpntunnel']],
  ['remip',['remip']],
  ['locip',['locip']],
  ['tunnelid',['tunnelid']],
  ['interface',['interface']],
  ['vwlname',['vwlname']],
  ['healthcheck',['healthcheck']],
];

type NumericField = 'srcport' | 'dstport' | 'proto' | 'duration' | 'sentbyte' | 'rcvdbyte' | 'sentpkt' | 'rcvdpkt' | 'signal' | 'snr' | 'latency' | 'jitter' | 'packetloss';

const NUMERIC_FIELDS: Array<[NumericField, string[]]> = [
  ['srcport', ['srcport', 'locport']],
  ['dstport', ['dstport', 'remport']],
  ['proto', ['proto']],
  ['duration', ['duration']],
  ['sentbyte', ['sentbyte']],
  ['rcvdbyte', ['rcvdbyte']],
  ['sentpkt', ['sentpkt']],
  ['rcvdpkt', ['rcvdpkt']],
  ['signal',['signal']],
  ['snr',['snr']],
  ['latency',['latency']],
  ['jitter',['jitter']],
  ['packetloss',['packetloss']],
];
const FLOAT_NUMERIC_FIELDS=new Set<NumericField>(['duration','proto','signal','snr','latency','jitter','packetloss']);

/** Every source key the mapping above consumes, for the `unmapped` diff. */
const MAPPED_KEYS = new Set<string>([
  ...STRING_FIELDS.flatMap(([, keys]) => keys),
  ...NUMERIC_FIELDS.flatMap(([, keys]) => keys),
]);

/** Timestamp candidates, most authoritative first. See `toEpochMs` for units. */
const TIME_KEYS = ['_time', 'data__time', 'eventtime', 'timestamp'] as const;

/* ------------------------------------------------------------------ *
 * Categorization
 * ------------------------------------------------------------------ */

/**
 * The category taxonomy, as DATA rather than as a pair of hand-written
 * implementations.
 *
 * These rules are the CLIENT-SIDE mirror of `CATEGORY_PREDICATES` in
 * src/queries/kql.ts, which is the server-side source of truth. Keeping the
 * taxonomy as data on this side means the agreement between the two can be
 * asserted by a test (`tests/run-tests.mjs`, "category parity") instead of
 * being maintained by hope — an adapter that classified an event differently
 * from the `summarize countif(...)` that produced the KPI is exactly how an
 * Executive Overview ends up contradicting a module page.
 *
 * Order matters: the first matching rule wins.
 */
export interface CategoryRule {
  category: FortinetCategory;
  /** Lowercased `type` value. */
  type: string;
  /** Exact lowercased subtypes. Omit (with no prefix) to match any subtype. */
  subtypes?: string[];
  /** Lowercased subtype prefix. */
  subtypePrefix?: string;
}

export const CATEGORY_RULES: readonly CategoryRule[] = [
  { category: 'traffic-forward', type: 'traffic', subtypes: ['forward'] },
  { category: 'traffic-local', type: 'traffic', subtypes: ['local'] },
  { category: 'app-control', type: 'utm', subtypes: ['app-ctrl'] },
  // Prefix, not equality: real data carries `webfilter`,
  // `webfilter_command_block` and other `webfilter*` variants. Mirrors
  // `CATEGORY_PREDICATES['web-filter']` in src/queries/kql.ts exactly.
  { category: 'web-filter', type: 'utm', subtypePrefix: 'webfilter' },
  { category: 'auth', type: 'event', subtypes: ['user'] },
  { category: 'wireless', type: 'event', subtypes: ['wireless'] },
  { category: 'vpn', type: 'event', subtypes: ['vpn'] },
  // Two shapes, one category — `ssl/ssl-handshake` (174 events) and
  // `UTM/ssl-exempt` (184 events) both exist in acme_fortigate_demo.
  { category: 'ssl', type: 'ssl' },
  { category: 'ssl', type: 'utm', subtypePrefix: 'ssl' },
  { category: 'system', type: 'event', subtypes: ['system'] },
];

/**
 * Maps an event's `type`/`subtype` to a category.
 *
 * Case-insensitive because `type` is `"UTM"` on one dataset and `"utm"` on the
 * other. Anything unmatched is `'other'` — never a nearest guess — and the
 * volume of `'other'` is itself reported as a data-quality finding so an
 * unrecognized log family shows up instead of hiding in a catch-all.
 */
export function categorize(event: Pick<FortinetEvent, 'type' | 'subtype'>): FortinetCategory {
  const type = event.type?.trim().toLowerCase();
  const subtype = event.subtype?.trim().toLowerCase();
  if (!type) return 'other';

  for (const rule of CATEGORY_RULES) {
    if (rule.type !== type) continue;
    if (rule.subtypes) {
      if (subtype && rule.subtypes.includes(subtype)) return rule.category;
      continue;
    }
    if (rule.subtypePrefix) {
      if (subtype?.startsWith(rule.subtypePrefix)) return rule.category;
      continue;
    }
    return rule.category;
  }
  return 'other';
}

/* ------------------------------------------------------------------ *
 * Action intent
 * ------------------------------------------------------------------ */

export type ActionIntent = 'allow' | 'deny' | 'other';

/**
 * Actions that mean "the firewall let this through".
 *
 * `ftgd_allow` is FortiGuard web filtering allowing a category; `pass` is the
 * IPS/AV verdict for clean traffic.
 */
export const ALLOW_ACTIONS: readonly string[] = [
  'accept',
  'allow',
  'allowed',
  'pass',
  'passthrough',
  'passthru',
  'permit',
  'ftgd_allow',
  'exempt',
  'ssl-exempt',
];

/**
 * Actions that mean "the firewall stopped this".
 *
 * `reset` is a forced TCP reset, `ftgd_blk` a FortiGuard category block,
 * `blocked`/`block` the UTM verdicts, `infected`/`virus` the AV ones.
 */
export const DENY_ACTIONS: readonly string[] = [
  'deny',
  'denied',
  'block',
  'blocked',
  'blocked-tcp',
  'drop',
  'dropped',
  'reset',
  'client-rst',
  'server-rst',
  'ftgd_blk',
  'quarantine',
  'inline-block',
];

/**
 * NOT classified as a denial, despite looking like one.
 *
 * In FortiGate traffic logs `close` means the session ended normally and
 * `timeout` means an *accepted* session expired — both describe the lifecycle
 * of traffic that was permitted. Counting them as denials would inflate every
 * "blocked traffic" figure in the app with ordinary successful sessions, which
 * is why they sit in `'other'` with the verdict-less actions (`notice`,
 * `signature`, `login`, `tunnel-up`, `probe-req-low-rssi`, ...).
 *
 * Exported so a reviewer can see the decision instead of inferring it from the
 * absence of two strings.
 */
export const LIFECYCLE_ACTIONS: readonly string[] = ['close', 'closed', 'timeout', 'start', 'accept-close'];

const ALLOW_SET = new Set(ALLOW_ACTIONS);
const DENY_SET = new Set(DENY_ACTIONS);

/** Case/whitespace normalization applied before any action comparison. */
export const normalizeAction = (action: string | null | undefined): string | undefined => {
  if (isAbsentToken(action)) return undefined;
  return String(action).trim().toLowerCase();
};

/**
 * Classifies a Fortinet `action` as permit / block / neither.
 *
 * Unknown vocabulary is `'other'`, never a guess: an action we have not seen
 * must not be silently counted as allowed (which would understate blocks) or as
 * denied (which would invent a security event).
 */
export function actionIntent(action: string | null | undefined): ActionIntent {
  const normalized = normalizeAction(action);
  if (!normalized) return 'other';
  if (ALLOW_SET.has(normalized)) return 'allow';
  if (DENY_SET.has(normalized)) return 'deny';
  return 'other';
}

/** Every action with a known verdict — the baseline for the DQ finding. */
const KNOWN_ACTIONS = new Set<string>([...ALLOW_ACTIONS, ...DENY_ACTIONS, ...LIFECYCLE_ACTIONS]);

/* ------------------------------------------------------------------ *
 * Normalization
 * ------------------------------------------------------------------ */

/**
 * Sentinel for "this event has no readable timestamp".
 *
 * `FortinetEvent._time` is a required `number`, so the honest representation of
 * an unreadable timestamp is `NaN` — it propagates (NaN comparisons are false,
 * `formatTimestamp` renders an em dash) instead of quietly becoming epoch 0,
 * which would park the event on 1 January 1970 and distort every time axis.
 * `detectDataQuality` counts these; `hasValidTime` is the check to use.
 */
export const hasValidTime = (event: FortinetEvent): boolean => Number.isFinite(event._time);

/**
 * Normalizes one Cribl Search row into a `FortinetEvent`.
 *
 * Never throws for bad content and never substitutes a value: a field that
 * cannot be read stays `undefined`, and a present-but-unreadable numeric is
 * preserved verbatim in `unmapped` so the invalid-numeric finding can measure
 * it instead of the reader seeing a plausible-looking zero.
 */
export function normalizeEvent(row: Record<string, unknown>): FortinetEvent {
  const { merged, raw } = sourceLayers(row);

  const event: FortinetEvent = {
    _time: resolveTime(merged),
    category: 'other',
  };
  if (raw !== undefined) event.raw = raw;

  const consumed = new Set<string>();
  const invalid: Record<string, unknown> = {};
  // `FortinetEvent` has no index signature (deliberately — it is a closed
  // contract), so the generic field loop below needs one writable view of it.
  const writable = event as unknown as Record<string, unknown>;

  for (const [field, keys] of STRING_FIELDS) {
    for (const key of keys) {
      if (!(key in merged)) continue;
      consumed.add(key);
      const value = toStr(merged[key]);
      if (value !== undefined && event[field] === undefined) {
        writable[field] = value;
        break;
      }
    }
  }

  for (const [field, keys] of NUMERIC_FIELDS) {
    for (const key of keys) {
      if (!(key in merged)) continue;
      consumed.add(key);
      const value = FLOAT_NUMERIC_FIELDS.has(field) ? toNum(merged[key]) : toInt(merged[key]);
      if (value !== undefined) {
        if (event[field] === undefined) event[field] = value;
        break;
      }
      // Present but not a number: keep the original so the finding is provable.
      if (isInvalidNumeric(merged[key])) invalid[key] = merged[key];
    }
  }

  event.category = categorize(event);

  // Whatever the mapping did not claim. This is how an unrecognized FortiGate
  // field (a new firmware's `vap`, `snr`, `signal`, `remotewtptime`) becomes a
  // visible Data Quality item rather than silently discarded telemetry.
  const unmapped: Record<string, unknown> = { ...invalid };
  for (const [key, value] of Object.entries(merged)) {
    if (STRUCTURAL_KEYS.has(key)) continue;
    if (MAPPED_KEYS.has(key) && consumed.has(key)) continue;
    if (MAPPED_KEYS.has(key)) continue;
    if (isAbsentToken(value)) continue;
    unmapped[key] = value;
  }
  if (Object.keys(unmapped).length > 0) event.unmapped = unmapped;

  return event;
}

/** Walks the timestamp candidates, then falls back to `date`+`time`+`tz`. */
function resolveTime(merged: Record<string, unknown>): number {
  for (const key of TIME_KEYS) {
    const ms = toEpochMs(merged[key]);
    if (ms !== undefined) return ms;
  }
  const composed = fromDateTimeTz(merged.date, merged.time, merged.tz);
  return composed ?? Number.NaN;
}

export interface NormalizeResult {
  events: FortinetEvent[];
  /**
   * Rows that could not be normalized at all (not an object, or the normalizer
   * threw). Counted, never dropped silently — a module showing "9 998 events"
   * for 10 000 rows must be able to say where the other two went.
   */
  malformed: number;
  /** The offending rows, capped, so the diagnostics panel can show examples. */
  malformedSamples: unknown[];
}

const MALFORMED_SAMPLE_LIMIT = 5;

/** Normalizes a batch, counting rather than discarding what it cannot read. */
export function normalizeEvents(rows: readonly unknown[]): NormalizeResult {
  const events: FortinetEvent[] = [];
  const malformedSamples: unknown[] = [];
  let malformed = 0;

  for (const row of rows) {
    if (!isPlainObject(row)) {
      malformed += 1;
      if (malformedSamples.length < MALFORMED_SAMPLE_LIMIT) malformedSamples.push(row);
      continue;
    }
    try {
      events.push(normalizeEvent(row));
    } catch {
      malformed += 1;
      if (malformedSamples.length < MALFORMED_SAMPLE_LIMIT) malformedSamples.push(row);
    }
  }

  return { events, malformed, malformedSamples };
}

/* ------------------------------------------------------------------ *
 * NDJSON
 * ------------------------------------------------------------------ */

export interface NdjsonResult {
  /** Parsed event lines — the header envelope is NOT among them. */
  rows: Array<Record<string, unknown>>;
  /** The results header, when the first line was one. */
  header?: Record<string, unknown>;
  /** Lines that were not valid JSON. Counted, never thrown. */
  malformed: number;
}

/**
 * Parses a Cribl Search NDJSON results body.
 *
 * The first line is a header envelope (`{"isFinished":true,"limit":2,...}`),
 * not an event. Verified live. Treating it as an event adds one phantom row to
 * every count and puts `isFinished` into the field list.
 *
 * A truncated final line (a connection cut mid-stream) is counted as malformed
 * rather than throwing, because losing the 4 999 good rows to protect the 5 000th
 * is the wrong trade for a dashboard.
 */
export function parseResultsNdjson(text: string): NdjsonResult {
  const rows: Array<Record<string, unknown>> = [];
  let header: Record<string, unknown> | undefined;
  let malformed = 0;
  let first = true;

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      malformed += 1;
      first = false;
      continue;
    }
    if (!isPlainObject(parsed)) {
      malformed += 1;
      first = false;
      continue;
    }
    if (first) {
      first = false;
      if ('isFinished' in parsed) {
        header = parsed;
        continue;
      }
    }
    rows.push(parsed);
  }

  return { rows, header, malformed };
}

/* ------------------------------------------------------------------ *
 * Data quality
 * ------------------------------------------------------------------ */

const pct = (affected: number, total: number): number => (total > 0 ? (affected / total) * 100 : 0);

/** Warning above 5% of events, info below. Critical is reserved for >50%. */
function severityFor(affected: number, total: number): DataQualityFinding['severity'] {
  const share = pct(affected, total);
  if (share > 50) return 'critical';
  if (share > 5) return 'warning';
  return 'info';
}

/**
 * Measures data-quality problems over a normalized sample.
 *
 * Every finding carries the counts it was derived from, and a finding is only
 * emitted when `affected > 0`. There is deliberately no "looks fine" finding
 * with invented numbers: `total` is the caller's measured event count (which may
 * exceed `events.length` when the sample was truncated), and `affected` is
 * always counted from `events`, so the ratio is honest about being a sample.
 *
 * @param events normalized events actually inspected
 * @param total  total events the window contains, as measured server-side
 */
export function detectDataQuality(
  events: readonly FortinetEvent[],
  total: number,
): DataQualityFinding[] {
  const findings: DataQualityFinding[] = [];
  const inspected = events.length;
  if (inspected === 0) return findings;

  /* --- action vocabulary ------------------------------------------- */

  // Collect the RAW action strings so we can report the variants we actually
  // found. Real Search exports disagree on case and padding for the same
  // verdict, and normalizing without reporting would hide that the source needs
  // fixing upstream.
  const rawActions = tally(
    events.map((e) => e.action).filter((a): a is string => typeof a === 'string'),
  );
  const variantGroups = new Map<string, Set<string>>();
  for (const raw of rawActions.keys()) {
    const norm = normalizeAction(raw);
    if (!norm) continue;
    if (!variantGroups.has(norm)) variantGroups.set(norm, new Set());
    variantGroups.get(norm)!.add(raw);
  }
  const inconsistent = [...variantGroups.entries()].filter(([, variants]) => variants.size > 1);
  if (inconsistent.length > 0) {
    const affected = inconsistent.reduce(
      (sum, [, variants]) => sum + [...variants].reduce((s, v) => s + (rawActions.get(v) ?? 0), 0),
      0,
    );
    findings.push({
      id: 'action-case-variants',
      title: 'Inconsistent casing or padding in `action`',
      severity: severityFor(affected, inspected),
      affected,
      total: inspected,
      detail:
        `The same verdict arrives spelled several ways: ` +
        inconsistent
          .map(([norm, variants]) => `${norm} as ${[...variants].map((v) => JSON.stringify(v)).join(', ')}`)
          .join('; ') +
        `. The app compares actions case-insensitively, so counts are correct, ` +
        `but the source should be normalized upstream.`,
    });
  }

  const unknownActions = new Map<string, number>();
  let missingAction = 0;
  for (const event of events) {
    const norm = normalizeAction(event.action);
    if (!norm) {
      missingAction += 1;
      continue;
    }
    if (!KNOWN_ACTIONS.has(norm)) unknownActions.set(norm, (unknownActions.get(norm) ?? 0) + 1);
  }
  if (unknownActions.size > 0) {
    const affected = [...unknownActions.values()].reduce((a, b) => a + b, 0);
    findings.push({
      id: 'unknown-actions',
      title: 'Action values with no allow/deny meaning',
      severity: severityFor(affected, inspected),
      affected,
      total: inspected,
      detail:
        `${unknownActions.size} distinct action value(s) are not in the known ` +
        `Fortinet permit/block vocabulary, so they are counted as neither ` +
        `allowed nor blocked: ` +
        topTally(unknownActions)
          .map(([action, count]) => `${action} (${count})`)
          .join(', ') +
        `.`,
    });
  }
  if (missingAction > 0) {
    findings.push({
      id: 'missing-action',
      title: 'Events with no `action`',
      severity: severityFor(missingAction, inspected),
      affected: missingAction,
      total: inspected,
      detail:
        `These events carry no verdict at all. Normal for informational ` +
        `subtypes (SD-WAN status, performance statistics), but they cannot ` +
        `contribute to allowed/blocked totals.`,
    });
  }

  /* --- identifiers -------------------------------------------------- */

  const missingDevid = events.filter((e) => e.devid === undefined).length;
  if (missingDevid > 0) {
    findings.push({
      id: 'missing-devid',
      title: 'Events with no `devid`',
      severity: severityFor(missingDevid, inspected),
      affected: missingDevid,
      total: inspected,
      detail:
        `Without a device id an event cannot be attributed to a firewall, and ` +
        `therefore not to a gym unit through the inventory mapping.`,
    });
  }

  const missingDevname = events.filter((e) => e.devname === undefined).length;
  if (missingDevname > 0) {
    findings.push({
      id: 'missing-devname',
      title: 'Events with no `devname`',
      severity: severityFor(missingDevname, inspected),
      affected: missingDevname,
      total: inspected,
      detail: `Device tables will show the serial number instead of a readable name.`,
    });
  }

  const badTime = events.filter((e) => !hasValidTime(e)).length;
  if (badTime > 0) {
    findings.push({
      id: 'unreadable-timestamp',
      title: 'Events with a missing or unparseable timestamp',
      severity: severityFor(badTime, inspected),
      affected: badTime,
      total: inspected,
      detail:
        `None of \`_time\`, \`data__time\`, \`eventtime\`, \`timestamp\` or ` +
        `\`date\`+\`time\`+\`tz\` could be read. These events are excluded from ` +
        `every time series rather than being placed at epoch zero.`,
    });
  }

  const missingSrcip = events.filter((e) => e.srcip === undefined).length;
  if (missingSrcip > 0) {
    findings.push({
      id: 'missing-srcip',
      title: 'Events with no `srcip`',
      severity: severityFor(missingSrcip, inspected),
      affected: missingSrcip,
      total: inspected,
      detail:
        `Expected for device-level system events; a high share on traffic or ` +
        `UTM subtypes means the parser is not extracting the source address.`,
    });
  }

  /* --- numeric fields ---------------------------------------------- */

  const NUMERIC_KEYS = new Set(NUMERIC_FIELDS.flatMap(([, keys]) => keys));
  const invalidNumericKeys = new Map<string, number>();
  for (const event of events) {
    if (!event.unmapped) continue;
    for (const key of Object.keys(event.unmapped)) {
      if (NUMERIC_KEYS.has(key)) invalidNumericKeys.set(key, (invalidNumericKeys.get(key) ?? 0) + 1);
    }
  }
  if (invalidNumericKeys.size > 0) {
    const affected = [...invalidNumericKeys.values()].reduce((a, b) => a + b, 0);
    findings.push({
      id: 'invalid-numeric',
      title: 'Numeric fields that are present but not numbers',
      severity: severityFor(affected, inspected),
      affected,
      total: inspected,
      detail:
        `These fields arrived with a non-numeric value and were left unset ` +
        `rather than coerced to 0, so byte and packet sums exclude them: ` +
        topTally(invalidNumericKeys)
          .map(([key, count]) => `${key} (${count})`)
          .join(', ') +
        `.`,
    });
  }

  /* --- taxonomy ---------------------------------------------------- */

  const other = events.filter((e) => e.category === 'other');
  if (other.length > 0) {
    const kinds = tally(other.map((e) => `${e.type ?? '?'}/${e.subtype ?? '?'}`));
    findings.push({
      id: 'uncategorized-events',
      title: 'Events outside the known category taxonomy',
      severity: severityFor(other.length, inspected),
      affected: other.length,
      total: inspected,
      detail:
        `These type/subtype combinations are not mapped to a module category ` +
        `and appear only in totals: ` +
        topTally(kinds)
          .map(([kind, count]) => `${kind} (${count})`)
          .join(', ') +
        `.`,
    });
  }

  /* --- unmapped fields --------------------------------------------- */

  const unmappedKeys = new Map<string, number>();
  for (const event of events) {
    if (!event.unmapped) continue;
    for (const key of Object.keys(event.unmapped)) {
      if (NUMERIC_KEYS.has(key)) continue; // already reported above
      unmappedKeys.set(key, (unmappedKeys.get(key) ?? 0) + 1);
    }
  }
  if (unmappedKeys.size > 0) {
    const affected = events.filter(
      (e) => e.unmapped && Object.keys(e.unmapped).some((k) => !NUMERIC_KEYS.has(k)),
    ).length;
    findings.push({
      id: 'unmapped-fields',
      title: 'Source fields the app does not model',
      severity: 'info',
      affected,
      total: inspected,
      detail:
        `${unmappedKeys.size} field(s) are carried on events but have no place ` +
        `in the normalized model — they are available in the raw event view ` +
        `only: ` +
        topTally(unmappedKeys)
          .map(([key, count]) => `${key} (${count})`)
          .join(', ') +
        `.`,
    });
  }

  /* --- sampling caveat --------------------------------------------- */

  // Not a defect, but the reader must know the ratios above came from a sample.
  if (total > inspected) {
    findings.push({
      id: 'sampled-inspection',
      title: 'Findings measured on a sample',
      severity: 'info',
      affected: inspected,
      total,
      detail:
        `${inspected.toLocaleString()} of ${total.toLocaleString()} events in ` +
        `the window were read back and inspected. The shares above are sample ` +
        `rates, not whole-window counts.`,
    });
  }

  return findings;
}
