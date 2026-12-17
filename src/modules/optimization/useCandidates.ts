import { searchRefreshInterval } from '../../services/search-time';
/**
 * Measuring the candidate catalogue.
 *
 * One `useResource` runs a single aggregate for the baseline and every candidate,
 * instead of a hook per candidate, for two reasons: hooks must not be called
 * in a variable-length loop, and a single resource lets a per-candidate failure
 * be reported as a failure of that candidate rather than of the whole panel.
 *
 * A candidate whose query failed is kept in the result set with
 * `matchedEvents: null` and an error string. It is NOT rendered as 0 matches —
 * "this pattern does not occur here" and "we could not look" are different
 * claims and the panel shows the difference.
 */

import { useMemo } from 'react';
import { useFilters, useSettings } from '../../app/providers';
import { useResource, type UseResourceResult } from '../../hooks/useResource';
import { provenanceFor, type QueryContext, type QuerySpec } from '../../queries/types';
import { invalidateCache } from '../../services/api';
import { assertDatasetUsable, runSearch } from '../../services/cribl-search';
import type { OptimizationCandidate, Provenance } from '../../types';
import {
  CANDIDATE_DEFINITIONS,
  toCandidate,
  type CandidateMeasurement,
} from './candidates';
import { useQueryContext, readNumber, type SearchRow } from './query-bridge';
import { candidateMeasurements, candidateUnion } from './queries';

const MATCHED_ALIASES = ['matched', 'count', 'events'];
const BYTES_ALIASES = ['bytes', 'totalBytes'];

export interface CandidateMeasurementSet {
  baseline: { events: number | null; bytes: number | null };
  measurements: Map<string, CandidateMeasurement>;
  /** Candidates with a usable measurement, biggest measured volume first. */
  candidates: OptimizationCandidate[];
  /** Candidates whose measurement failed, surfaced rather than dropped. */
  failures: Array<{ id: string; label: string; message: string }>;
  baselineSpec: QuerySpec;
  unappliedFilters: string[];
}

const readTotals = (rows: SearchRow[]): { events: number | null; bytes: number | null } => {
  const row = rows[0];
  if (!row) return { events: null, bytes: null };
  return {
    events: readNumber(row, MATCHED_ALIASES),
    bytes: readNumber(row, BYTES_ALIASES),
  };
};

export function useCandidateMeasurements(): UseResourceResult<CandidateMeasurementSet> {
  const ctx = useQueryContext();
  const { filters, refreshNonce } = useFilters();
  const { settings } = useSettings();

  return useResource<CandidateMeasurementSet>(
    async (signal) => {
      const baselineSpec = candidateMeasurements(ctx, CANDIDATE_DEFINITIONS);
      await assertDatasetUsable(baselineSpec.dataset, signal);

      const run = async (spec: QuerySpec) =>
        runSearch<SearchRow>({
          query: spec.query,
          dataset: spec.dataset,
          earliest: filters.timeRange.earliest,
          latest: filters.timeRange.latest,
          timezone: filters.timeRange.timezone,
          limit: 5,
          signal,
        });

      // The baseline is a precondition: without it no share percentage means
      // anything, so its failure fails the panel.
      const baselineResult = await run(baselineSpec);
      const baseline = readTotals(baselineResult.rows);

      const measurements = new Map<string, CandidateMeasurement>();
      const failures: CandidateMeasurementSet['failures'] = [];
      const row = baselineResult.rows[0] ?? {};
      CANDIDATE_DEFINITIONS.forEach((definition, index) => {
        const events = readNumber(row, ['matched_' + index]);
        const bytes = readNumber(row, ['bytes_' + index]);
        const error = events === null || bytes === null || baselineResult.truncated
          ? 'Candidate measurement is incomplete.' : undefined;
        measurements.set(definition.id, {
          id: definition.id, matchedEvents: error ? null : events,
          matchedBytes: error ? null : bytes, query: baselineSpec.query, error,
        });
        if (error) failures.push({id: definition.id, label: definition.label, message: error});
      });

      const candidates = CANDIDATE_DEFINITIONS.map((definition) => {
        const measurement = measurements.get(definition.id);
        return measurement ? toCandidate(definition, measurement, baseline.events) : null;
      })
        .filter((candidate): candidate is OptimizationCandidate => candidate !== null)
        .sort((a, b) => (b.estimatedBytes ?? b.matchedEvents) - (a.estimatedBytes ?? a.matchedEvents));

      const provenance: Provenance = provenanceFor(
        baselineSpec,
        filters.timeRange,
        baselineResult,
        'measured',
      );

      return {
        data: {
          baseline,
          measurements,
          candidates,
          failures,
          baselineSpec,
          unappliedFilters: baselineSpec.unappliedFilters ?? [],
        },
        provenance,
      };
    },
    [ctx.dataset, ctx.inventory, filters, refreshNonce],
    {
      onReload: () => invalidateCache('search:'),
      refreshIntervalMs: searchRefreshInterval(filters.timeRange.earliest, filters.timeRange.latest, settings.refreshIntervalMs),
      isEmpty: (data) => (data as CandidateMeasurementSet).candidates.length === 0,
    },
  );
}

/**
 * The measured union of exactly the selected candidates.
 *
 * Deliberately keyed to the selection: the union of all candidates says nothing
 * about whether the two the user picked overlap, and guessing would be the one
 * thing the simulator must not do.
 */
export function useCandidateUnion(selectedIds: string[]): UseResourceResult<{
  events: number | null;
  bytes: number | null;
  spec: QuerySpec | null;
}> {
  const ctx = useQueryContext();
  const { filters, refreshNonce } = useFilters();
  const key = [...selectedIds].sort().join(',');

  const predicates = useMemo(
    () =>
      CANDIDATE_DEFINITIONS.filter((d) => selectedIds.includes(d.id)).map((d) => d.predicate),
    [selectedIds],
  );

  return useResource<{ events: number | null; bytes: number | null; spec: QuerySpec | null }>(
    async (signal) => {
      if (predicates.length < 2) {
        // A single candidate cannot overlap itself; no query is needed and none
        // is issued.
        return { data: { events: null, bytes: null, spec: null } };
      }
      const spec = candidateUnion(ctx, { predicates });
      await assertDatasetUsable(spec.dataset, signal);
      const result = await runSearch<SearchRow>({
        query: spec.query,
        dataset: spec.dataset,
        earliest: filters.timeRange.earliest,
        latest: filters.timeRange.latest,
        timezone: filters.timeRange.timezone,
        limit: 5,
        signal,
      });
      const totals = readTotals(result.rows);
      return {
        data: { events: totals.events, bytes: totals.bytes, spec },
        provenance: provenanceFor(spec, filters.timeRange, result, 'measured'),
      };
    },
    [key, ctx.dataset, ctx.inventory, filters, refreshNonce],
    { isEmpty: () => false },
  );
}

/** The query context, re-exported so panels can build evidence specs. */
export type { QueryContext };
