/**
 * The global time control, per the Capra Date/Time Selection pattern.
 *
 * Anatomy, in order along the trailing edge of the page header:
 *   [ 🕐 range display (read-only) ] [ Local ] [ 1h 6h 12h 24h 7d ]
 *
 * Behaviour the pattern mandates and this implements:
 *   - the range display is a READ-ONLY field; the value is never typed in
 *     place, it is set by the quick ranges or the picker;
 *   - a named range shows its name ("24h", "Custom Time"), an explicit range
 *     shows `YYYY-MM-DD HH:mm:ss - YYYY-MM-DD HH:mm:ss`;
 *   - the field grows to its value and ellipsizes rather than wrapping;
 *   - a small default-colour `Tag` carries the active time zone;
 *   - five or fewer quick ranges, shortest to longest, applied IMMEDIATELY and
 *     without opening the picker;
 *   - clicking the display opens a picker anchored below it, whose left rail
 *     lists quick selections grouped by unit with the relative token
 *     right-aligned and `All time` last, selecting applies and closes;
 *   - the right panel opens on the tab matching the current value, and all tab
 *     edits commit through ONE Apply button, disabled until the tab parses;
 *   - the resolved zone is shown at the bottom of the picker.
 *
 * TWO DELIBERATE CHOICES
 * ----------------------
 * 1. The quick ranges are a `ToggleButtonGroup`, not five `Button`s. The
 *    pattern asks for the active range to "render as selected", and
 *    `ToggleButtonGroup` is the only Capra control that can express selection
 *    — five plain Buttons would have to fake it with a variant swap and would
 *    expose no `aria-pressed` to a screen reader.
 * 2. The popover trigger is the trailing `IconButton` inside the read-only
 *    field, because Capra's `Popover` only accepts a Capra button as its
 *    trigger. Clicking the read-only input opens it too (the popover is
 *    controlled), so the whole field is the affordance the pattern describes.
 */

import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import {
  Button,
  IconButton,
  DateRangePickerField,
  Popover,
  Tag,
  Text,
  TextField,
  ToggleButtonGroup,
  type Key,
} from '@capra/core';
import { CaretDown, ClockOutlined } from '@capra/icons';
import { DateRangePickerContext } from 'react-aria-components';
import { QUICK_RANGES, type TimeRange } from '../../types';
import { formatTimestamp, resolveCriblTime } from '../../utils/format';
import type { TimeScopeProps } from '../contracts';
import './filters.css';

/* ------------------------------------------------------------------ *
 * Rail — quick selections grouped by unit
 * ------------------------------------------------------------------ */

interface RailOption {
  label: string;
  /** The relative token, right-aligned on the row. */
  token: string;
  earliest: string | number;
}

const RAIL_GROUPS: Array<{ label: string; options: RailOption[] }> = [
  {
    label: 'Seconds',
    options: [
      { label: 'Last 30 seconds', token: '-30s', earliest: '-30s' },
      { label: 'Last 60 seconds', token: '-60s', earliest: '-60s' },
    ],
  },
  {
    label: 'Minutes',
    options: [
      { label: 'Last 5 minutes', token: '-5m', earliest: '-5m' },
      { label: 'Last 15 minutes', token: '-15m', earliest: '-15m' },
      { label: 'Last 30 minutes', token: '-30m', earliest: '-30m' },
    ],
  },
  {
    label: 'Hours',
    options: [
      { label: 'Last 1 hour', token: '-1h', earliest: '-1h' },
      { label: 'Last 4 hours', token: '-4h', earliest: '-4h' },
      { label: 'Last 6 hours', token: '-6h', earliest: '-6h' },
      { label: 'Last 12 hours', token: '-12h', earliest: '-12h' },
    ],
  },
  {
    label: 'Days',
    options: [
      { label: 'Last 24 hours', token: '-24h', earliest: '-24h' },
      { label: 'Last 2 days', token: '-2d', earliest: '-2d' },
      { label: 'Last 7 days', token: '-7d', earliest: '-7d' },
      { label: 'Last 30 days', token: '-30d', earliest: '-30d' },
    ],
  },
];

