/**
 * The canonical Fortinet query library.
 *
 * Every module's queries live here. That is the whole point: if the Executive
 * Overview and the Wi-Fi module each wrote their own "count wireless events"
 * query, the two screens would eventually disagree and the app would lose the
 * only thing a dashboard has — credibility. One definition, many callers.
 *
 * CALLING CONVENTION (see src/queries/types.ts, owned by the orchestrator)
 * -----------------------------------------------------------------------
 *   (ctx: QueryContext) => QuerySpecWithDisclosure
 *   (ctx: QueryContext, params: {...}) => QuerySpecWithDisclosure
 *
 * - Builders take no `earliest`/`latest`. The time range is applied by the
 *   caller when it hands the spec to `runSearch`, because it comes from the
 *   global TimeScope.
 * - Builders apply the global filters themselves, via `translateFilters`, so no
 *   module can forget to. Filters that cannot be expressed without an inventory
 *   come back in `unappliedFilters` and MUST be shown to the user — a
 *   unit-scoped panel that silently widened to the whole estate is worse than
 *   an empty one.
 * - Every spec sets `limit` (aggregated queries need tens of rows, not 1 000)
 *   and `description` (rendered in the provenance popover).
 *
 * AGGREGATE SERVER-SIDE
 * ---------------------
 * With one deliberate exception — `investigationEvents`, where the analyst is
 * asking to see individual events — every builder here returns a `summarize` or
 * `timestats`. Pulling raw events to count them in the browser is how a panel
 * becomes a lower bound that calls itself a total.
 *
 * ROW MAPPING
 * -----------
 * Rows are mapped by the small named mappers at the bottom of this file
 * (`mapCountRows`, `mapSeriesRows`, `mapScalar`, `mapCategoryRows`,
 * `mapCandidateRows`). Modules import those instead of reaching into raw row
 * objects, so a change in a `summarize` alias breaks one function rather than
 * fourteen screens.
 *
 * All KQL text comes from src/queries/kql.ts. Nothing in this file concatenates
 * a user value into a query without going through `quote`/`eq`/`assertIdentifier`.
 */

import type {
  CountRow,
  FortinetCategory,
  NamedSeries,
  SeriesPoint,
} from '../types';
import type { QueryContext, QuerySpecWithDisclosure } from './types';
import {
  CATEGORY_PREDICATES,
  and,
  assertIdentifier,
  buildQuery,
  contains,
  countAndBytesBy,
  countBy,
  eq,
  eqInsensitive,
  missing,
  not,
  num,
  or,
  predicateForTerm,
  quote,
  timechart,
  translateFilters,
  type InvestigationTermKind,
  type Predicate,
} from './kql';
import { ALLOW_ACTIONS, DENY_ACTIONS, LIFECYCLE_ACTIONS } from '../adapters/fortinet';

/* ------------------------------------------------------------------ *
 * Spec assembly
 * ------------------------------------------------------------------ */

/** What every builder returns. Alias kept short because it appears ~40 times. */
export type FortinetSpec = QuerySpecWithDisclosure;

interface SpecOptions {
  /** Predicates specific to this query, ANDed with the global filters. */
  where?: Array<Predicate | null | undefined | false>;
  /** Pipeline stages, built only from src/queries/kql.ts helpers. */
  stages?: string[];
  limit: number;
  description: string;
}

/**
 * Builds a spec with the global filters already applied.
 *
 * The global predicates come first so the query reads filter-then-question,
 * and `unapplied` is propagated verbatim — this function is the single place
 * where a filter could be lost, so it is the single place that refuses to lose
 * one quietly.
 */
function spec(ctx: QueryContext, options: SpecOptions): FortinetSpec {
  const { predicates, unapplied } = translateFilters(ctx.filters, ctx.inventory);
  const query = buildQuery({
    dataset: ctx.dataset,
    where: [...predicates, ...(options.where ?? [])],
    stages: options.stages ?? [],
  });
  return {
    query,
    dataset: ctx.dataset,
    limit: options.limit,
    description: options.description,
    unappliedFilters: unapplied.length > 0 ? unapplied : undefined,
  };
}

/**
 * `summarize count=count() by a, b` — a two-key grouping.
 *
 * `countBy` in kql.ts handles one field, which covers most panels. The pairs we
 * need (devid+devname, ap+ssid, user+srcip) are grouped together because
 * splitting them into two queries would let the two halves disagree. Both
 * identifiers still go through `assertIdentifier`, so this adds a shape, not a
 * hole.
 */
function countByPair(first: string, second: string, limit: number): string[] {
  const a = assertIdentifier(first);
  const b = assertIdentifier(second);
  return [`summarize count=count() by ${a}, ${b}`, `sort by count desc`, `limit ${num(limit)}`];
}

/** `countBy`/`countAndBytesBy`, chosen by which measure the panel ranks on. */
function topStages(field: string, limit: number, measure: TopMeasure): string[] {
  return measure === 'bytes' ? countAndBytesBy(field, limit) : countBy(field, limit);
}

/** Which measure a top-N list ranks on. `bytes` is `sum(strlen(_raw))`. */
export type TopMeasure = 'count' | 'bytes';

export interface TopParams {
  limit?: number;
  measure?: TopMeasure;
}

const DEFAULT_TOP = 20;

/* ------------------------------------------------------------------ *
 * Shared predicate vocabulary
 * ------------------------------------------------------------------ */

