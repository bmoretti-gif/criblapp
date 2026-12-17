/**
 * Shared contracts for the Smart Fit Network & Security Intelligence app.
 *
 * These types are the integration boundary between the data layer
 * (services/, adapters/), the visual layer (components/) and the feature
 * modules (modules/). Changing a type here affects every module, so the
 * orchestrator owns this file.
 *
 * Design rule that drives most of this file: a number shown to a user must
 * carry its provenance. We never render a figure without being able to say
 * where it came from, over what window, and whether it is complete.
 */

/* ------------------------------------------------------------------ *
 * Time
 * ------------------------------------------------------------------ */

/** Internal app time: relative/ISO strings or epoch milliseconds. Convert at API boundaries. */
export type CriblTime = string | number;

export interface TimeRange {
  earliest: CriblTime;
  latest: CriblTime;
  /** Human label for a named range, e.g. "24h" or "Custom Time". */
  label?: string;
  timezone: 'Local' | 'UTC';
}

export const DEFAULT_TIME_RANGE: TimeRange = {
  earliest: '-1h',
  latest: 'now',
  label: '1h',
  timezone: 'Local',
};

/** Quick ranges for the page-header time control (shortest to longest, max 5). */
export const QUICK_RANGES: ReadonlyArray<{ label: string; earliest: string }> = [
  { label: '1h', earliest: '-1h' },
  { label: '6h', earliest: '-6h' },
  { label: '12h', earliest: '-12h' },
  { label: '24h', earliest: '-24h' },
  { label: '7d', earliest: '-7d' },
];

/* ------------------------------------------------------------------ *
 * Provenance — the anti-fabrication contract
 * ------------------------------------------------------------------ */

/**
 * What kind of number is this?
 *
 * - `measured`   read directly from an instrument (Stream route metrics, a Search count)
 * - `calculated` derived arithmetically from measured values
 * - `simulated`  the result of a what-if the user configured; never applied
 * - `projected`  extrapolated under assumptions the user can edit
 * - `historical` from a past export; NOT current operational data
 * - `unavailable` the source exists but returned nothing usable
 */
export type MetricKind =
  | 'measured'
  | 'calculated'
  | 'simulated'
  | 'projected'
  | 'historical'
  | 'unavailable';

export type MetricSource =
  | 'cribl-search'
  | 'ad-hoc-investigation'
  | 'stream-route-metrics'
  | 'stream-config'
  | 'kv-store'
  | 'user-input'
  | 'fixture'
  | 'none';

export interface Provenance {
  kind: MetricKind;
  source: MetricSource;
  /** The exact query or API call that produced the value. Shown in "inspect". */
  query?: string;
  timeRange?: TimeRange;
  /** False when the backend truncated/limited the result set. */
  complete?: boolean;
  /** Number of rows actually read, when the reader can be truncated. */
  rowsRead?: number;
  /** Caveat rendered next to the value, e.g. "route fans out 2:1". */
  note?: string;
}

/* ------------------------------------------------------------------ *
 * Async resources
 * ------------------------------------------------------------------ */

export type AppErrorKind =
  | 'auth'
  | 'not-found'
  | 'dataset-missing'
  | 'query-error'
  | 'timeout'
  | 'cancelled'
  | 'network'
  | 'permission'
  | 'unsupported'
  | 'unknown';

export interface AppError {
  kind: AppErrorKind;
  message: string;
  /** Raw upstream detail, for the diagnostics panel. Never rendered as prose. */
  detail?: string;
  /** What the user can do about it. */
  remedy?: string;
  status?: number;
}

export type ResourceStatus =
  | 'idle'
  | 'loading'
  | 'success'
  | 'empty'
  | 'error'
  /** The source is not connected in this environment (e.g. turnstiles). */
  | 'not-connected';

/**
 * Every panel renders from one of these. `empty` and `error` are distinct on
 * purpose: a failed query must never be presented as "zero events".
 */
export interface Resource<T> {
  status: ResourceStatus;
  data?: T;
  error?: AppError;
  provenance?: Provenance;
}