/**
 * "All time" is epoch-to-now. Using 0 rather than an invented `-5y` keeps the
 * claim honest: the query really does start at the beginning of time, and the
 * dataset decides where the data actually starts.
 */
const ALL_TIME: RailOption = { label: 'All time', token: '0', earliest: 0 };

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

const isRelative = (value: string | number): boolean =>
  typeof value === 'string' && (value === 'now' || /^-\d+(ms|s|m|h|d|w)$/.test(value));

/** The display string the pattern specifies. */
function rangeLabel(range: TimeRange): string {
  if (range.label) return range.label;
  const earliest = resolveCriblTime(range.earliest);
  const latest = resolveCriblTime(range.latest);
  if (earliest === null || latest === null) {
    // An unresolvable bound is reported, never silently replaced with "now".
    return `${String(range.earliest)} - ${String(range.latest)}`;
  }
  return `${formatTimestamp(earliest, range.timezone)} - ${formatTimestamp(latest, range.timezone)}`;
}

/** `America/Sao_Paulo (-03)` — short name above, IANA zone and offset below. */
function resolvedZone(timezone: 'Local' | 'UTC'): { short: string; detail: string } {
  if (timezone === 'UTC') return { short: 'UTC', detail: 'Etc/UTC (+00:00)' };
  const formatter = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' });
  const zone = formatter.resolvedOptions().timeZone;
  const short =
    formatter.formatToParts(new Date()).find((part) => part.type === 'timeZoneName')?.value ?? 'Local';
  const offsetMinutes = -new Date().getTimezoneOffset();
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const offset = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return { short, detail: `${zone} (${offset})` };
}

/**
 * `DateValue` is a union (CalendarDate | CalendarDateTime | ZonedDateTime)
 * whose `toDate` overloads differ, so calling it on the union is a type error.
 * `@internationalized/date` is a transitive dependency of `@capra/core`, not a
 * declared dependency of this app, so we narrow structurally to the one method
 * we need instead of importing the library.
 */
type HasToDate = { toDate: (timeZone?: string) => Date };

type DateRangeValue = Parameters<
  NonNullable<ComponentProps<typeof DateRangePickerField>['onChange']>
>[0];