/**
 * Lowercased action sets, reused by the traffic and data-quality builders.
 *
 * Imported from the adapter rather than re-listed, so `actionIntent()` in the
 * browser and `countif(action in (...))` on the server can never drift apart.
 * `tolower(action)` is applied because the real vocabulary is inconsistently
 * cased across subtypes.
 */
const lowerActionIn = (actions: readonly string[]): Predicate =>
  `tolower(action) in (${actions.map((a) => quote(a)).join(', ')})`;

export const DENY_PREDICATE: Predicate = lowerActionIn(DENY_ACTIONS);
export const ALLOW_PREDICATE: Predicate = lowerActionIn(ALLOW_ACTIONS);

/** Actions with a known meaning — anything else is reported, not guessed. */
const KNOWN_ACTION_PREDICATE: Predicate = lowerActionIn([
  ...ALLOW_ACTIONS,
  ...DENY_ACTIONS,
  ...LIFECYCLE_ACTIONS,
]);

/** Category predicate by key, straight from the single server-side source. */
export const categoryPredicate = (category: Exclude<FortinetCategory, 'other'>): Predicate =>
  CATEGORY_PREDICATES[category];

/** Cribl v1 countif aggregates run on the coordinator. Lift conditions into
 * numeric fields so sum can aggregate on workers and merge compact results. */
function conditionalCountStages(columns: Array<[string, Predicate]>, base: string): string[] {
  const flags = columns.map(([alias, predicate]) =>
    `__sf_count_${assertIdentifier(alias)}=iff(${predicate},1,0)`);
  const sums = columns.map(([alias]) => `${alias}=sum(__sf_count_${alias})`);
  return [`extend ${flags.join(', ')}`, `summarize ${[base, ...sums].join(', ')}`];
}

/** Shared by all eight overview cards: one scan, no unnecessary raw-byte sum. */
export const executiveKpis = (ctx: QueryContext): FortinetSpec => spec(ctx, {
  stages: conditionalCountStages([
    ['traffic', 'tolower(type)=="traffic"'], ['utm', 'tolower(type)=="utm"'],
    ['auth', categoryPredicate('auth')], ['wireless', categoryPredicate('wireless')],
    ['vpn', categoryPredicate('vpn')], ['quic', quicPredicate()],
  ], 'total=count(), devices=dcount(devid)'),
  limit: 1,
  description: 'Executive event counts and observed firewalls in the selected scope.',
});

/* ------------------------------------------------------------------ *
 * 1. Volume and overview
 * ------------------------------------------------------------------ */

/**
 * Total events and measured raw bytes in the window.
 *
 * `bytes` is `sum(strlen(_raw))` — the size of the event as Cribl Search reads
 * it. It is an honest volume proxy but is NOT the bytes Stream routed nor the
 * bytes a SIEM licence counts, and panels must label it as such.
 */
export const totalEventCount = (ctx: QueryContext): FortinetSpec =>
  spec(ctx, {
    stages: [`summarize total=count(), bytes=sum(strlen(_raw))`],
    limit: 1,
    description: 'Total Fortinet events and measured raw bytes in the selected window.',
  });

/** The category keys, in the order the Executive Overview renders them. */
export const CATEGORY_KEYS = Object.keys(CATEGORY_PREDICATES) as Array<
  Exclude<FortinetCategory, 'other'>
>;

/** `web-filter` -> `web_filter`, because a KQL alias is an identifier. */
const categoryAlias = (category: string): string => `cat_${category.replace(/-/g, '_')}`;

/**
 * Events per category, as ONE row of `countif` columns.
 *
 * Deliberately not `count by type, subtype` mapped client-side: that would make
 * the category definition live in two places. Here the server evaluates the
 * exact same `CATEGORY_PREDICATES` strings the adapter mirrors, plus an
 * `other` bucket computed as "known to none of them" — so the parts always sum
 * to the total and an unrecognized log family shows up as `other` instead of
 * vanishing.
 */
export const eventsByCategory = (ctx: QueryContext): FortinetSpec => {
  const columns: Array<[string, Predicate]> = CATEGORY_KEYS.map(
    (key) => [categoryAlias(key), CATEGORY_PREDICATES[key]],
  );
  const knownAny = or(...CATEGORY_KEYS.map((key) => CATEGORY_PREDICATES[key]));
  columns.push([categoryAlias('other'), not(knownAny)]);
  return spec(ctx, {
    stages: conditionalCountStages(columns, 'total=count()'),
    limit: 1,
    description:
      'Event count per Fortinet category, evaluated server-side from the single ' +
      'category definition so every module reports the same split.',
  });
};

export interface OverTimeParams {
  /** A validated KQL span literal, e.g. `5m`. Use `spanForRange()`. */
  span: string;
  /** Optional series split, e.g. `action` or `devid`. */
  by?: string;
  /** Aggregation. Defaults to event count. */
  aggregation?: string;
}

/**
 * A time series.
 *
 * `timestats ... by X` pivots: each row is one bucket with a column per series
 * value. `mapSeriesRows` understands that shape; do not read the rows directly.
 */
export const eventsOverTime = (ctx: QueryContext, params: OverTimeParams): FortinetSpec =>
  spec(ctx, {
    stages: timechart(params.span, params.aggregation ?? 'count()', params.by),
    // One row per bucket. 2 000 covers a 30-day window at 30-minute buckets
    // with room to spare; `truncated` on the result still guards the rest.
    limit: 2_000,
    description: params.by
      ? `Events per ${params.span} bucket, split by ${params.by}.`
      : `Events per ${params.span} bucket.`,
  });

