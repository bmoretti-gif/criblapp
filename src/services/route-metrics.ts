/**
 * Cribl Stream route metrics — measured Bytes In / Bytes Out.
 *
 * This is the instrument behind the Optimization Advisor's headline number, so
 * it is the most correctness-sensitive file in the app.
 *
 * API, verified live
 * ------------------
 *   POST /api/v1/system/metrics/query
 *   POST /api/v1/system/metrics/enum
 *
 * `/system/*` is NOT group-contextual. Calling `/m/<group>/system/metrics/query`
 * returns 404 ("Cannot POST /api/v1/system/metrics/enum") because the platform
 * strips the prefix. Worker-group scoping is done with the `__worker_group`
 * dimension instead.
 *
 * Metric names and dimensions below were enumerated live, not guessed:
 *   metrics:    route.in_bytes, route.out_bytes, route.in_events,
 *               route.out_events, route.dropped_events
 *   dimensions: id, route, name, __worker_group, __worker_node,
 *               __worker_node_hostname, __dist_mode, __worker_saas
 *
 * WHAT LIVE DATA TAUGHT US
 * ------------------------
 * On the validation org, the Fortinet demo routes report:
 *
 *   route                            bytesIn    bytesOut    eventsIn  eventsOut
 *   demo_fortianalyzer_raw_fields    4,077,218  12,376,573     9,600    19,200
 *   demo_fortianalyzer_json          4,078,023   5,746,773     9,602     9,602
 *
 * Bytes OUT exceeds bytes IN, and the first route emits twice the events it
 * takes in. A naive `(in - out) / in` would have published "-122% reduction"
 * as a headline. The honest reading is:
 *
 *   - `eventsOut > eventsIn` means the route CLONES events to more than one
 *     destination (fan-out). Per-route byte deltas are then meaningless as a
 *     reduction measure, because the denominator and numerator count different
 *     populations of events.
 *   - `bytesOut > bytesIn` with 1:1 events means the pipeline ENRICHED the
 *     events (parsing adds structure). That is real, and it is an expansion,
 *     not a saving.
 *
 * So `computeReduction` never returns a bare percentage. It returns the
 * percentage plus the caveats that make it interpretable, and the UI is
 * required to render the caveats. A route with a `fan-out` caveat must not have
 * its percentage presented as optimization.
 */

import { request, responseCache } from './api';
import type {
  CriblTime,
  RouteMetricBucket,
  RouteReduction,
  RouteReductionCaveat,
} from '../types';

/* ------------------------------------------------------------------ *
 * Wire shapes
 * ------------------------------------------------------------------ */

interface MetricsQueryBody {
  earliest: CriblTime;
  latest: CriblTime;
  /** JS filter expression over dimensions, e.g. `route=='x'`. */
  where?: string;
  aggs: {
    aggregations: string[];
    splitBys?: string[];
    timeWindowSeconds?: number;
    cumulative?: boolean;
  };
  namespace?: string;
  alwaysBounds?: boolean;
}

interface MetricsQueryResponse {
  results?: Array<Record<string, unknown>>;
}

interface MetricsEnumResponse {
  items?: Array<{
    name?: string;
    dims?: Array<{ name?: string; count?: number; values?: string[] }>;
  }>;
  count?: number;
}

const toNumber = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
};

const toStringOrUndefined = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

const measurement = (value: unknown): number => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : NaN;

/* ------------------------------------------------------------------ *
 * Discovery
 * ------------------------------------------------------------------ */

export interface RouteMetricInventory {
  /** Route ids that actually reported metrics in the window. */
  routes: Array<{ id: string; name?: string }>;
  workerGroups: string[];
  availableMetrics: string[];
}

/**
 * Enumerates the routes that reported throughput in a window.
 *
 * This is what the Route selector is populated from — so the app only ever
 * offers routes that genuinely have measurements, instead of listing
 * configured routes that have never carried data.
 */
export async function enumerateRouteMetrics(
  earliest: number,
  latest: number,
  signal?: AbortSignal,
): Promise<RouteMetricInventory> {
  const key = `route-enum:${earliest}:${latest}`;
  return responseCache.run(key, 60_000, async () => {
    const res = await request<MetricsEnumResponse>('/system/metrics/enum', {
      method: 'POST',
      body: { earliest, latest, metricNameFilter: '^route\\.', maxValues: 500 },
      signal,
    });

    const availableMetrics: string[] = [];
    const routeIds = new Set<string>();
    const workerGroups = new Set<string>();

    for (const item of res.items ?? []) {
      if (item.name) availableMetrics.push(item.name);
      const routeDim = item.dims?.find((d) => d.name === 'route');
      const groupDim = item.dims?.find((d) => d.name === '__worker_group');

      routeDim?.values?.forEach((v) => {
        routeIds.add(v);
      });
      groupDim?.values?.forEach((v) => workerGroups.add(v));
    }

    return {
      routes: [...routeIds].sort().map((id) => ({ id })),
      workerGroups: [...workerGroups].sort(),
      availableMetrics: [...new Set(availableMetrics)].sort(),
    } satisfies RouteMetricInventory;
  });
}