function toEpochMs(value: unknown, timezone: 'Local' | 'UTC'): number | null {
  if (!value || typeof value !== 'object' || !('toDate' in value)) return null;
  const zone = timezone === 'UTC' ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    const date = (value as HasToDate).toDate(zone);
    return Number.isFinite(date.getTime()) ? date.getTime() : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * Component
 * ------------------------------------------------------------------ */

export function TimeScope({ value, onChange }: TimeScopeProps) {
  const [open, setOpen] = useState(false);

  // Which tab the picker opens on: Relative when the current value is
  // expressed as offsets, Date Range when it is absolute.
  const absolute = !isRelative(value.earliest);
  const [tab, setTab] = useState<'relative' | 'absolute'>(absolute ? 'absolute' : 'relative');

  // Draft state for the Relative tab. Seeded from the live value each time the
  // picker opens, so an abandoned edit never leaks into the next session.
  const [draftEarliest, setDraftEarliest] = useState(String(value.earliest));
  const [draftLatest, setDraftLatest] = useState(String(value.latest));
  const [draftAbsolute, setDraftAbsolute] = useState<DateRangeValue>(null);

  useEffect(() => {
    if (!open) return;
    setDraftEarliest(String(value.earliest));
    setDraftLatest(String(value.latest));
    setDraftAbsolute(null);
    setTab(isRelative(value.earliest) ? 'relative' : 'absolute');
  }, [open, value.earliest, value.latest]);

  const label = rangeLabel(value);
  const zone = useMemo(() => resolvedZone(value.timezone), [value.timezone]);

  const activeQuick = QUICK_RANGES.find(
    (quick) => quick.earliest === value.earliest && value.latest === 'now',
  );

  /** Relative tab validity: both bounds must parse and span a positive window. */
  const relativeError = useMemo(() => {
    const start = resolveCriblTime(draftEarliest);
    const end = resolveCriblTime(draftLatest);
    if (start === null) return 'Earliest is not a time expression.';
    if (end === null) return 'Latest is not a time expression.';
    if (end <= start) return 'Latest must be after earliest.';
    return null;
  }, [draftEarliest, draftLatest]);

  const absoluteBounds = useMemo(() => {
    if (!draftAbsolute) return null;
    const start = toEpochMs(draftAbsolute.start, value.timezone);
    const end = toEpochMs(draftAbsolute.end, value.timezone);
    if (start === null || end === null || end <= start) return null;
    return { start, end };
  }, [draftAbsolute, value.timezone]);

  const canApply = tab === 'relative' ? relativeError === null : absoluteBounds !== null;

  const applyQuick = (earliest: string, quickLabel: string) => {
    onChange({ earliest, latest: 'now', label: quickLabel, timezone: value.timezone });
  };

  const applyRail = (option: RailOption) => {
    onChange({
      earliest: option.earliest,
      latest: 'now',
      label: option.label === 'All time' ? 'All time' : option.token.replace('-', ''),
      timezone: value.timezone,
    });
    setOpen(false);
  };

  const applyDraft = () => {
    if (tab === 'relative') {
      if (relativeError !== null) return;
      // A hand-entered relative pair that happens to match a quick range keeps
      // that range's short label, so the display does not read "Custom Time"
      // for what is really "24h".
      const matching = QUICK_RANGES.find(
        (quick) => quick.earliest === draftEarliest && draftLatest === 'now',
      );
      onChange({
        earliest: draftEarliest,
        latest: draftLatest,
        label: matching?.label ?? 'Custom Time',
        timezone: value.timezone,
      });
    } else if (absoluteBounds) {
      onChange({
        earliest: absoluteBounds.start,
        latest: absoluteBounds.end,
        // No label: an explicit range renders as its two timestamps.
        timezone: value.timezone,
      });
    }
    setOpen(false);
  };

  /** Time zone is a display concern, so it applies immediately rather than
   *  waiting for Apply — and it travels with the range so a restored or
   *  shared range reproduces the same window. */
  const applyTimezone = (next: 'Local' | 'UTC') => {
    if (next === value.timezone) return;
    onChange({ ...value, timezone: next });
  };

  const picker = (
    <div className="sf-picker">
      <div className="sf-picker__rail">
        {[...RAIL_GROUPS, { label: 'All time', options: [ALL_TIME] }].map((group) => (
          <div className="sf-picker__rail-group" key={group.label}>
            <div className="sf-picker__rail-label sf-track-micro">
              <Text variant="body-xs-semibold">{group.label}</Text>
            </div>
            {group.options.map((option) => {
              const selected = option.earliest === value.earliest && value.latest === 'now';
              return (
                <button
                  type="button"
                  key={option.token}
                  className="sf-picker__rail-row"
                  aria-pressed={selected}
                  onClick={() => applyRail(option)}
                >
                  <span className="sf-truncate sf-type-body">{option.label}</span>
                  <span className="sf-picker__rail-token">{option.token}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <div className="sf-picker__panel">
        <ToggleButtonGroup
          aria-label="Time range mode"
          size="sm"
          disallowEmptySelection
          selectedKeys={new Set<Key>([tab])}
          onSelectionChange={(keys) => {
            const next = [...keys][0];
            if (next === 'relative' || next === 'absolute') setTab(next);
          }}
          items={[
            { key: 'relative', text: 'Relative' },
            { key: 'absolute', text: 'Date Range' },
          ]}
        />

        {tab === 'relative' ? (
          <div className="sf-picker__fields">
            <TextField
              label="Earliest"
              value={draftEarliest}
              onChange={setDraftEarliest}
              helperText="Offset or snap, e.g. -24h or 1h@h"
              appearance={resolveCriblTime(draftEarliest) === null ? 'danger' : 'default'}
            />
            <TextField
              label="Latest"
              value={draftLatest}
              onChange={setDraftLatest}
              helperText="now, or an offset"
              appearance={resolveCriblTime(draftLatest) === null ? 'danger' : 'default'}
            />
          </div>
        ) : (
          <DateRangePickerContext.Provider value={{hourCycle:24}}>
          <DateRangePickerField
            label="From / To"
            granularity="second"
            shouldCloseOnSelect={false}
            value={draftAbsolute}
            onChange={setDraftAbsolute}
            helperText={
              draftAbsolute && !absoluteBounds
                ? 'The end must be after the start.'
                : `24-hour time. Interpreted in ${zone.detail}.`
            }
            isInvalid={Boolean(draftAbsolute) && !absoluteBounds}
          />
          </DateRangePickerContext.Provider>
        )}

        <div className="sf-picker__footer">
          <div className="sf-picker__zone">
            <Text variant="body-sm-semibold">{zone.short}</Text>
            <Text variant="body-xs-normal" color="subtle">
              {zone.detail}
            </Text>
          </div>
          <div className="sf-row-sm">
            <ToggleButtonGroup
              aria-label="Time zone"
              size="sm"
              disallowEmptySelection
              selectedKeys={new Set<Key>([value.timezone])}
              onSelectionChange={(keys) => {
                const next = [...keys][0];
                if (next === 'Local' || next === 'UTC') applyTimezone(next);
              }}
              items={[
                { key: 'Local', text: 'Local' },
                { key: 'UTC', text: 'UTC' },
              ]}
            />
            <Button variant="primary" size="sm" disabled={!canApply} onClick={applyDraft}>
              Apply
            </Button>
          </div>
        </div>

        {relativeError && tab === 'relative' ? (
          <Text variant="body-sm-normal" color="attention" role="status">
            {relativeError}
          </Text>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="sf-timescope">
      <div className="sf-timescope__display">
        <Popover
          isOpen={open}
          onOpenChange={setOpen}
          placement="bottomRight"
          removeContentPadding={false}
          content={picker}
        >
          <div className="sf-timescope__field">
            <TextField
              aria-label="Active time range"
              value={label}
              readOnly
              size="sm"
              leadingSlot={<ClockOutlined size="sm" aria-hidden />}
              trailingSlot={
                <IconButton
                  icon={CaretDown}
                  aria-label="Open time range picker"
                  variant="tertiary"
                  appearance="neutral"
                  size="xs"
                />
              }
              /* Clicking anywhere in the read-only field opens the picker, so
                 the whole display is the affordance even though the Capra
                 Popover has to be triggered by the button inside it. */
              onClick={() => setOpen(true)}
            />
          </div>
        </Popover>
        <Tag size="sm">{value.timezone}</Tag>
      </div>

      <div className="sf-timescope__quick">
        <ToggleButtonGroup
          aria-label="Quick time ranges"
          size="md"
          selectedKeys={activeQuick ? new Set<Key>([activeQuick.label]) : new Set<Key>()}
          onSelectionChange={(keys) => {
            const next = [...keys][0];
            const quick = QUICK_RANGES.find((option) => option.label === next);
            // Selecting a quick range applies immediately and must NOT open
            // the picker.
            if (quick) applyQuick(quick.earliest, quick.label);
          }}
          items={QUICK_RANGES.map((quick) => ({ key: quick.label, text: quick.label }))}
        />
      </div>
    </div>
  );
}