/**
 * Number of distinct firewalls reporting.
 *
 * `dcount` is an approximate distinct count in Kusto. At Smart Fit's device
 * scale (hundreds, not millions) the approximation is exact in practice, but
 * the panel should still not present it as a certified asset count.
 */
export const distinctDeviceCount = (ctx: QueryContext): FortinetSpec =>
  spec(ctx, {
    stages: [`summarize devices=dcount(devid), named=dcount(devname)`],
    limit: 1,
    description: 'Distinct firewalls (by devid) that reported at least one event.',
  });

/**
 * Every devid seen, with its name. Feeds `reconcileDevices` so the inventory
 * can report which firewalls have no unit mapping.
 */
export const devicesSeen = (ctx: QueryContext, params: { limit?: number } = {}): FortinetSpec =>
  spec(ctx, {
    stages: countByPair('devid', 'devname', params.limit ?? 500),
    limit: params.limit ?? 500,
    description: 'All reporting devids with their device names, for inventory reconciliation.',
  });

/* ------------------------------------------------------------------ *
 * 2. Top-N breakdowns
 * ------------------------------------------------------------------ */

export const topPolicies = (ctx: QueryContext, params: TopParams = {}): FortinetSpec =>
  spec(ctx, {
    stages: topStages('policyname', params.limit ?? DEFAULT_TOP, params.measure ?? 'count'),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Busiest firewall policies by name.',
  });

/**
 * Top devices, keyed by `devid`.
 *
 * `devid` rather than `devname` on purpose: the device serial is the only key
 * that resolves to a gym unit through the inventory, and device names are not
 * guaranteed unique. Use `devicesSeen` to get the display name.
 */
export const topDevices = (ctx: QueryContext, params: TopParams = {}): FortinetSpec =>
  spec(ctx, {
    stages: topStages('devid', params.limit ?? DEFAULT_TOP, params.measure ?? 'count'),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Firewalls ranked by reported event volume.',
  });

export const topApplications = (ctx: QueryContext, params: TopParams = {}): FortinetSpec =>
  spec(ctx, {
    stages: topStages('app', params.limit ?? DEFAULT_TOP, params.measure ?? 'count'),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Applications seen by Application Control and traffic logs.',
  });

export interface DestinationParams extends TopParams {
  /** Which notion of "destination" to rank. */
  by?: 'dstip' | 'hostname' | 'dstcountry' | 'dstport';
}

export const topDestinations = (ctx: QueryContext, params: DestinationParams = {}): FortinetSpec => {
  const field = params.by ?? 'dstip';
  return spec(ctx, {
    stages: topStages(field, params.limit ?? DEFAULT_TOP, params.measure ?? 'count'),
    limit: params.limit ?? DEFAULT_TOP,
    description: `Top destinations by ${field}.`,
  });
};

/**
 * Top source countries.
 *
 * FortiGate reports `srccountry="Reserved"` for RFC1918 addresses — that is a
 * real value meaning "internal", not missing data, and it is left in rather
 * than filtered out so the internal/external split stays visible.
 */
export const topSourceCountries = (ctx: QueryContext, params: TopParams = {}): FortinetSpec =>
  spec(ctx, {
    stages: topStages('srccountry', params.limit ?? DEFAULT_TOP, params.measure ?? 'count'),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Source countries as classified by FortiGate geo-IP.',
  });

/* ------------------------------------------------------------------ *
 * 3. Application and web telemetry
 * ------------------------------------------------------------------ */

/**
 * QUIC identification.
 *
 * Three independent signals, because no single one is reliable:
 *  - `service="QUIC"` — FortiGate's own service classification (present on
 *    880 events of the validation dataset)
 *  - an `app` name containing "quic"
 *  - the structural signature UDP/443, which is what QUIC actually is
 *
 * The UDP/443 leg is opt-in (`includeUdp443`) because it catches non-QUIC UDP
 * 443 traffic too, and a candidate volume figure must not be inflated by a
 * heuristic the user did not ask for.
 */
export const quicPredicate = (includeUdp443 = false): Predicate =>
  or(
    eqInsensitive('service', 'quic'),
    contains('app', 'quic'),
    includeUdp443 && and(eq('proto', 17), eq('dstport', 443)),
  );

export interface QuicParams extends TopParams {
  includeUdp443?: boolean;
  /** Group by this field. Defaults to the verdict. */
  by?: 'action' | 'devid' | 'policyname' | 'dstcountry';
}

export const quicActivity = (ctx: QueryContext, params: QuicParams = {}): FortinetSpec =>
  spec(ctx, {
    where: [quicPredicate(params.includeUdp443)],
    stages: countAndBytesBy(params.by ?? 'action', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description:
      'QUIC application telemetry, with measured raw bytes — the volume pool ' +
      'most optimization candidates draw from.',
  });

/**
 * Application risk breakdown.
 *
 * `apprisk` is only populated when an Application Control profile with risk
 * scoring is applied. On a dataset without it this returns a single row with a
 * null key, which the panel must render as "not reported" rather than as a
 * risk level.
 */
export const appRiskBreakdown = (ctx: QueryContext, params: TopParams = {}): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('app-control')],
    stages: topStages('apprisk', params.limit ?? DEFAULT_TOP, params.measure ?? 'count'),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Application Control events by reported risk level.',
  });

/**
 * Web filter categories.
 *
 * Grouped on `catdesc` (the human-readable category) with `cat` available as an
 * alternative, because exports differ: some carry only the numeric id.
 */
