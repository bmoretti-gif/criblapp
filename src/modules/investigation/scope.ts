/**
 * The investigation scope: what the analyst asked for, and the predicate it
 * becomes.
 *
 * Kept separate from the UI so the Assistant module can reuse the same
 * predicate assembly, and so the translation from "what the analyst typed" to
 * "what the query matches" is one testable function rather than scattered JSX.
 *
 * INJECTION BOUNDARY. `term` is raw user text. It reaches a query ONLY through
 * `predicateForTerm`, which quotes and escapes it. Nothing here concatenates
 * the term into KQL.
 */

import {
  CATEGORY_PREDICATES,
  and,
  inferTermKind,
  predicateForTerm,
  type CategoryKey,
  type InvestigationTermKind,
  type Predicate,
} from '../../queries/kql';
import {
  actionScopePredicate,
  fieldForKind,
  presetById,
  type ActionScope,
} from './presets';
import type { GlobalFilters } from '../../types';

export interface InvestigationScope {
  term: string;
  /** The field family the term is matched against. */
  kind: InvestigationTermKind;
  /** True when the analyst overrode the inference. */
  kindOverridden: boolean;
  category: CategoryKey | 'all';
  actionScope: ActionScope;
  presetId: string | null;
  /** Device carried in from another module, applied on top of the term. */
  devid: string | null;
}

export const EMPTY_SCOPE: InvestigationScope = {
  term: '',
  kind: 'free-text',
  kindOverridden: false,
  category: 'all',
  actionScope: 'all',
  presetId: null,
  devid: null,
};

/** A cross-module firewall/raw-search selection is an explicit investigation scope. */
export function inheritGlobalScope(scope: InvestigationScope, filters: GlobalFilters): InvestigationScope {
  return {...scope,devid:scope.devid??filters.devid,term:scope.term||filters.search||''};
}

/** Re-infers the field unless the analyst pinned it. */
export function withTerm(scope: InvestigationScope, term: string): InvestigationScope {
  return {
    ...scope,
    term,
    kind: scope.kindOverridden ? scope.kind : inferTermKind(term),
  };
}

export interface ScopeTranslation {
  /** Null when the scope is too empty to be worth running. */
  predicate: Predicate | null;
  /** One line per clause, shown so the analyst can audit the search. */
  clauses: string[];
  /** True when the term was interpreted rather than taken literally. */
  inferred: boolean;
  inferredField: string;
}

/**
 * Assembles the predicate.
 *
 * A scope with no term and no narrowing is NOT turned into "match everything":
 * it returns `null`, the page shows guidance, and no query runs. An
 * investigation page that silently queries the whole estate on load teaches the
 * analyst to ignore it.
 */
export function translateScope(scope: InvestigationScope): ScopeTranslation {
  const term = scope.term.trim();
  const preset = presetById(scope.presetId);
  const clauses: string[] = [];

  const termPredicate = term ? predicateForTerm(scope.kind, term) : null;
  if (termPredicate) {
    clauses.push(`"${term}" matched against ${fieldForKind(scope.kind)}`);
  }

  const presetPredicate = preset?.extra ?? null;
  if (preset) clauses.push(`${preset.label}: ${preset.scope}`);

  const categoryPredicate =
    scope.category === 'all' ? null : CATEGORY_PREDICATES[scope.category];
  if (categoryPredicate) clauses.push(`category restricted to ${scope.category}`);

  const effectiveActionScope = scope.actionScope === 'all' ? (preset?.actionScope ?? 'all') : scope.actionScope;
  const actionPredicate = actionScopePredicate(effectiveActionScope);
  if (actionPredicate) clauses.push(`action restricted to ${effectiveActionScope} flows`);

  const devicePredicate = scope.devid ? predicateForTerm('device', scope.devid) : null;
  if (devicePredicate) clauses.push(`firewall ${scope.devid}`);

  const parts = [termPredicate, presetPredicate, categoryPredicate, actionPredicate, devicePredicate].filter(
    (part): part is Predicate => Boolean(part),
  );

  if (parts.length === 0) {
    return { predicate: null, clauses, inferred: false, inferredField: fieldForKind(scope.kind) };
  }

  return {
    predicate: and(...parts),
    clauses,
    inferred: Boolean(term) && !scope.kindOverridden,
    inferredField: fieldForKind(scope.kind),
  };
}

/** A short label for exports and headings. */
export function scopeLabel(scope: InvestigationScope): string {
  const preset = presetById(scope.presetId);
  const parts = [scope.term.trim() || undefined, preset?.label, scope.devid ?? undefined].filter(
    Boolean,
  );
  return parts.length ? parts.join(' · ') : 'Unscoped';
}
