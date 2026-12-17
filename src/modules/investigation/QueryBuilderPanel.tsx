/**
 * The query builder.
 *
 * Design intent: the analyst types what they know and the app works out which
 * field that is — but it SAYS which field it chose and lets them pin a
 * different one. Silent field inference is convenient right up to the moment it
 * is wrong, and then it produces a confident empty result.
 *
 * The term is debounced rather than committed on every keystroke, because each
 * commit starts real search jobs. "Run now" is there for when the analyst does
 * not want to wait for the debounce.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FilterBar, InsightBanner, QueryInspector } from '../../components';
import { useFilters } from '../../app/providers';
import { searchDeepLink } from '../../queries/kql';
import type { CategoryKey, InvestigationTermKind } from '../../queries/kql';
import type { QuerySpecWithDisclosure } from '../../queries/types';
import { CATEGORY_SCOPES, GUIDED_INVESTIGATIONS, TERM_KINDS, presetById } from './presets';
import type { ActionScope } from './presets';
import { translateScope, withTerm, type InvestigationScope } from './scope';

const COMMIT_DELAY_MS = 600;

const ACTION_SCOPES: Array<{ label: string; value: ActionScope }> = [
  { label: 'Any action', value: 'all' },
  { label: 'Denied / reset only', value: 'denied' },
  { label: 'Allowed only', value: 'allowed' },
];

export interface QueryBuilderPanelProps {
  scope: InvestigationScope;
  onChange: (next: InvestigationScope) => void;
  /** The spec the evidence panels are running, for inspection and deep links. */
  spec: QuerySpecWithDisclosure | null;
  /** Export actions supplied by the page. */
  actions?: ReactNode;
}

export default function QueryBuilderPanel({
  scope,
  onChange,
  spec,
  actions,
}: QueryBuilderPanelProps): ReactNode {
  const { filters } = useFilters();
  const [draft, setDraft] = useState(scope.term);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep the input in step when the page changes the scope (a preset, or a
  // device carried in from another module).
  useEffect(() => {
    setDraft(scope.term);
  }, [scope.term]);

  useEffect(() => {
    if (draft === scope.term) return;
    timer.current = setTimeout(() => onChange(withTerm(scope, draft)), COMMIT_DELAY_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [draft, scope, onChange]);

  const commitNow = () => {
    if (timer.current) clearTimeout(timer.current);
    onChange(withTerm(scope, draft));
  };

  const preset = presetById(scope.presetId);
  const translation = translateScope({ ...scope, term: draft });

  return (
    <>
      <FilterBar
        search={{
          value: draft,
          onChange: setDraft,
          placeholder: preset?.termHint ?? 'IP, username, firewall, policy id, session id, hostname or URL',
        }}
        pills={[
          {
            label: 'Guided investigation',
            value: scope.presetId,
            options: GUIDED_INVESTIGATIONS.map((item) => ({ label: item.label, value: item.id })),
            onChange: (value) => {
              const next = presetById(value);
              onChange({
                ...scope,
                presetId: value,
                // A preset that implies a field pins it, and says so below.
                kind: next?.termKind ?? scope.kind,
                kindOverridden: Boolean(next?.termKind) || scope.kindOverridden,
                actionScope: next?.actionScope ?? scope.actionScope,
              });
            },
          },
          {
            label: 'Field',
            value: scope.kindOverridden ? scope.kind : null,
            options: TERM_KINDS.map((entry) => ({
              label: `${entry.label} (${entry.field})`,
              value: entry.value,
            })),
            onChange: (value) =>
              onChange(
                value === null
                  ? withTerm({ ...scope, kindOverridden: false }, draft)
                  : { ...scope, kind: value as InvestigationTermKind, kindOverridden: true },
              ),
          },
          {
            label: 'Category',
            value: scope.category === 'all' ? null : scope.category,
            options: CATEGORY_SCOPES.filter((entry) => entry.value !== 'all').map((entry) => ({
              label: entry.label,
              value: entry.value,
            })),
            onChange: (value) =>
              onChange({ ...scope, category: (value as CategoryKey | null) ?? 'all' }),
          },
          {
            label: 'Action',
            value: scope.actionScope === 'all' ? null : scope.actionScope,
            options: ACTION_SCOPES.filter((entry) => entry.value !== 'all'),
            onChange: (value) =>
              onChange({ ...scope, actionScope: (value as ActionScope | null) ?? 'all' }),
          },
        ]}
        onReset={() =>
          onChange({
            term: '',
            kind: 'free-text',
            kindOverridden: false,
            category: 'all',
            actionScope: 'all',
            presetId: null,
            devid: null,
          })
        }
        actions={actions}
      />

      {draft.trim() !== '' && translation.inferred && (
        <InsightBanner
          intent="info"
          title={`Interpreted as ${scope.kind}`}
          description={`"${draft.trim()}" is being matched against ${translation.inferredField}. If that is not what you meant, pin a different field with the Field filter.`}
          action={{ label: 'Run now', onClick: commitNow }}
        />
      )}

      {draft.trim() !== '' && draft !== scope.term && (
        <InsightBanner
          intent="neutral"
          title="Term not applied yet"
          description="The panels below still show the previous search. They refresh shortly after you stop typing."
          action={{ label: 'Run now', onClick: commitNow }}
        />
      )}

      {scope.kind === 'cidr' && (
        <InsightBanner
          intent="warning"
          title="Subnet matching is prefix-based"
          description="Subnet scoping matches on the leading octets of the address, so it is exact only on /8, /16 and /24 boundaries. A /20 will include more addresses than the mask implies."
        />
      )}

      {preset && (
        <InsightBanner
          intent="neutral"
          title={preset.question}
          description={`Scope: ${preset.scope} You can widen or change any part of it above — the preset only prefills the builder.`}
        />
      )}

      {translation.predicate === null ? (
        <InsightBanner
          intent="info"
          title="Nothing to search yet"
          description="Enter a term, or pick a guided investigation. The page deliberately does not query the whole estate on load — an unscoped investigation returns noise, not evidence."
        />
      ) : (
        <QueryInspector
          title="Investigation scope"
          query={spec?.query ?? translation.predicate}
          timeRange={filters.timeRange}
          deepLink={
            spec
              ? searchDeepLink(spec.query, filters.timeRange.earliest, filters.timeRange.latest)
              : undefined
          }
        />
      )}
    </>
  );
}