export const webFilterCategories = (
  ctx: QueryContext,
  params: TopParams & { by?: 'catdesc' | 'cat' } = {},
): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('web-filter')],
    stages: topStages(params.by ?? 'catdesc', params.limit ?? DEFAULT_TOP, params.measure ?? 'count'),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Web filtering decisions by FortiGuard category.',
  });

/* ------------------------------------------------------------------ *
 * 4. Authentication
 * ------------------------------------------------------------------ */

/** Verified real actions on `event/user`: see the adapter's header comment. */
const AUTH_FAILURE_ACTIONS = ['login-failed', 'auth-failed', 'auth-timeout', 'failed', 'auth-logon-fail'];
const AUTH_LOGON_ACTIONS = ['auth-logon', 'fsso-logon', 'login', 'auth-req', 'authentication'];

export const authEvents = (ctx: QueryContext, params: TopParams & { by?: 'action' | 'devid' } = {}): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('auth')],
    stages: countBy(params.by ?? 'action', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: `Authentication events by ${params.by ?? 'action'}.`,
  });

/**
 * Authentication failures by user.
 *
 * Matched on both `action` and `status`, because FortiGate signals failure in
 * either depending on subtype: `action="login-failed"` on admin logins,
 * `status="failed"` / `status="timed_out"` on user authentication.
 */
export const authFailures = (ctx: QueryContext, params: TopParams & { by?: 'user' | 'srcip' | 'authserver' } = {}): FortinetSpec =>
  spec(ctx, {
    where: [
      categoryPredicate('auth'),
      or(
        lowerActionIn(AUTH_FAILURE_ACTIONS),
        `tolower(status) in ("failed", "timed_out", "failure")`,
      ),
    ],
    stages: countBy(params.by ?? 'user', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Failed authentications, grouped so a brute-force pattern is visible.',
  });

export interface RepeatedLogonParams {
  limit?: number;
  /** Only report pairs at or above this count. Default 5. */
  minCount?: number;
}

/**
 * Users logging on repeatedly from the same source.
 *
 * Grouped on `user` + `srcip` together — a single query, because running two
 * and joining them in the browser is how the two halves end up covering
 * slightly different sets. The `minCount` threshold is applied server-side
 * after the summarize.
 */
export const repeatedLogons = (ctx: QueryContext, params: RepeatedLogonParams = {}): FortinetSpec => {
  const minCount = params.minCount ?? 5;
  const limit = params.limit ?? DEFAULT_TOP;
  return spec(ctx, {
    where: [categoryPredicate('auth'), lowerActionIn(AUTH_LOGON_ACTIONS)],
    stages: [
      `summarize count=count() by user, srcip`,
      `where count>=${num(minCount)}`,
      `sort by count desc`,
      `limit ${num(limit)}`,
    ],
    limit,
    description: `User/source pairs with ${minCount} or more logons in the window.`,
  });
};

/**
 * FSSO (Fortinet Single Sign-On) activity.
 *
 * 184 of 1 000 real Smart Fit events are `action="FSSO-logon"`, which makes
 * FSSO the dominant identity source on this estate. Matched on the action
 * substring so `FSSO-logon`, `FSSO-logoff` and firmware variants are all caught.
 */
export const fssoActivity = (ctx: QueryContext, params: TopParams & { by?: 'user' | 'authserver' | 'action' } = {}): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('auth'), contains('action', 'fsso')],
    stages: countBy(params.by ?? 'action', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'FSSO single-sign-on logon activity.',
  });

/* ------------------------------------------------------------------ *
 * 5. Wireless
 * ------------------------------------------------------------------ */

export const wirelessEvents = (ctx: QueryContext, params: TopParams = {}): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('wireless')],
    stages: countBy('action', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Wireless events by action.',
  });

/**
 * Access points seen, by AP name and FortiAP serial.
 *
 * `sn` is the AP's own serial (`FP231FTF2309BH2L`), distinct from the
 * controller's `devid`. One firewall fronts many APs, so this is a per-AP
 * inventory, not a device list.
 */
export const apInventory = (ctx: QueryContext, params: { limit?: number } = {}): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('wireless')],
    stages: countByPair('ap', 'sn', params.limit ?? 200),
    limit: params.limit ?? 200,
    description: 'Access points observed in wireless events, with FortiAP serial.',
  });

/**
 * SSID breakdown.
 *
 * Real SSIDs on this estate include `" SMARTFIT - ALUMNOS "` — with leading and
 * trailing spaces inside the quotes. The grouping key is whatever FortiGate
 * sent; the adapter trims for display, but the query does not, so two SSIDs
 * that differ only by padding are visible here as the configuration error they
 * are rather than being silently merged.
 */
export const ssidBreakdown = (ctx: QueryContext, params: TopParams = {}): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('wireless')],
    stages: topStages('ssid', params.limit ?? DEFAULT_TOP, params.measure ?? 'count'),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Wireless events per SSID.',
  });

/**
 * Low-RSSI probe noise — the single largest optimization candidate on real
 * Smart Fit data.
 *
 * `probe-req-low-rssi` alone is 287 of 1 000 events (28.7%), plus
 * `probe-resp-low-rssi`. These are a phone walking past the gym, not a client
 * of the network: they carry no security value and no session.
 *
 * Matched with `contains "low-rssi"` rather than an exact action list so both
 * directions and any firmware variant are caught.
 */
export const LOW_RSSI_PREDICATE: Predicate = and(
  categoryPredicate('wireless'),
  contains('action', 'low-rssi'),
);