export const idle = <T>(): Resource<T> => ({ status: 'idle' });
export const loading = <T>(): Resource<T> => ({ status: 'loading' });
export const success = <T>(data: T, provenance?: Provenance): Resource<T> => ({
  status: 'success',
  data,
  provenance,
});
export const empty = <T>(provenance?: Provenance): Resource<T> => ({ status: 'empty', provenance });
export const failed = <T>(error: AppError, provenance?: Provenance): Resource<T> => ({
  status: 'error',
  error,
  provenance,
});
export const notConnected = <T>(error?: AppError): Resource<T> => ({
  status: 'not-connected',
  error,
});

/* ------------------------------------------------------------------ *
 * Cribl Search
 * ------------------------------------------------------------------ */

export type SearchJobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'cancelled'
  | 'paused';

export interface SearchJob {
  id: string;
  status: SearchJobStatus;
  query: string;
  group: string;
  timeCreated?: number;
  timeStarted?: number;
  timeCompleted?: number;
}

/**
 * The first NDJSON line of a results response is a header, not an event.
 * Verified live against `GET /m/default_search/search/jobs/{id}/results`.
 */
export interface SearchResultsHeader {
  isFinished: boolean;
  limit?: number;
  offset?: number;
  persistedEventCount?: number;
  totalEventCount?: number;
  warnings?: unknown[];
  job?: Partial<SearchJob> & { status?: SearchJobStatus };
}

export interface SearchResult<R = Record<string, unknown>> {
  header: SearchResultsHeader;
  rows: R[];
  /** Additional rows, service limits or backend warnings make this result partial. */
  truncated: boolean;
  jobId: string;
  query: string;
}

export interface SearchOptions {
  /** Max rows to read back. Aggregate in KQL; never pull raw millions. */
  limit?: number;
  signal?: AbortSignal;
  /** Cache TTL in ms. 0 disables caching for this call. */
  cacheTtlMs?: number;
  /** Poll interval in ms while the job runs. */
  pollIntervalMs?: number;
  /** Give up after this long. */
  timeoutMs?: number;
}

/* ------------------------------------------------------------------ *
 * Cribl Stream — config + route metrics
 * ------------------------------------------------------------------ */

export interface WorkerGroup {
  id: string;
  name?: string;
  workerCount?: number;
  type?: string;
}

export interface StreamRoute {
  id: string;
  name?: string;
  pipeline?: string;
  output?: string;
  filter?: string;
  disabled?: boolean;
  final?: boolean;
  description?: string;
  /** Worker group the route was read from. Not part of the API payload. */
  group: string;
}

export interface StreamPipeline {
  id: string;
  description?: string;
  functionCount: number;
  functions: StreamPipelineFunction[];
  group: string;
}

export interface StreamPipelineFunction {
  id: string;
  filter?: string;
  disabled?: boolean;
  final?: boolean;
  description?: string;
  /** Function-specific config, shape varies by function id. */
  conf?: Record<string, unknown>;
}

/**
 * Metric names verified live via `POST /api/v1/system/metrics/enum`
 * with `metricNameFilter: "^route\\."` on this org.
 */
export const ROUTE_METRICS = [
  'route.in_bytes',
  'route.out_bytes',
  'route.in_events',
  'route.out_events',
  'route.dropped_events',
] as const;

/** Dimensions verified live on the same enum call. */
export const ROUTE_DIMENSIONS = [
  'id',
  'route',
  'name',
  '__worker_group',
  '__worker_node',
  '__worker_node_hostname',
  '__dist_mode',
  '__worker_saas',
] as const;

/** One time bucket of route throughput, as measured by Stream. */
export interface RouteMetricBucket {
  route: string;
  /** Display name of the route, from the `name` dimension. */
  routeName?: string;
  workerGroup?: string;
  /** Bucket start, epoch seconds (the API returns `starttime`). */
  startTime: number;
  /** Bucket end, epoch seconds. */
  endTime: number;
  bytesIn: number;
  bytesOut: number;
  eventsIn: number;
  eventsOut: number;
  eventsDropped: number;
}

