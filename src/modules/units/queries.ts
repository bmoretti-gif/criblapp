/**
 * Queries local to the Unit & Firewall Explorer.
 *
 * Both queries here group by a field pair the shared library does not cover.
 *
 * Why `(devid, srcintf)` matters. A Fortinet concentrator carries traffic for
 * many gym units, so `count by devid` cannot be attributed to a unit — that is
 * the mistake this module exists to avoid. `resolveUnit(devid, srcintf,
 * inventory)` needs the interface as well as the device to name a unit, so the
 * aggregation has to carry both. Promote to `src/queries/fortinet.ts` as
 * `deviceInterfaceVolume` if another module needs unit attribution.
 *
 * Dialect note: Cribl Search is a Kusto dialect. Everything below goes through
 * `src/queries/kql.ts` — `sort by … desc`, `and`/`or`, `tolower(type)`.
 */

import { buildQuery, num, translateFilters } from '../../queries/kql';
import type { QueryContext, QuerySpecWithDisclosure } from '../../queries/types';

/**
 * Event count and measured raw bytes per firewall interface.
 *
 * `strlen(_raw)` is the event size as Cribl Search reads it — an honest proxy
 * for telemetry volume, not a licensing figure.
 */
export function deviceInterfaceVolume(
  ctx: QueryContext,
  params: { limit?: number } = {},
): QuerySpecWithDisclosure {
  const limit = params.limit ?? 500;
  const { predicates, unapplied } = translateFilters(ctx.filters, ctx.inventory);
  return {
    query: buildQuery({
      dataset: ctx.dataset,
      where: predicates,
      stages: [
        'summarize count=count(), bytes=sum(strlen(_raw)) by devid, devname, srcintf',
        'sort by count desc',
        `limit ${num(limit)}`,
      ],
    }),
    dataset: ctx.dataset,
    limit,
    description:
      'Event count and measured raw bytes per firewall interface. The interface is what ties a concentrator to a specific gym unit.',
    unappliedFilters: unapplied,
  };
}

/**
 * Allowed vs denied split in a single pass, so both halves always cover the
 * same population of events. Two separate queries could be answered from
 * different cache entries and then disagree.
 */
export function actionSplit(ctx: QueryContext): QuerySpecWithDisclosure {
  const { predicates, unapplied } = translateFilters(ctx.filters, ctx.inventory);
  return {
    query: buildQuery({
      dataset: ctx.dataset,
      // `type` casing varies in live Fortinet data, hence `tolower`.
      where: [...predicates, 'tolower(type)=="traffic"'],
      stages: ['summarize count=count() by action', 'sort by count desc', 'limit 20'],
    }),
    dataset: ctx.dataset,
    limit: 20,
    description: 'Traffic events grouped by the firewall action that was taken.',
    unappliedFilters: unapplied,
  };
}

/** The two estate KPIs share one scan; neither requires raw-byte measurement. */
export function unitKpis(ctx: QueryContext): QuerySpecWithDisclosure {
  const {predicates, unapplied}=translateFilters(ctx.filters,ctx.inventory);
  return {
    dataset:ctx.dataset, limit:1, unappliedFilters:unapplied,
    query:buildQuery({dataset:ctx.dataset,where:predicates,stages:['summarize total=count(), devices=dcount(devid)']}),
    description:'Event total and distinct reporting firewall identifiers in the selected scope.',
  };
}