/* ------------------------------------------------------------------ *
 * Bucketed throughput
 * ------------------------------------------------------------------ */

const quoteJsString = (value: string): string =>
  `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * Builds the `where` expression for the metrics query.
 *
 * Dimension values come from `enumerateRouteMetrics`, not from free text, but
 * they are still quoted defensively because this string is evaluated as JS by
 * the metrics backend.
 */
export function buildMetricsWhere(routes: string[], workerGroups: string[]): string | undefined {
  const clauses: string[] = [];
  if (routes.length) {
    clauses.push(`[${routes.map(quoteJsString).join(',')}].includes(route)`);
  }
  if (workerGroups.length) {
    clauses.push(`[${workerGroups.map(quoteJsString).join(',')}].includes(__worker_group)`);
  }
  return clauses.length ? clauses.join(' && ') : undefined;
}

export interface RouteMetricsQuery {
  earliest: number;
  latest: number;
  routes?: string[];
  workerGroups?: string[];
  /** Bucket width in seconds. Derived from the range when omitted. */
  bucketSeconds?: number;
  signal?: AbortSignal;
}

/** Chooses a bucket width that yields ~60 points without over-fetching. */
export function bucketSecondsForRange(rangeMs: number, targetBuckets = 60): number {
  const candidates = [60, 300, 600, 1_800, 3_600, 10_800, 21_600, 43_200, 86_400];
  const ideal = rangeMs / 1000 / Math.max(1, targetBuckets);
  return candidates.find((c) => c >= ideal) ?? 86_400;
}

/** Fetches time-bucketed route throughput. Pure measurement, no derivation. */
export async function fetchRouteBuckets(query: RouteMetricsQuery): Promise<RouteMetricBucket[]> {
  const { earliest, latest, routes = [], workerGroups = [], signal } = query;
  const bucketSeconds = query.bucketSeconds ?? bucketSecondsForRange(latest - earliest);

  const body: MetricsQueryBody = {
    earliest,
    latest,
    where: buildMetricsWhere(routes, workerGroups),
    aggs: {
      aggregations: [
        `sum('route.in_bytes').as('bytesIn')`,
        `sum('route.out_bytes').as('bytesOut')`,
        `sum('route.in_events').as('eventsIn')`,
        `sum('route.out_events').as('eventsOut')`,
        `sum('route.dropped_events').as('eventsDropped')`,
      ],
      splitBys: ['route', 'name', '__worker_group'],
      timeWindowSeconds: bucketSeconds,
    },
    alwaysBounds: true,
  };

  const key = `route-buckets:${earliest}:${latest}:${bucketSeconds}:${routes.join(',')}:${workerGroups.join(',')}`;

  return responseCache.run(key, signal ? 0 : 30_000, async () => {
    const res = await request<MetricsQueryResponse>('/system/metrics/query', {
      method: 'POST',
      body,
      signal,
    });

    return (res.results ?? [])
      .map((row) => ({
        route: toStringOrUndefined(row.route) ?? 'unknown',
        routeName: toStringOrUndefined(row.name),
        workerGroup: toStringOrUndefined(row.__worker_group),
        // The API returns `starttime`/`endtime` in epoch SECONDS.
        startTime: toNumber(row.starttime),
        endTime: toNumber(row.endtime),
        bytesIn: measurement(row.bytesIn),
        bytesOut: measurement(row.bytesOut),
        eventsIn: measurement(row.eventsIn),
        eventsOut: measurement(row.eventsOut),
        eventsDropped: measurement(row.eventsDropped),
      }))
      .sort((a, b) => a.startTime - b.startTime) satisfies RouteMetricBucket[];
  });
}

/* ------------------------------------------------------------------ *
 * Reduction — the guarded calculation
 * ------------------------------------------------------------------ */

/** Events may legitimately drift a little; only a real gap means fan-out. */
const FAN_OUT_TOLERANCE = 1.05;

/**
 * Collapses buckets into one reduction record per route, attaching every
 * caveat that would make the percentage misleading.
 *
 * Invariants this function guarantees, which the UI relies on:
 *   - `reductionPct` is `null` when `bytesIn === 0`. Never 0%, never -Infinity.
 *   - a route whose events fan out carries the `fan-out` caveat.
 *   - a route whose bytes grew carries `expansion`.
 *   - coverage is reported so a sparse metric window is visible, not silently
 *     averaged away.
 */
export function computeReduction(
  buckets: RouteMetricBucket[],
  options: { expectedBuckets?: number; disabledRoutes?: Set<string> } = {},
): RouteReduction[] {
  const byRoute = new Map<string, RouteMetricBucket[]>();
  for (const bucket of buckets) {
    // A route can report from several worker groups; keep them separate so a
    // per-group reduction is never blended into a meaningless average.
    const key = `${bucket.route}\u0000${bucket.workerGroup ?? ''}`;
    const list = byRoute.get(key);
    if (list) list.push(bucket);
    else byRoute.set(key, [bucket]);
  }

  const results: RouteReduction[] = [];

  for (const [key, routeBuckets] of byRoute) {
    const [route, workerGroup] = key.split('\u0000');
    const sorted = [...routeBuckets].sort((a, b) => a.startTime - b.startTime);

    const bytesIn = sum(sorted, (b) => b.bytesIn);
    const bytesOut = sum(sorted, (b) => b.bytesOut);
    const eventsIn = sum(sorted, (b) => b.eventsIn);
    const eventsOut = sum(sorted, (b) => b.eventsOut);
    const eventsDropped = sum(sorted, (b) => b.eventsDropped);

    const caveats: RouteReductionCaveat[] = [];

    const reductionBytes = bytesIn - bytesOut;
    const validBytes = Number.isFinite(bytesIn) && Number.isFinite(bytesOut);
    const reductionPct = validBytes && bytesIn > 0 ? (reductionBytes / bytesIn) * 100 : null;
    if (!validBytes) caveats.push('missing-metrics');

    if (bytesIn === 0) caveats.push('no-input');
    if (bytesIn > 0 && bytesOut > bytesIn) caveats.push('expansion');

    const fanOutRatio = eventsIn > 0 ? eventsOut / eventsIn : null;
    if (fanOutRatio !== null && fanOutRatio > FAN_OUT_TOLERANCE) caveats.push('fan-out');

    // A zero throughput interval can mean inactivity, not a counter reset.
    // These series are interval throughput, not monotonic counters.

    const bucketsWithData = new Set(sorted.filter(b => Number.isFinite(b.bytesIn) && Number.isFinite(b.bytesOut)).map(b => `${b.startTime}:${b.endTime}`)).size;
    const bucketsExpected = options.expectedBuckets ?? sorted.length;
    if (bucketsExpected > 0 && bucketsWithData < bucketsExpected) {
      caveats.push('sparse-coverage');
    }

    if (options.disabledRoutes?.has(route)) caveats.push('disabled-route');

    results.push({
      route,
      routeName: sorted.find((b) => b.routeName)?.routeName,
      workerGroup: workerGroup || undefined,
      bytesIn,
      bytesOut,
      eventsIn,
      eventsOut,
      eventsDropped,
      reductionBytes,
      reductionPct,
      fanOutRatio,
      caveats,
      coverage: { bucketsWithData, bucketsExpected },
      buckets: sorted,
    });
  }

  // Biggest measured saving first; expansions sink to the bottom.
  return results.sort((a, b) => b.reductionBytes - a.reductionBytes);
}

/**
 * True when an all-zero bucket sits between two buckets that carried data.
 * Leading and trailing zeros are normal (the route started or stopped), so only
 * interior gaps count.
 */

const sum = <T>(items: T[], pick: (item: T) => number): number =>
  items.reduce((total, item) => total + pick(item), 0);

/**
 * Whether a reduction figure is safe to present as an optimization result.
 *
 * The Optimization Advisor and the Executive Overview both call this before
 * rendering a headline percentage. Centralizing the judgement means the two
 * screens can never disagree about whether a number is publishable.
 */
export function isReductionPublishable(reduction: RouteReduction): boolean {
  if (reduction.reductionPct === null) return false;
  if (reduction.caveats.includes('fan-out')) return false;
  if (reduction.caveats.includes('no-input')) return false;
  if (reduction.caveats.includes('counter-reset')) return false;
  if (reduction.caveats.includes('missing-metrics') || reduction.caveats.includes('sparse-coverage')) return false;
  return true;
}

/** Human-readable explanation for each caveat. Rendered next to the figure. */
export const CAVEAT_EXPLANATIONS: Record<RouteReductionCaveat, string> = {
  'missing-metrics': 'One or more byte measurements are missing or invalid. Missing counters are not measured zero; no reduction is published.',
  'fan-out':
    'This route emits more events than it receives, so its output is cloned to multiple destinations. Bytes In vs Bytes Out cannot be read as a reduction for this route.',
  expansion:
    'Bytes Out exceeds Bytes In. Expansion is measured; its cause (enrichment, cloning, replay or another factor) is not established by counters alone.',
  'no-input':
    'No input bytes were recorded in this window, so a reduction percentage is undefined. Shown as "—" rather than 0%.',
  'counter-reset':
    'A counter reset was independently detected. Do not interpret this incomplete window as a validated reduction.',
  'sparse-coverage':
    'Stream retained metrics for fewer than half of the buckets in this window. The series is incomplete — extend retention or pick a shorter range.',
  'disabled-route':
    'This route is currently disabled in Stream, so the measurement is historical and will not continue.',
};

/**
 * Compares two routes over one window — the Original vs Optimized view.
 *
 * Refuses to produce a comparison when the two sides do not cover the same
 * window, because comparing a full day against a partial one invents a saving.
 */
export interface RouteComparison {
  original: RouteReduction | null;
  optimized: RouteReduction | null;
  /** Bytes avoided between the two routes' outputs. */
  deltaBytes: number | null;
  deltaPct: number | null;
  comparableWindow: boolean;
  caveats: string[];
}

export function compareRoutes(
  reductions: RouteReduction[],
  originalRoute: string | null,
  optimizedRoute: string | null,
): RouteComparison {
  const originalMatches = reductions.filter(r => r.route === originalRoute);
  const optimizedMatches = reductions.filter(r => r.route === optimizedRoute);
  const original = originalMatches.length === 1 ? originalMatches[0] : null;
  const optimized = optimizedMatches.length === 1 ? optimizedMatches[0] : null;
  const caveats: string[] = [];

  if (!originalRoute || !optimizedRoute) {
    caveats.push('Select both an original and an optimized route in Settings to compare them.');
    return { original, optimized, deltaBytes: null, deltaPct: null, comparableWindow: false, caveats };
  }
  if (!original || !optimized) {
    caveats.push(
      `No metrics found for ${!original ? `route "${originalRoute}"` : `route "${optimizedRoute}"`} in this window.`,
    );
    return { original, optimized, deltaBytes: null, deltaPct: null, comparableWindow: false, caveats };
  }
  const windows = (r: RouteReduction) => r.buckets.map(b => `${b.startTime}:${b.endTime}`).sort().join('|');
  const comparableWindow = original.buckets.length > 0 && windows(original) === windows(optimized);
  const sameGroup = Boolean(original.workerGroup) && original.workerGroup === optimized.workerGroup;
  const comparableInput = original.bytesIn > 0 && original.eventsIn > 0 &&
    Math.abs(original.bytesIn - optimized.bytesIn) / original.bytesIn <= 0.01 &&
    Math.abs(original.eventsIn - optimized.eventsIn) / original.eventsIn <= 0.01;
  const valid = comparableWindow && sameGroup && originalRoute !== optimizedRoute && comparableInput &&
    isReductionPublishable(original) && isReductionPublishable(optimized);
  if (!sameGroup) caveats.push('Select routes in the same Worker Group.');
  if (originalRoute === optimizedRoute) caveats.push('Original and optimized must be distinct routes.');
  if (!comparableInput) caveats.push('Input byte/event populations differ; this is not a matched-cohort comparison.');
  caveats.push('Matching counters alone cannot prove identical input events. Validate cloning/replay and source cohort before using this comparison commercially.');

  if (!comparableWindow) {
    caveats.push(
      'The two routes do not cover the same time window, so the difference between them is not a valid comparison.',
    );
  }
  for (const side of [original, optimized]) {
    for (const caveat of side.caveats) {
      caveats.push(`${side.routeName ?? side.route}: ${CAVEAT_EXPLANATIONS[caveat]}`);
    }
  }

  const deltaBytes = original.bytesOut - optimized.bytesOut;
  const deltaPct = original.bytesOut > 0 ? (deltaBytes / original.bytesOut) * 100 : null;

  return {
    original,
    optimized,
    deltaBytes: valid ? deltaBytes : null,
    deltaPct: valid ? deltaPct : null,
    comparableWindow,
    caveats,
  };
}

