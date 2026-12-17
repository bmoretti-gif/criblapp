/**
 * Queries local to the Investigation Center.
 *
 * The shared library covers `investigationEvents`, `relatedSessions` and
 * `eventTimeline`. These three add the aggregations the evidence summary needs
 * and should be promoted to `src/queries/fortinet.ts` if another module wants
 * them.
 *
 * Everything below takes a pre-built `Predicate`. The analyst's text never
 * reaches a query except through `predicateForTerm`/`quote`, so a term of
 * `" | export to s3 …` ends up as a literal string comparison.
 *
 * Deliberately NOT used: `dcount()`. Distinct-count function names vary across
 * Cribl Search versions, and a query that 400s is worse than deriving a
 * labelled lower bound from a bounded `summarize … by`. The UI says the
 * cardinalities are lower bounds.
 */

import { buildQuery, num, translateFilters, type Predicate } from '../../queries/kql';
import type { QueryContext, QuerySpecWithDisclosure } from '../../queries/types';

interface ScopedParams {
  predicate: Predicate;
  limit?: number;
}

const scoped = (
  ctx: QueryContext,
  predicate: Predicate,
  stages: string[],
  limit: number,
  description: string,
): QuerySpecWithDisclosure => {
  const { predicates, unapplied } = translateFilters(ctx.filters, ctx.inventory);
  return {
    query: buildQuery({ dataset: ctx.dataset, where: [predicate, ...predicates], stages }),
    dataset: ctx.dataset,
    limit,
    description,
    unappliedFilters: unapplied,
  };
};

/**
 * The Source -> Firewall -> Policy -> Destination relationship, aggregated.
 *
 * Aggregating server-side rather than deriving the flow from a capped sample of
 * raw events matters: the busiest flow and the first 500 events are not the
 * same thing, and a diagram built from the latter would mis-rank the paths.
 */
export function investigationFlow(ctx: QueryContext, params: ScopedParams): QuerySpecWithDisclosure {
  const limit = params.limit ?? 200;
  return scoped(
    ctx,
    params.predicate,
    [
      'summarize count=count(), bytes=sum(strlen(_raw)) by srcip, devname, policyid, dstip',
      'sort by count desc',
      `limit ${num(limit)}`,
    ],
    limit,
    'Source, firewall, policy and destination combinations matching the investigation scope.',
  );
}

/** Allowed vs denied composition of the matched events. */
export function actionBreakdown(ctx: QueryContext, params: ScopedParams): QuerySpecWithDisclosure {
  return scoped(
    ctx,
    params.predicate,
    ['summarize count=count() by action', 'sort by count desc', 'limit 25'],
    25,
    'Firewall actions recorded for the events matching the investigation scope.',
  );
}

/** Which Fortinet log families the matched events come from. */
export function categoryBreakdown(ctx: QueryContext, params: ScopedParams): QuerySpecWithDisclosure {
  return scoped(
    ctx,
    params.predicate,
    ['summarize count=count() by type, subtype', 'sort by count desc', 'limit 25'],
    25,
    'Fortinet log type and subtype composition of the investigation scope.',
  );
}
