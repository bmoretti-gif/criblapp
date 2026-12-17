/**
 * Candidate simulation — measured inputs, arithmetic outputs, no fabrication.
 *
 * The one hard problem here is ADDITIVITY. Two candidate predicates can match
 * the same events (the Application Control candidate strictly contains part of
 * the QUIC candidate, for instance), and adding their individual savings would
 * overstate the result. There is no way to reason that away from the
 * definitions alone, so this module MEASURES it: the simulator runs a union
 * query over exactly the selected predicates and compares the union's event
 * count against the sum of the individual counts.
 *
 *   sum(individual) > union  ->  the predicates share events  ->  overlapping
 *   sum(individual) == union ->  disjoint  ->  contributions are additive
 *
 * When the union could not be measured, `overlapping` is `true` with a caveat
 * saying why. Assuming additivity because the check failed is exactly the kind
 * of optimistic default this app exists to avoid.
 */

import type { SimulationResult } from '../../types';
import { avoidedBy, candidateById, type CandidateDefinition, type CandidateMeasurement } from './candidates';
import { SEARCH_BYTES_CAVEAT } from './queries';

/** A per-candidate contribution. Only additive when `additive` is true. */
export interface SimulationContribution {
  id: string;
  label: string;
  action: string;
  matchedEvents: number;
  eventsAvoided: number | null;
  bytesAvoided: number | null;
  sharePct: number;
}

export interface SimulationOutcome extends SimulationResult {
  /** True when the measured union equals the sum of the parts. */
  additive: boolean;
  /** Measured events matching at least one selected candidate. */
  unionEvents: number | null;
  unionBytes: number | null;
  /** Events counted more than once across the selection. */
  doubleCountedEvents: number | null;
  contributions: SimulationContribution[];
}

export interface SimulateArgs {
  selectedIds: string[];
  measurements: Map<string, CandidateMeasurement>;
  baseline: { events: number | null; bytes: number | null };
  /** Measured union over exactly the selected predicates. */
  union: { events: number | null; bytes: number | null };
}

/** Tolerance on the union comparison: counting jitter, not real overlap. */
const UNION_TOLERANCE = 1.001;

export function simulate(args: SimulateArgs): SimulationOutcome {
  const { selectedIds, measurements, baseline, union } = args;
  const caveats: string[] = [SEARCH_BYTES_CAVEAT];

  const parts: Array<{ definition: CandidateDefinition; measurement: CandidateMeasurement }> = [];
  for (const id of selectedIds) {
    const definition = candidateById(id);
    const measurement = measurements.get(id);
    if (!definition || !measurement || measurement.matchedEvents === null) continue;
    parts.push({ definition, measurement });
  }

  const contributions: SimulationContribution[] = parts.map(({ definition, measurement }) => {
    const avoided = avoidedBy(definition, measurement);
    return {
      id: definition.id,
      label: definition.label,
      action: definition.action,
      matchedEvents: measurement.matchedEvents ?? 0,
      eventsAvoided: avoided.events,
      bytesAvoided: avoided.bytes,
      sharePct:
        baseline.events && baseline.events > 0
          ? ((measurement.matchedEvents ?? 0) / baseline.events) * 100
          : 0,
    };
  });

  const summedMatched = contributions.reduce((sum, c) => sum + c.matchedEvents, 0);

  // Overlap detection — measured, not assumed.
  let overlapping: boolean;
  let doubleCountedEvents: number | null = null;
  if (contributions.length <= 1) {
    overlapping = false;
  } else if (union.events === null) {
    overlapping = true;
    caveats.push(
      'The union of the selected candidates could not be measured, so their effects are ' +
        'treated as NOT additive. The figures below are a ranked list, not a total.',
    );
  } else if (summedMatched > union.events * UNION_TOLERANCE) {
    overlapping = true;
    doubleCountedEvents = summedMatched - union.events;
    caveats.push(
      `The selected candidates share ${Math.round(doubleCountedEvents).toLocaleString()} ` +
        'events (measured: the sum of their individual matches exceeds the measured union). ' +
        'Their savings are therefore NOT additive and no combined total is shown.',
    );
  } else {
    overlapping = false;
    doubleCountedEvents = 0;
  }

  const unmeasurable = contributions.filter((c) => c.eventsAvoided === null);
  if (unmeasurable.length) {
    caveats.push(
      `${unmeasurable.length} selected candidate(s) have an action whose effect cannot be ` +
        'measured without knowing which fields are removed, so they contribute no figure.',
    );
  }

  // Only a disjoint selection may be summed. Otherwise the honest statement is
  // the per-candidate ranking and the measured union as an upper bound.
  const selectionComplete = contributions.length === new Set(selectedIds).size;
  if (!selectionComplete) caveats.push('At least one selected candidate lacks a usable measurement; no combined simulation is published.');
  const additive = selectionComplete && !overlapping && contributions.every((c) => c.eventsAvoided !== null);

  const eventsAvoided = additive
    ? contributions.reduce((sum, c) => sum + (c.eventsAvoided ?? 0), 0)
    : null;
  const bytesAvoided = additive && contributions.every(c => c.bytesAvoided !== null)
    ? contributions.reduce((sum, c) => sum + (c.bytesAvoided ?? 0), 0)
    : null;

  const baselineEvents = baseline.events ?? 0;
  const simulatedEvents =
    eventsAvoided === null ? baselineEvents : Math.max(0, baselineEvents - eventsAvoided);
  const simulatedBytes =
    baseline.bytes === null || bytesAvoided === null
      ? null
      : Math.max(0, baseline.bytes - bytesAvoided);

  const reductionPct =
    baseline.bytes && baseline.bytes > 0 && bytesAvoided !== null
      ? (bytesAvoided / baseline.bytes) * 100
      : null;

  if (reductionPct === null) {
    caveats.push(
      'No combined reduction percentage is shown: it would require either a measured ' +
        'baseline byte volume or an additive, fully measurable selection.',
    );
  }

  caveats.push(
    'This is a SIMULATION over measured counts. Nothing here is applied: the app never ' +
      'writes Stream configuration, and activation remains a manual change in Cribl Stream.',
  );

  return {
    candidateIds: contributions.map((c) => c.id),
    baselineEvents,
    baselineBytes: baseline.bytes,
    simulatedEvents,
    simulatedBytes,
    reductionPct,
    overlapping,
    caveats,
    additive,
    unionEvents: union.events,
    unionBytes: union.bytes,
    doubleCountedEvents,
    contributions,
  };
}
