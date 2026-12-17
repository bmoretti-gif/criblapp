/**
 * The query-builder calling convention.
 *
 * Every builder in `src/queries/fortinet.ts` follows this shape, so a module
 * can run any query without knowing how it was assembled, and the provenance
 * badge always has the exact query text to show.
 *
 * Owned by the orchestrator: it is the contract between the query library and
 * all 14 feature modules.
 */

import type { GlobalFilters, InventoryMapping, Provenance, TimeRange } from '../types';

/** A ready-to-run query plus everything needed to describe it to the user. */
export interface QuerySpec {
  /** The full KQL text. Rendered verbatim in the query inspector. */
  query: string;
  /** The dataset it reads, needed for the missing-dataset check. */
  dataset: string;
  /** Rows to read back. Aggregated queries need very few. */
  limit?: number;
  /** Human description of what the query measures, for the provenance popover. */
  description?: string;
}

/**
 * What every builder needs: the dataset and the global filter state. Builders
 * apply the global filters themselves so that no module can forget to, which
 * is how two screens end up disagreeing about the same number.
 */
export interface QueryContext {
  dataset: string;
  filters: GlobalFilters;
  /**
   * The unit/firewall inventory, when one has been imported.
   *
   * Required to express a unit- or region-scoped filter, because only the
   * inventory knows which devids carry a given unit's traffic. When it is
   * absent and such a filter is set, `translateFilters` reports the filter as
   * unapplied and the panel must say so — silently widening a unit-scoped
   * panel to the whole estate would make every number on screen wrong.
   */
  inventory?: InventoryMapping | null;
}

/**
 * A spec plus the filters that could not be expressed.
 *
 * Builders that apply global filters return this so the UI can disclose a
 * dropped filter instead of showing a quietly-wrong number.
 */
export interface QuerySpecWithDisclosure extends QuerySpec {
  unappliedFilters?: string[];
}

/** A builder takes the context plus its own params and returns a spec. */
export type QueryBuilder<P = void> = P extends void
  ? (ctx: QueryContext) => QuerySpec
  : (ctx: QueryContext, params: P) => QuerySpec;

/**
 * Builds the `Provenance` record for a query result.
 *
 * Centralized so every panel reports provenance the same way, including the
 * truncation flag — a partial result that claims to be complete is the subtle
 * version of fabricating a number.
 */
export function provenanceFor(
  spec: QuerySpec,
  timeRange: TimeRange,
  result: { rows: unknown[]; truncated: boolean },
  kind: Provenance['kind'] = 'measured',
): Provenance {
  return {
    kind,
    source: 'cribl-search',
    query: spec.query,
    timeRange,
    complete: !result.truncated,
    rowsRead: result.rows.length,
    note: result.truncated
      ? `Partial result: ${result.rows.length} rows displayed. Additional rows, service limits or backend warnings may affect coverage; grouped values are not automatically lower bounds.`
      : undefined,
  };
}
