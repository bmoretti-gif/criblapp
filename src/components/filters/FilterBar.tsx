/**
 * The simple filtering toolbar, per the Capra Filtering Pattern.
 *
 * Order is fixed and not negotiable per-module: filter input first, then the
 * "All (n)" reset pill, then one dropdown pill per filterable dimension, then
 * right-aligned contextual actions. Keeping it fixed is what lets an analyst
 * move between fourteen pages without re-learning where the filters are
 * (consistent identification, WCAG 3.2.4).
 *
 * IMMEDIATE FEEDBACK
 * ------------------
 * The text input is uncontrolled-by-debounce on purpose: `onChange` fires on
 * every keystroke and the caller filters synchronously. A debounce here would
 * be exactly the "artificial timer on the input path" apple-design §1 tells us
 * to audit out — the user's typing must move the content, not wait for it. If
 * a caller needs to throttle a *network* round trip it does so behind its own
 * resource hook, where the latency is real rather than invented.
 */

import { BooleanPillter, SelectPillter, Skeleton, TextField } from '@capra/core';
import { FilterOutlined, Reload } from '@capra/icons';
import { IconButton, Tooltip } from '@capra/core';
import { formatNumber } from '../../utils/format';
import type { FilterBarProps } from '../contracts';
import './filters.css';

export function FilterBar({ search, pills, totalCount, onReset, actions }: FilterBarProps) {
  const hasActivePill = (pills ?? []).some((pill) => pill.value !== null);
  const isFiltered = hasActivePill || Boolean(search?.value);

  return (
    <div className="sf-filterbar" role="search">
      {search ? (
        <div className="sf-filterbar__input">
          <TextField
            aria-label={search.placeholder}
            placeholder={search.placeholder}
            value={search.value}
            size="sm"
            leadingSlot={<FilterOutlined size="sm" aria-hidden />}
            onChange={search.onChange}
          />
        </div>
      ) : null}

      <div className="sf-filterbar__pills">
        {/* The "All" pill is both the overview indicator and the reset. It is
            only rendered when it can do something: a count to show, or filters
            to clear. An inert pill would be decoration. */}
        {typeof totalCount === 'number' && onReset ? (
          <BooleanPillter
            label={`All (${formatNumber(totalCount)})`}
            checked={!isFiltered}
            onPress={() => onReset()}
          />
        ) : null}

        {(pills ?? []).map((pill) =>
          pill.loading ? (
            <div className="sf-filterbar__pill-loading" key={pill.label}>
              <Skeleton title={{ width: 96 }} paragraph={false} active round />
            </div>
          ) : (
            <SelectPillter
              key={pill.label}
              label={pill.label}
              options={pill.options.map((option) => ({
                // The count rides in the option label because `SelectOption`
                // carries only `label` and `value` — and a count the user can
                // see before selecting is what makes the pill worth opening.
                label:
                  typeof option.count === 'number'
                    ? `${option.label} (${formatNumber(option.count)})`
                    : option.label,
                value: option.value,
              }))}
              selectedValues={pill.value === null ? [] : [pill.value]}
              onChange={(values) => pill.onChange(values[0] ?? null)}
            />
          ),
        )}
      </div>

      <div className="sf-filterbar__actions">
        {onReset ? (
          <Tooltip title="Clear every filter on this page">
            <IconButton
              icon={Reload}
              aria-label="Reset filters"
              variant="tertiary"
              appearance="neutral"
              size="sm"
              disabled={!isFiltered}
              onClick={() => onReset()}
            />
          </Tooltip>
        ) : null}
        {actions}
      </div>
    </div>
  );
}