/**
 * Why a route's byte reduction cannot be read as a saving.
 *
 * `fan-out` is the one that bit us in validation: a route whose output is
 * cloned to several destinations reports `eventsOut > eventsIn`, so
 * `bytesIn - bytesOut` is negative and means nothing about optimization.
 */
export type RouteReductionCaveat =
  | 'fan-out'
  | 'expansion'
  | 'no-input'
  | 'counter-reset'
  | 'sparse-coverage'
  | 'disabled-route'
  | 'missing-metrics';

/** Metric A in the three-metric model: measured Stream route processing. */
export interface RouteReduction {
  route: string;
  routeName?: string;
  workerGroup?: string;
  bytesIn: number;
  bytesOut: number;
  eventsIn: number;
  eventsOut: number;
  eventsDropped: number;
  /** bytesIn - bytesOut. Negative means the route expanded the data. */
  reductionBytes: number;
  /** Null when bytesIn is 0 — never render 0% for "no input". */
  reductionPct: number | null;
  /** Ratio of out to in events. > 1 means the route clones events. */
  fanOutRatio: number | null;
  caveats: RouteReductionCaveat[];
  /** Buckets with data vs buckets expected, to expose metric gaps. */
  coverage: { bucketsWithData: number; bucketsExpected: number };
  buckets: RouteMetricBucket[];
}

/**
 * The three-metric model. Keeping these in one object with separate fields
 * makes it structurally impossible to render route reduction as a licence
 * saving, which is the single most important correctness rule in this app.
 */
export interface OptimizationMetrics {
  /** A — measured from Cribl Stream route Bytes In/Out. */
  routeProcessing: Resource<RouteReduction[]>;
  /** B — measured at the destinations, only when comparable outputs exist. */
  deliveredPayload: Resource<DeliveredPayloadComparison>;
  /** C — projected licence impact under user-editable assumptions. */
  licensingProjection: Resource<LicensingProjection>;
}

export interface DeliveredPayloadComparison {
  originalRoute: string;
  optimizedRoute: string;
  originalBytes: number;
  optimizedBytes: number;
  reductionBytes: number;
  reductionPct: number | null;
  /** Both sides must cover the same window for the comparison to be valid. */
  comparableWindow: boolean;
  caveats: string[];
}

export interface LicensingProjection {
  /** Echo of the assumptions used, so the number is auditable. */
  assumptions: RoiAssumptions;
  measuredReductionPct: number | null;
  projectedDailyGb: number;
  projectedMonthlyGb: number;
  withinContractedCapacity: boolean;
  /** Reduction needed to fit projected volume into contracted capacity. */
  requiredReductionPct: number | null;
  notes: string[];
}

/* ------------------------------------------------------------------ *
 * Optimization candidates (read-only analysis / simulation)
 * ------------------------------------------------------------------ */

export type CandidateRisk = 'low' | 'medium' | 'high';

export type CandidateAction = 'sample' | 'suppress' | 'trim-fields' | 'route-to-lake';

export interface OptimizationCandidate {
  id: string;
  /** What the telemetry pattern is, e.g. "QUIC pass, low risk". */
  label: string;
  action: CandidateAction;
  /** KQL predicate that isolates the pattern. Shown to the user. */
  predicate: string;
  /** Events matching the pattern in the selected window — measured. */
  matchedEvents: number;
  /** Share of total events in the window — calculated. */
  sharePct: number;
  /** Estimated bytes, from measured `_raw` sizes of the matched sample. */
  estimatedBytes: number | null;
  risk: CandidateRisk;
  /** Why this risk level — security-relevance reasoning, shown verbatim. */
  riskRationale: string;
  /** Sampling ratio for `sample` actions, e.g. 2 for 1:2. */
  sampleRatio?: number;
  requiresApproval: boolean;
  approvalOwner?: string;
}

export interface SimulationResult {
  candidateIds: string[];
  baselineEvents: number;
  baselineBytes: number | null;
  simulatedEvents: number;
  simulatedBytes: number | null;
  reductionPct: number | null;
  /** True when candidate predicates overlap, so effects are not additive. */
  overlapping: boolean;
  caveats: string[];
}

