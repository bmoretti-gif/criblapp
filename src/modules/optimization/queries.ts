/**
 * Module-local query builders for the Optimization Advisor.
 *
 * These follow the shared `QuerySpec` convention and use only the verified
 * helpers in `src/queries/kql.ts`, so the Kusto dialect rules (`and`/`or`,
 * `sort by`, no method calls on fields, `tolower(type)`) are honoured by
 * construction rather than by hand.
 *
 * WHY THESE LIVE HERE RATHER THAN IN THE SHARED LIBRARY
 * ----------------------------------------------------
 * The candidate measurement needs three shapes the shared library does not
 * expose: a per-predicate count+bytes, a UNION count+bytes over an arbitrary
 * subset of predicates, and a window baseline. The union is the one that
 * matters: comparing the sum of per-candidate matches against the union of the
 * same predicates is how this module MEASURES whether candidate effects overlap,
 * instead of assuming they are additive and silently double-counting a saving.
 *
 * All three are generic over a predicate, so they belong in the shared library
 * eventually — flagged in the agent summary.
 *
 * MEASUREMENT CAVEAT, repeated wherever these numbers surface:
 * `sum(strlen(_raw))` measures the event as Cribl Search sees it. It is an
 * honest proxy for telemetry volume, but it is NOT Stream route bytes (Metric A)
 * and NOT FortiAnalyzer-licensed bytes (Metric C).
 */

import {
  assertIdentifier,
  buildQuery,
  num,
  translateFilters,
  type Predicate,
} from '../../queries/kql';
import type { QueryContext, QuerySpecWithDisclosure } from '../../queries/types';

/** Label used wherever a Search byte estimate is rendered. */
export const SEARCH_BYTES_LABEL = 'Search-measured bytes (strlen of _raw)';

export const SEARCH_BYTES_CAVEAT =
  'Byte figures here are measured by Cribl Search as strlen(_raw) — the size of the raw ' +
  'event as Search reads it. They are a proxy for telemetry volume and are deliberately ' +
  'NOT mixed with Stream route bytes (Metric A) or FortiAnalyzer-licensed bytes (Metric C).';

/** `summarize` with no `by`: one row of totals for the filtered window. */
const TOTALS_STAGE = 'summarize matched=count(), bytes=sum(strlen(_raw))';

const scoped = (ctx: QueryContext): { predicates: Predicate[]; unapplied: string[] } => {
  const { predicates, unapplied } = translateFilters(ctx.filters, ctx.inventory);
  return { predicates, unapplied };
};

/**
 * Total events and measured raw bytes in the filtered window.
 *
 * This is the simulation baseline. It is read from the same window and the same
 * filters as the candidate measurements so the percentages are commensurable.
 */
export function windowBaseline(ctx: QueryContext): QuerySpecWithDisclosure {
  const { predicates, unapplied } = scoped(ctx);
  return {
    query: buildQuery({ dataset: ctx.dataset, where: predicates, stages: [TOTALS_STAGE] }),
    dataset: ctx.dataset,
    limit: 1,
    description:
      'Events and Search-measured raw bytes in the selected window — the baseline every ' +
      'candidate share is computed against.',
    unappliedFilters: unapplied,
  };
}

/** Events and measured raw bytes matching one candidate predicate. */
export function candidateMatch(
  ctx: QueryContext,
  params: { predicate: Predicate },
): QuerySpecWithDisclosure {
  const { predicates, unapplied } = scoped(ctx);
  return {
    query: buildQuery({
      dataset: ctx.dataset,
      where: [...predicates, params.predicate],
      stages: [TOTALS_STAGE],
    }),
    dataset: ctx.dataset,
    limit: 1,
    description: 'Events matching this optimization candidate in the selected window.',
    unappliedFilters: unapplied,
  };
}