export const lowRssiProbes = (
  ctx: QueryContext,
  params: TopParams & { by?: 'ap' | 'ssid' | 'devid' | 'action' } = {},
): FortinetSpec =>
  spec(ctx, {
    where: [LOW_RSSI_PREDICATE],
    stages: countAndBytesBy(params.by ?? 'ap', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description:
      'Low-RSSI probe events with measured raw bytes — passers-by, not clients. ' +
      'The largest single noise source observed on this estate.',
  });

/**
 * Client association lifecycle.
 *
 * The 802.11 handshake actions, measured as a funnel: a healthy AP shows
 * request/response pairs in roughly equal numbers, and an excess of
 * `deauth`/`WPA-invalid-*` is a real client-experience problem.
 */
const ASSOCIATION_ACTIONS = [
  'assoc-req',
  'assoc-resp',
  'reassoc-req',
  'reassoc-resp',
  'auth-req',
  'auth-resp',
  'client-authentication',
  'client-deauthentication',
  'deauth',
  'disassoc',
  'client-ip-detected',
];

export const clientAssociations = (
  ctx: QueryContext,
  params: TopParams & { by?: 'action' | 'ap' | 'ssid' } = {},
): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('wireless'), lowerActionIn(ASSOCIATION_ACTIONS)],
    stages: countBy(params.by ?? 'action', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Wireless client association and authentication handshake steps.',
  });

/* ------------------------------------------------------------------ *
 * 6. VPN
 * ------------------------------------------------------------------ */

export const vpnEvents = (ctx: QueryContext, params: TopParams = {}): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('vpn')],
    stages: countBy('action', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'VPN events by action.',
  });

/**
 * IPsec phase-1 negotiations, grouped by tunnel.
 *
 * `vpntunnel` is only available when the Fortinet syslog line has been parsed
 * into fields (it is a key=value field, not a top-level one on a raw syslog
 * dataset). If the panel comes back with a single null key, the dataset needs a
 * Fortinet-aware parser — which is a configuration finding, not an empty result,
 * and `by` lets the caller fall back to `devid`.
 */