/* ------------------------------------------------------------------ *
 * Fortinet normalized event
 * ------------------------------------------------------------------ */

export type FortinetCategory =
  | 'traffic-forward'
  | 'traffic-local'
  | 'app-control'
  | 'web-filter'
  | 'auth'
  | 'wireless'
  | 'vpn'
  | 'ssl'
  | 'system'
  | 'other';

/**
 * Normalized Fortinet event. Every field is optional except `_time` and
 * `category`, because availability genuinely varies by event subtype — the
 * adapter must never invent a value to satisfy a type.
 */
export interface FortinetEvent {
  _time: number;
  category: FortinetCategory;
  raw?: string;

  type?: string;
  subtype?: string;
  logid?: string;
  logdesc?: string;
  action?: string;
  status?: string;
  level?: string;
  eventtype?: string;

  devname?: string;
  devid?: string;
  vd?: string;
  policyid?: string;
  policyname?: string;
  poluuid?: string;
  policytype?: string;

  srcip?: string;
  dstip?: string;
  srcport?: number;
  dstport?: number;
  srcintf?: string;
  dstintf?: string;
  srcintfrole?: string;
  dstintfrole?: string;
  srccountry?: string;
  dstcountry?: string;

  sessionid?: string;
  proto?: number;
  service?: string;
  duration?: number;

  sentbyte?: number;
  rcvdbyte?: number;
  sentpkt?: number;
  rcvdpkt?: number;

  user?: string;
  group?: string;
  authserver?: string;

  app?: string;
  appcat?: string;
  appid?: string;
  apprisk?: string;
  applist?: string;

  hostname?: string;
  url?: string;
  httpmethod?: string;
  profile?: string;
  cat?: string;
  catdesc?: string;

  ssid?: string;
  ap?: string;
  apname?: string;
  sn?: string;
  srcmac?: string;
  stamac?: string;
  msg?: string;
  vpntunnel?: string;
  remip?: string;
  locip?: string;
  tunnelid?: string;
  interface?: string;
  vwlname?: string;
  healthcheck?: string;
  signal?: number;
  snr?: number;
  latency?: number;
  jitter?: number;
  packetloss?: number;

  /** Unit enrichment, resolved from the inventory lookup. Never guessed. */
  unit?: UnitRef;