/**
 * Events and bytes matching ANY of the given predicates.
 *
 * The union is what makes overlap measurable: when the sum of the individual
 * matches exceeds the union, the predicates share events and their effects are
 * NOT additive. Without this, a simulation would add two overlapping savings
 * together and overstate the result.
 */
export function candidateUnion(
  ctx: QueryContext,
  params: { predicates: Predicate[] },
): QuerySpecWithDisclosure {
  const { predicates, unapplied } = scoped(ctx);
  // `or` across an empty list returns `true`, which would silently match the
  // whole window; an empty selection has no union and must not be queried.
  const union =
    params.predicates.length === 0
      ? 'false'
      : params.predicates.length === 1
        ? params.predicates[0]
        : params.predicates.map((p) => `(${p})`).join(' or ');
  return {
    query: buildQuery({
      dataset: ctx.dataset,
      // `buildQuery` parenthesizes each predicate before ANDing them, so the
      // union expression cannot bind loosely against a global filter.
      where: [...predicates, union],
      stages: [TOTALS_STAGE],
    }),
    dataset: ctx.dataset,
    limit: 1,
    description:
      'Events matching at least one of the selected candidates — compared against the sum ' +
      'of the individual matches to detect overlap.',
    unappliedFilters: unapplied,
  };
}

/** Top firewall policies by measured raw bytes. */
export function policyVolume(
  ctx: QueryContext,
  params: { limit?: number } = {},
): QuerySpecWithDisclosure {
  return byFieldVolume(ctx, 'policyid', params.limit ?? 15, 'firewall policy');
}

/** Top applications by measured raw bytes. */
export function applicationVolume(
  ctx: QueryContext,
  params: { limit?: number } = {},
): QuerySpecWithDisclosure {
  return byFieldVolume(ctx, 'app', params.limit ?? 15, 'application');
}

function byFieldVolume(
  ctx: QueryContext,
  field: string,
  limit: number,
  label: string,
): QuerySpecWithDisclosure {
  const { predicates, unapplied } = scoped(ctx);
  const f = assertIdentifier(field);
  return {
    query: buildQuery({
      dataset: ctx.dataset,
      where: predicates,
      stages: [
        `summarize count=count(), bytes=sum(strlen(_raw)) by ${f}`,
        'sort by bytes desc',
        `limit ${num(limit)}`,
      ],
    }),
    dataset: ctx.dataset,
    limit,
    description: `Volume contribution by ${label}, measured as events and strlen(_raw) bytes.`,
    unappliedFilters: unapplied,
  };
}

/** Baseline and independent candidate measures in one worker-aggregatable scan.
 * An event may match multiple candidates; union remains a separate measurement. */
export function candidateMeasurements(ctx: QueryContext, definitions: readonly { predicate: Predicate }[]): QuerySpecWithDisclosure {
  const { predicates, unapplied } = scoped(ctx);
  const flags = definitions.map((d, i) => '__sf_match_' + i + '=iff(' + d.predicate + ',1,0)');
  const bytes = definitions.map((_, i) => '__sf_bytes_' + i + '=iff(__sf_match_' + i + '==1,__sf_raw_bytes,0)');
  const sums = definitions.flatMap((_, i) => ['matched_' + i + '=sum(__sf_match_' + i + ')', 'bytes_' + i + '=sum(__sf_bytes_' + i + ')']);
  return {
    dataset: ctx.dataset, limit: 1, unappliedFilters: unapplied,
    description: 'Baseline and independent optimization candidate counts and raw bytes, measured in one scan.',
    query: buildQuery({dataset: ctx.dataset, where: predicates, stages: [
      'extend __sf_raw_bytes=strlen(_raw)' + (flags.length ? ', ' + flags.join(', ') : ''),
      ...(bytes.length ? ['extend ' + bytes.join(', ')] : []),
      'summarize matched=count(), bytes=sum(__sf_raw_bytes)' + (sums.length ? ', ' + sums.join(', ') : ''),
    ]}),
  };
}