export const vpnNegotiations = (
  ctx: QueryContext,
  params: TopParams & { by?: 'vpntunnel' | 'devid' | 'remip' | 'result' } = {},
): FortinetSpec =>
  spec(ctx, {
    where: [categoryPredicate('vpn'), lowerActionIn(['negotiate', 'install_sa', 'phase1_up', 'phase2_up'])],
    stages: countBy(params.by ?? 'vpntunnel', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'IPsec/SSL-VPN negotiation attempts per tunnel.',
  });

/**
 * VPN errors.
 *
 * Detected from THREE independent signals, because FortiGate does not use one:
 * the log level, the `logdesc` text ("IPsec phase 1 error"), and a failing
 * `result`/`status`. Relying on level alone misses `level="notice"` events that
 * carry `result="ERROR"`.
 */
export const vpnErrors = (
  ctx: QueryContext,
  params: TopParams & { by?: 'logdesc' | 'vpntunnel' | 'devid' } = {},
): FortinetSpec =>
  spec(ctx, {
    where: [
      categoryPredicate('vpn'),
      or(
        `tolower(level) in ("error", "critical", "alert", "emergency")`,
        contains('logdesc', 'error'),
        `tolower(result) in ("error", "failed", "fail")`,
        `tolower(status) in ("failure", "failed")`,
      ),
    ],
    stages: countBy(params.by ?? 'logdesc', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'VPN negotiation and tunnel errors, by reported cause.',
  });

/**
 * Tunnel-down events.
 *
 * `tunnel-down` is the explicit signal; `delete_phase1_sa` is the IKE SA
 * teardown that accompanies (or replaces) it on FortiOS 7.4 — 15 of 155 real
 * VPN events. Counting only the first understates outages.
 */
export const tunnelDownEvents = (
  ctx: QueryContext,
  params: TopParams & { by?: 'vpntunnel' | 'devid' | 'remip' } = {},
): FortinetSpec =>
  spec(ctx, {
    where: [
      categoryPredicate('vpn'),
      lowerActionIn(['tunnel-down', 'delete_phase1_sa', 'delete_phase2_sa', 'tunnel-stats']),
    ],
    stages: countBy(params.by ?? 'devid', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Tunnel-down and IKE SA teardown events per device.',
  });

/* ------------------------------------------------------------------ *
 * 7. Traffic verdicts
 * ------------------------------------------------------------------ */

export const blockedTraffic = (
  ctx: QueryContext,
  params: TopParams & { by?: 'policyname' | 'devid' | 'srcip' | 'dstip' | 'app' | 'action' } = {},
): FortinetSpec =>
  spec(ctx, {
    where: [DENY_PREDICATE],
    stages: countAndBytesBy(params.by ?? 'policyname', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description:
      'Events whose action is a known block verdict. `close` and `timeout` are ' +
      'NOT counted — in FortiGate traffic logs they describe an accepted ' +
      'session ending, not a denial.',
  });

export const allowedTraffic = (
  ctx: QueryContext,
  params: TopParams & { by?: 'policyname' | 'devid' | 'app' | 'service' } = {},
): FortinetSpec =>
  spec(ctx, {
    where: [ALLOW_PREDICATE],
    stages: countAndBytesBy(params.by ?? 'policyname', params.limit ?? DEFAULT_TOP),
    limit: params.limit ?? DEFAULT_TOP,
    description: 'Events whose action is a known permit verdict.',
  });

/**
 * Per-device traffic volume.
 *
 * Reports BOTH the firewall's own `sentbyte`/`rcvdbyte` counters (what crossed
 * the wire) and `sum(strlen(_raw))` (what the telemetry costs to carry). Those
 * are different quantities answering different questions, and conflating them
 * is how a "we moved 34 GB" figure gets presented as a logging bill.
 */
export const trafficBytesByDevice = (
  ctx: QueryContext,
  params: { limit?: number } = {},
): FortinetSpec => {
  const limit = params.limit ?? DEFAULT_TOP;
  return spec(ctx, {
    where: [or(categoryPredicate('traffic-forward'), categoryPredicate('traffic-local'))],
    stages: [
      `summarize count=count(), sent=sum(sentbyte), rcvd=sum(rcvdbyte), bytes=sum(strlen(_raw)) by devid`,
      `sort by bytes desc`,
      `limit ${num(limit)}`,
    ],
    limit,
    description:
      'Traffic volume per firewall: sentbyte/rcvdbyte as reported by FortiGate, ' +
      'plus measured raw telemetry bytes. The two are not the same quantity.',
  });
};

/* ------------------------------------------------------------------ *
 * 8. Investigation
 * ------------------------------------------------------------------ */

export interface InvestigationParams {
  term: string;
  kind: InvestigationTermKind;
  limit?: number;
}

/**
 * Raw events matching an investigation term.
 *
 * The ONE builder here that returns events rather than an aggregate, because
 * the analyst is explicitly asking to read individual events. Bounded by
 * `limit`, and the result's `truncated` flag is what tells them there is more.
 *
 * The term reaches the query only through `predicateForTerm`, so a term of
 * `" | export to s3 ...` becomes a quoted string literal. Verified live: that
 * exact input returns 0 rows and executes nothing.
 */
export const investigationEvents = (
  ctx: QueryContext,
  params: InvestigationParams,
): FortinetSpec => {
  const limit = params.limit ?? 200;
  return spec(ctx, {
    where: [predicateForTerm(params.kind, params.term)],
    stages: [`sort by _time desc`, `limit ${num(limit)}`],
    limit,
    description: `Events matching the ${params.kind} "${params.term}", newest first.`,
  });
};

/**
 * Sessions touched by an investigation term.
 *
 * Aggregated by `sessionid` so a pivot from one event to "everything in this
 * session" is one bounded query rather than a raw dump.
 */
export const relatedSessions = (
  ctx: QueryContext,
  params: InvestigationParams,
): FortinetSpec => {
  const limit = params.limit ?? 50;
  return spec(ctx, {
    where: [predicateForTerm(params.kind, params.term), `isnotnull(sessionid)`],
    stages: [
      `summarize count=count(), bytes=sum(strlen(_raw)), started=min(_time), ended=max(_time) by sessionid`,
      `sort by count desc`,
      `limit ${num(limit)}`,
    ],
    limit,
    description: `Sessions involving the ${params.kind} "${params.term}".`,
  });
};

/** Activity over time for an investigation term, split by verdict. */
export const eventTimeline = (
  ctx: QueryContext,
  params: InvestigationParams & { span: string; by?: string },
): FortinetSpec =>
  spec(ctx, {
    where: [predicateForTerm(params.kind, params.term)],
    stages: timechart(params.span, 'count()', params.by ?? 'action'),
    limit: 2_000,
    description: `Timeline for the ${params.kind} "${params.term}".`,
  });

/* ------------------------------------------------------------------ *
 * 9. Data quality (server-side measurement)
 * ------------------------------------------------------------------ */

/**
 * Dataset freshness.
 *
 * Returns the newest and oldest `_time` IN THE SELECTED WINDOW. That is a
 * deliberate limitation: the honest way to ask "is ingestion alive" is to run
 * this over a wide window and compare `latest` to now, which the Data Quality
 * module does. `_time` comes back as fractional epoch SECONDS — `mapScalar`
 * does not convert, so callers use `toEpochMs` from src/utils/validation.ts.
 */
export const datasetFreshness = (ctx: QueryContext): FortinetSpec => ({
  ...parsingCompleteness(ctx),
  description: 'Parsing completeness and newest/oldest event timestamps in the selected window, measured together.',
});

/**
 * Parsing completeness.
 *
 * Counts how many events are missing each field the app depends on. This is the
 * server-side counterpart of `detectDataQuality` in the adapter: the adapter
 * measures a sample it read back, this measures the whole window, and the
 * module shows both so a reader can see whether the sample was representative.
 */
export const parsingCompleteness = (ctx: QueryContext): FortinetSpec =>
  spec(ctx, {
    stages: conditionalCountStages([
          ['no_type', missing('type')],
          ['no_subtype', missing('subtype')],
          ['no_devid', missing('devid')],
          ['no_devname', missing('devname')],
          ['no_action', missing('action')],
          ['no_srcip', missing('srcip')],
          ['no_policyid', missing('policyid')],
          ['no_time', `isnull(_time)`],
        ], 'total=count(), latest=max(_time), earliest=min(_time)'),
    limit: 1,
    description:
      'Count of events missing each field the app depends on, measured across ' +
      'the whole window rather than a sample.',
  });

/**
 * Action values outside the known permit/block vocabulary.
 *
 * Reports what is actually there instead of asserting what should be: the
 * vocabulary lists in the adapter were built from two real datasets, and a
 * third will contain something they miss.
 */
export const unknownActions = (ctx: QueryContext, params: { limit?: number } = {}): FortinetSpec =>
  spec(ctx, {
    where: [not(KNOWN_ACTION_PREDICATE), `isnotnull(action)`],
    stages: countBy('action', params.limit ?? 50),
    limit: params.limit ?? 50,
    description:
      'Action values the app cannot classify as allow or deny. These are ' +
      'counted in totals but contribute to neither verdict.',
  });

/**
 * Events missing the identifiers that make attribution possible.
 *
 * Grouped by what is missing, so "2 000 events with no devid" can be traced to
 * one misconfigured source rather than appearing as a diffuse percentage.
 */
export const missingIdentifiers = (ctx: QueryContext, params: { limit?: number } = {}): FortinetSpec =>
  spec(ctx, {
    where: [or(missing('devid'), missing('devname'))],
    stages: countByPair('type', 'subtype', params.limit ?? 50),
    limit: params.limit ?? 50,
    description:
      'Event types that arrive without a device identifier, and therefore ' +
      'cannot be attributed to a gym unit.',
  });

/* ------------------------------------------------------------------ *
 * 10. Optimization candidates
 * ------------------------------------------------------------------ */

/**
 * A telemetry pattern that could be sampled, suppressed or trimmed.
 *
 * `predicate` is KQL assembled from src/queries/kql.ts helpers. `riskRationale`
 * is shown verbatim to the user — the app proposes, a human decides, and the
 * reasoning has to be auditable rather than a risk badge with no argument.
 */
export interface CandidateDefinition {
  id: string;
  label: string;
  predicate: Predicate;
  risk: 'low' | 'medium' | 'high';
  riskRationale: string;
}

/**
 * The default candidate set, derived from patterns measured on real data.
 *
 * Every volume claim these make is measured by `optimizationCandidateMatches`,
 * never estimated here. A candidate with no measured match must show zero, not
 * a projection.
 */
export const DEFAULT_CANDIDATES: readonly CandidateDefinition[] = [
  {
    id: 'wireless-probe-noise',
    label: 'Low-RSSI wireless probe events',
    predicate: LOW_RSSI_PREDICATE,
    risk: 'low',
    riskRationale:
      'A probe request below the RSSI threshold is a device passing within ' +
      'radio range and never associating. It carries no identity, no session ' +
      'and no policy decision, so it cannot support an investigation. ' +
      'Measured at 28.7% of events on a real Smart Fit sample.',
  },
  {
    id: 'quic-pass-low-risk',
    label: 'QUIC traffic with a permit verdict',
    predicate: and(quicPredicate(), ALLOW_PREDICATE),
    risk: 'medium',
    riskRationale:
      'Permitted QUIC sessions are high volume and low signal, but they are ' +
      'still traffic events: sampling keeps the volumetric picture while ' +
      'losing per-session detail. Suppressing entirely would blind ' +
      'destination and application analysis for HTTP/3.',
  },
  {
    id: 'webfilter-passthrough',
    label: 'Web filter pass-through decisions',
    predicate: and(categoryPredicate('web-filter'), lowerActionIn(['ftgd_allow', 'passthrough', 'pass'])),
    risk: 'medium',
    riskRationale:
      'A FortiGuard category that was allowed records a decision nobody ' +
      'investigates. Blocks and overrides are the security-relevant half and ' +
      'are deliberately excluded from this candidate.',
  },
  {
    id: 'traffic-accept-forward',
    label: 'Accepted forward traffic',
    predicate: and(categoryPredicate('traffic-forward'), lowerActionIn(['accept'])),
    risk: 'high',
    riskRationale:
      'The largest single volume pool, but also the backbone of any ' +
      'investigation: dropping it loses the ability to answer "what did this ' +
      'host talk to". Only ever a sampling candidate, never a suppression one, ' +
      'and it needs explicit security sign-off.',
  },
];

export interface CandidateParams {
  candidates?: readonly CandidateDefinition[];
}

/**
 * Measured event count AND raw bytes per candidate, in one query.
 *
 * Implemented as `extend candidate=case(...)` followed by `countAndBytesBy`,
 * which has a property that matters: `case` assigns each event to the FIRST
 * matching candidate only. Candidate volumes are therefore mutually exclusive
 * by construction and can be summed without double-counting an event that two
 * overlapping predicates both match. Running one query per candidate would
 * produce figures that add up to more than the dataset.
 *
 * Unmatched events land in `__none`, so the parts always reconcile to the total.
 */
export const optimizationCandidateMatches = (
  ctx: QueryContext,
  params: CandidateParams = {},
): FortinetSpec => {
  const candidates = params.candidates ?? DEFAULT_CANDIDATES;
  const branches = candidates
    .map((c) => `${c.predicate}, ${quote(c.id)}`)
    .join(', ');
  return spec(ctx, {
    stages: [
      `extend candidate=case(${branches}, ${quote(NO_CANDIDATE)})`,
      ...countAndBytesBy('candidate', candidates.length + 1),
    ],
    limit: candidates.length + 1,
    description:
      'Measured event count and raw bytes per optimization candidate. Each ' +
      'event is attributed to at most one candidate, so the figures can be ' +
      'summed without double counting.',
  });
};

/** The `case` fallback bucket. Not a candidate — the rest of the data. */
export const NO_CANDIDATE = '__none';

/* ------------------------------------------------------------------ *
 * Row mappers
 * ------------------------------------------------------------------ */

const asNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

/**
 * Reads one aggregate value out of a single-row result.
 *
 * Returns `undefined` — never 0 — when the column is absent or unreadable, so a
 * KPI can render an em dash instead of a confident zero.
 */
export function mapScalar(
  rows: ReadonlyArray<Record<string, unknown>>,
  field: string,
): number | undefined {
  if (rows.length === 0) return undefined;
  return asNumber(rows[0][field]);
}

const COUNT_ALIASES = new Set(['count', 'bytes', 'sent', 'rcvd', 'total', 'started', 'ended']);

/**
 * Maps `summarize count=count()[, bytes=...] by <field>` rows to `CountRow[]`.
 *
 * The group field is detected as the one column that is not a known aggregate
 * alias, which means callers do not have to repeat the field name they already
 * passed to the builder — a duplication that drifts the moment a builder gains
 * a `by` parameter.
 *
 * A row whose key is null/empty becomes the literal key `''`. The caller
 * decides how to label that (normally "not reported"); this function will not
 * invent a name for it.
 */
export function mapCountRows(rows: ReadonlyArray<Record<string, unknown>>): CountRow[] {
  return rows.map((row) => {
    const keyField = Object.keys(row).find((k) => !COUNT_ALIASES.has(k));
    const rawKey = keyField === undefined ? undefined : row[keyField];
    const bytes = asNumber(row.bytes);
    const out: CountRow = {
      key: rawKey === null || rawKey === undefined ? '' : String(rawKey),
      count: asNumber(row.count) ?? 0,
    };
    if (bytes !== undefined) out.bytes = bytes;
    return out;
  });
}

/**
 * Maps a two-key `summarize ... by a, b` result.
 *
 * Kept separate from `mapCountRows` because the composite key must stay
 * decomposed — collapsing `devid`+`devname` into one string would make the
 * devid unusable for inventory resolution.
 */
export function mapPairRows(
  rows: ReadonlyArray<Record<string, unknown>>,
  firstField: string,
  secondField: string,
): Array<{ first?: string; second?: string; count: number }> {
  return rows.map((row) => ({
    first: row[firstField] === null || row[firstField] === undefined ? undefined : String(row[firstField]),
    second:
      row[secondField] === null || row[secondField] === undefined ? undefined : String(row[secondField]),
    count: asNumber(row.count) ?? 0,
  }));
}

/**
 * Maps `timestats` rows to named series.
 *
 * `timestats span=1d count() by type` PIVOTS: one row per bucket, one column
 * per series value — `{_time: 1792108800, traffic: 136, UTM: 100, event: 47}`.
 * Without `by` it is `{_time, count}`. Both shapes are handled here so no
 * module has to know the difference.
 *
 * `_time` comes back as epoch SECONDS and is converted to milliseconds, which
 * is what every chart and `src/utils/format.ts` expect. Getting this wrong puts
 * every point in January 1970.
 */
export function mapSeriesRows(rows: ReadonlyArray<Record<string, unknown>>): NamedSeries[] {
  const series = new Map<string, SeriesPoint[]>();
  for (const row of rows) {
    const seconds = asNumber(row._time);
    if (seconds === undefined) continue; // a bucket with no readable time is not plottable
    const t = seconds < 1e11 ? Math.round(seconds * 1000) : Math.round(seconds);
    for (const [key, value] of Object.entries(row)) {
      if (key === '_time') continue;
      const v = asNumber(value);
      if (v === undefined) continue;
      if (!series.has(key)) series.set(key, []);
      series.get(key)!.push({ t, value: v });
    }
  }
  return [...series.entries()]
    .map(([name, points]) => ({ name, points: points.sort((a, b) => a.t - b.t) }))
    .sort((a, b) => b.points.length - a.points.length);
}

/**
 * Maps the single-row `eventsByCategory` result.
 *
 * Returns every category the app knows about, including those measured as zero
 * — a category that is genuinely absent is information, and omitting it would
 * make the chart's categories change shape between windows. Returns `undefined`
 * for `total` when the row is missing entirely, so "query returned nothing"
 * stays distinguishable from "zero events".
 */
export function mapCategoryRows(
  rows: ReadonlyArray<Record<string, unknown>>,
): { categories: Array<{ category: FortinetCategory; count: number }>; total?: number } {
  if (rows.length === 0) return { categories: [] };
  const row = rows[0];
  const keys: FortinetCategory[] = [...CATEGORY_KEYS, 'other'];
  return {
    categories: keys.map((category) => ({
      category,
      count: asNumber(row[categoryAlias(category)]) ?? 0,
    })),
    total: asNumber(row.total),
  };
}

export interface CandidateMeasurement {
  id: string;
  matchedEvents: number;
  /** Measured `sum(strlen(_raw))`, or `null` when the column was absent. */
  measuredBytes: number | null;
}

/**
 * Maps `optimizationCandidateMatches` rows.
 *
 * The `__none` bucket is returned alongside the candidates (as `unmatched`)
 * rather than dropped, because it is what makes the measurement verifiable: the
 * candidates plus `unmatched` must equal the window total.
 */
export function mapCandidateRows(rows: ReadonlyArray<Record<string, unknown>>): {
  candidates: CandidateMeasurement[];
  unmatched?: CandidateMeasurement;
} {
  const all = rows.map((row) => {
    const bytes = asNumber(row.bytes);
    return {
      id: row.candidate === null || row.candidate === undefined ? '' : String(row.candidate),
      matchedEvents: asNumber(row.count) ?? 0,
      measuredBytes: bytes === undefined ? null : bytes,
    } satisfies CandidateMeasurement;
  });
  return {
    candidates: all.filter((c) => c.id !== NO_CANDIDATE),
    unmatched: all.find((c) => c.id === NO_CANDIDATE),
  };
}