  /** Fields present on the source event that the adapter did not map. */
  unmapped?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ *
 * Unit / firewall inventory
 * ------------------------------------------------------------------ */

export interface UnitRef {
  unitId: string;
  unitName?: string;
  city?: string;
  state?: string;
  country?: string;
}

/**
 * A gym unit. Coordinates are only ever populated from an imported inventory
 * — the app must not place a marker it cannot source.
 */
export interface UnitRecord extends UnitRef {
  latitude?: number;
  longitude?: number;
  /** Devices/concentrators that carry this unit's traffic. */
  devids?: string[];
  srcintf?: string;
  subnet?: string;
  tunnel?: string;
}

export interface DeviceRecord {
  devid: string;
  devname?: string;
  /** A concentrator can serve many units; this is many-to-many on purpose. */
  unitIds: string[];
  country?: string;
  /** True when no inventory row matched — surfaced, never hidden. */
  unmapped: boolean;
}

export interface InventoryMapping {
  units: UnitRecord[];
  devices: DeviceRecord[];
  /** Devices seen in telemetry with no inventory row. */
  unmappedDevids: string[];
  source: 'kv-store' | 'csv-import' | 'lookup' | 'none';
  updatedAt?: number;
}

/* ------------------------------------------------------------------ *
 * ROI
 * ------------------------------------------------------------------ */

/**
 * Every ROI input is user-editable and defaults to a figure the customer
 * stated. No pricing is bundled: `costPerGbPerMonth` starts null and the ROI
 * module refuses to compute currency figures until the user supplies it.
 */
export interface RoiAssumptions {
  contractedGbPerDay: number;
  currentGbPerDay: number;
  projectedGbPerDay: number;
  /** Measured reduction to apply, as a percentage. */
  appliedReductionPct: number | null;
  retentionDays: number | null;
  costPerGbPerMonth: number | null;
  currency: string;
  criblCostPerMonth: number | null;
  notes?: string;
}

export const DEFAULT_ROI_ASSUMPTIONS: RoiAssumptions = {
  contractedGbPerDay: 300,
  currentGbPerDay: 500,
  projectedGbPerDay: 700,
  appliedReductionPct: null,
  retentionDays: null,
  costPerGbPerMonth: null,
  currency: 'USD',
  criblCostPerMonth: null,
};

/* ------------------------------------------------------------------ *
 * Data quality
 * ------------------------------------------------------------------ */

export type DataQualitySeverity = 'ok' | 'info' | 'warning' | 'critical';

export interface DataQualityFinding {
  id: string;
  title: string;
  severity: DataQualitySeverity;
  /** Measured count of affected events, or null when not countable. */
  affected: number | null;
  total: number | null;
  detail: string;
  /** The query that detects it, so the finding is reproducible. */
  query?: string;
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

export interface AppSettings {
  demo: {enabled:boolean;dataset:string|null};
  /** Fortinet dataset. Mandated default: `smart_fortigate`. */
  dataset: string;
  searchGroup: string;
  /** Worker groups to read route metrics from. Empty = all. */
  workerGroups: string[];
  originalRoute: string | null;
  optimizedRoute: string | null;
  defaultTimeRange: TimeRange;
  refreshIntervalMs: number | null;
  roi: RoiAssumptions;
  inventory: InventoryMapping | null;
  turnstile: TurnstileSettings;
  /** Mask usernames and client IPs in the UI. */
  redactIdentities: boolean;
  locale: 'en' | 'pt-BR' | 'es';
  aiProvider: AiProviderSettings;
}

export interface TurnstileSettings {
  /** Turnstile telemetry is unconfirmed; the module stays honest until set. */
  enabled: boolean;
  dataset: string | null;
  unitField: string | null;
  eventTypeField: string | null;
  timestampField: string | null;
}

export interface AiProviderSettings {
  /** No provider configured means guided templates only — never a fake LLM. */
  mode: 'guided' | 'provider';
  domain: string | null;
  model: string | null;
}

export const DEFAULT_SETTINGS: AppSettings = {
  demo:{enabled:false,dataset:null},
  dataset: 'telefonica-akamai-waf',
  searchGroup: 'default_search',
  workerGroups: [],
  originalRoute: null,
  optimizedRoute: null,
  defaultTimeRange: DEFAULT_TIME_RANGE,
  refreshIntervalMs: null,
  roi: DEFAULT_ROI_ASSUMPTIONS,
  inventory: null,
  turnstile: {
    enabled: false,
    dataset: null,
    unitField: null,
    eventTypeField: null,
    timestampField: null,
  },
  redactIdentities: false,
  locale: 'pt-BR',
  aiProvider: { mode: 'guided', domain: null, model: null },
};

/* ------------------------------------------------------------------ *
 * Shared aggregate shapes used across modules
 * ------------------------------------------------------------------ */

/** A `count by X` row. */
export interface CountRow {
  key: string;
  count: number;
  /** Optional secondary measure, e.g. bytes. */
  bytes?: number;
}

/** A time-bucketed series point. */
export interface SeriesPoint {
  /** Epoch milliseconds. */
  t: number;
  value: number;
}

export interface NamedSeries {
  name: string;
  points: SeriesPoint[];
}

/** Global filter state shared by every module. */
export interface GlobalFilters {
  importSourceSha256?: string | null;
  timeRange: TimeRange;
  country: string | null;
  region: string | null;
  unitId: string | null;
  devid: string | null;
  /** Free-text filter applied as an escaped KQL predicate. */
  search: string | null;
}

export const EMPTY_FILTERS: GlobalFilters = {
  timeRange: DEFAULT_TIME_RANGE,
  country: null,
  region: null,
  unitId: null,
  devid: null,
  search: null,
};
