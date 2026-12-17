/**
 * Unit & Firewall Explorer.
 *
 * ARCHITECTURE FACT THIS PAGE IS BUILT AROUND
 * -------------------------------------------
 * A Fortinet concentrator processes events for MANY gym units. One firewall is
 * not one gym. So:
 *
 *   - every unit figure is attributed through `(devid, srcintf)` via
 *     `resolveUnit`, never by device alone;
 *   - devices with no inventory row get their own panel with a count, and are
 *     passed to the map as `unmappedCount` instead of being plotted;
 *   - with no inventory loaded at all, the page falls back to country-level
 *     aggregation and says so.
 *
 * No coordinate is ever invented, defaulted or interpolated from a city name.
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@capra/core';
import {
  Cell,
  FilterBar,
  Grid,
  InsightBanner,
  MetricRow,
  ModulePage,
} from '../../components';
import { useFilters, useSettings } from '../../app/providers';
import * as fortinet from '../../queries/fortinet';
import type { CountRow } from '../../types';
import { formatCompact, formatNumber } from '../../utils/format';
import DatasetGate from '../investigation/DatasetGate';
import { DonutPanel, KpiPanel, RankingPanel, TimeSeriesPanel } from '../investigation/panels';
import {
  asNumber,
  callSpec,
  countRows,
  measureOf,
  pick,
  useDatasetPreflight,
  useFilterDisclosure,
  useSpecResource,
  type Row,
  type SpecResourceResult,
} from '../investigation/search-runner';
import DeviceDetailDrawer from './DeviceDetailDrawer';
import {
  DeviceInventoryPanel,
  UnitRollupPanel,
  UnmappedDevicesPanel,
} from './DeviceInventoryPanel';
import { AttributedUnitsCard, UnmappedDevicesCard } from './UnitKpis';
import UnitMapPanel from './UnitMapPanel';
import {
  attribute,
  regionsFrom,
  type Attribution,
  type InterfaceVolume,
  type RegionBreakdown,
} from './inventory-view';
import { actionSplit, deviceInterfaceVolume, unitKpis } from './queries';

const toInterfaceVolume = (row: Row): InterfaceVolume | null => {
  const count = measureOf(row, 'count', ['devid', 'devname', 'srcintf']);
  if (count === null) return null;
  return {
    devid: pick(row, 'devid'),
    devname: pick(row, 'devname'),
    srcintf: pick(row, 'srcintf'),
    count,
    bytes: asNumber(row.bytes) ?? undefined,
  };
};

export default function UnitExplorerPage(): ReactNode {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const { filters, setFilter, reset, hasActiveFilters } = useFilters();
  const preflight = useDatasetPreflight();
  const unapplied = useFilterDisclosure();
  const ready = preflight.resource.status === 'success';

  const [selectedDevid, setSelectedDevid] = useState<string | null>(null);

  const inventory = settings.inventory;
  const hasInventory = Boolean(inventory && inventory.units.length > 0);

  /* ---------------- data ---------------- */

  const attribution = useSpecResource<Attribution>(
    (ctx) => deviceInterfaceVolume(ctx, { limit: 2000 }),
    (rows) => {
      const volumes = rows
        .map(toInterfaceVolume)
        .filter((volume): volume is InterfaceVolume => volume !== null);
      return attribute(volumes, inventory, filters.unitId);
    },
    {
      enabled: ready,
      deps: [inventory, filters.unitId],
      isEmpty: (data) => data.devices.length === 0,
    },
  );

  const regions = useSpecResource<RegionBreakdown>(
    (ctx) => callSpec(fortinet.topSourceCountries, ctx, { limit: 60 }),
    (rows) => regionsFrom(countRows(rows, 'srccountry', { fallbackKeys: ['country'] })),
    {
      enabled: ready,
      isEmpty: (data) => data.regions.length === 0 && data.nonGeographic.length === 0,
    },
  );

  /* ---------------- filter options ---------------- */

  const countryOptions = useMemo(() => {
    const rows: CountRow[] = regions.resource.data?.regions.map((region) => ({
      key: region.name,
      count: region.value,
    })) ?? [];
    return rows.map((row) => ({ label: row.key, value: row.key, count: row.count }));
  }, [regions.resource.data]);

  const unitOptions = useMemo(
    () =>
      (attribution.resource.data?.units ?? []).map((unit) => ({
        label: unit.unitName ?? unit.unitId,
        value: unit.unitId,
        count: unit.events,
      })),
    [attribution.resource.data],
  );

  const deviceOptions = useMemo(
    () =>
      (attribution.resource.data?.devices ?? []).map((device) => ({
        label: device.devname ?? device.devid,
        value: device.devid,
        count: device.events,
      })),
    [attribution.resource.data],
  );

  const selectedDevice = useMemo(
    () => attribution.resource.data?.devices.find((device) => device.devid === selectedDevid) ?? null,
    [attribution.resource.data, selectedDevid],
  );

  /* ---------------- cross-module drill-downs ---------------- */

  // Set the global filter first, then navigate, so the destination module opens
  // already scoped to what the user clicked.
  const goScoped = useCallback(
    (path: string, devid?: string) => {
      if (devid) setFilter('devid', devid);
      navigate(path);
    },
    [navigate, setFilter],
  );

  const unitCount = attribution.resource.data?.units.length ?? 0;

  return (
    <ModulePage
      title="Unit & Firewall Explorer"
      description="Which gym units and firewalls are generating telemetry, where they are, and what their traffic looks like."
    >
      <Grid>
        <Cell span={12}>
          <FilterBar
            search={{
              value: filters.search ?? '',
              onChange: (value) => setFilter('search', value || null),
              placeholder: 'Filter raw events (substring)',
            }}
            pills={[
              {
                label: 'Country',
                value: filters.country,
                options: countryOptions,
                onChange: (value) => setFilter('country', value),
                loading: regions.resource.status === 'loading',
              },
              {
                label: 'Unit',
                value: filters.unitId,
                options: unitOptions,
                onChange: (value) => setFilter('unitId', value),
                loading: attribution.resource.status === 'loading',
              },
              {
                label: 'Firewall',
                value: filters.devid,
                options: deviceOptions,
                onChange: (value) => setFilter('devid', value),
                loading: attribution.resource.status === 'loading',
              },
            ]}
            totalCount={unitCount || undefined}
            onReset={hasActiveFilters ? reset : undefined}
          />
        </Cell>

        <DatasetGate preflight={preflight.resource} onRetry={preflight.reload}>
          {unapplied.length > 0 && (
            <Cell span={12}>
              <InsightBanner
                intent="warning"
                title="Some filters could not be applied"
                description={unapplied.join(' ')}
                action={{ label: 'Open Settings', to: '/settings' }}
              />
            </Cell>
          )}

          <Cell span={12}>
            <MetricRow columns={4}>
              <KpiPanel
                label="Fortinet events"
                build={unitKpis}
                measureField="total"
                enabled={ready}
                emptyMessage="No events in the selected window."
                emptyHint="The dataset resolved, so this is a genuine zero for these filters."
                format={formatCompact}
                caption="measured over the selected window"
              />
              <KpiPanel
                label="Reporting firewalls"
                build={unitKpis}
                measureField="devices"
                enabled={ready}
                emptyMessage="No firewall reported an event."
                format={formatNumber}
                caption="distinct devid values"
              />
              <AttributedUnitsCardSlot attribution={attribution} />
              <UnmappedDevicesCardSlot attribution={attribution} />
            </MetricRow>
          </Cell>

          {!hasInventory && (
            <Cell span={12}>
              <div className="sf-row" style={{ flexWrap: 'wrap' }} role="status">
                <span className="sf-muted">Country-level view: no unit inventory is loaded. Import inventory to locate gym units.</span>
                <Button size="sm" onClick={() => navigate('/settings')}>Import inventory</Button>
              </div>
            </Cell>
          )}

          <Cell span={8}>
            <UnitMapSlot
              attribution={attribution}
              regions={regions}
              hasInventory={hasInventory}
              selectedUnitId={filters.unitId}
              onSelectUnit={(unitId) => setFilter('unitId', unitId)}
              onSelectCountry={(country) => setFilter('country', country)}
              onShowUnmapped={() => setSelectedDevid(attribution.resource.data?.unmappedDevices[0]?.devid ?? null)}
            />
          </Cell>

          <Cell span={4}>
            <DonutPanel
              keyField="action"
              ariaLabel="Traffic events by firewall action"
              centerLabel="Traffic events"
              height={420}
              enabled={ready}
              emptyMessage="No traffic-type events in the selected window."
              emptyHint="Auth, wireless and VPN events carry no action field; only traffic logs do."
              build={actionSplit}
              onSliceClick={(action) => setFilter('search', action)}
              caveats={[
                'Actions are reported verbatim by FortiOS. "accept" and "close" are allowed flows; "deny", "block", "drop" and "reset" are denials.',
              ]}
            />
          </Cell>

          <Cell span={6}>
            <UnitRollupPanel
              attribution={attribution.resource}
              selectedUnitId={filters.unitId}
              onSelectUnit={(unitId) => setFilter('unitId', unitId)}
              onRetry={attribution.reload}
            />
          </Cell>

          <Cell span={6}>
            <DeviceInventoryPanel
              attribution={attribution.resource}
              selectedDevid={selectedDevid}
              onSelectDevice={setSelectedDevid}
              onRetry={attribution.reload}
            />
          </Cell>

          <Cell span={6}>
            <UnmappedDevicesPanel
              attribution={attribution.resource}
              selectedDevid={selectedDevid}
              onSelectDevice={setSelectedDevid}
              onRetry={attribution.reload}
            />
          </Cell>

          <Cell span={6}>
            <RankingPanel
              keyField="policyid"
              fallbackKeys={['policyname']}
              ariaLabel="Top firewall policies by event volume"
              enabled={ready}
              maxRows={10}
              emptyMessage="No policy-tagged events in the selected window."
              build={(ctx) => callSpec(fortinet.topPolicies, ctx, { limit: 15 })}
              onRowClick={(policy) => {
                setFilter('search', policy);
                navigate('/investigate');
              }}
            />
          </Cell>

          <Cell span={6}>
            <RankingPanel
              keyField="dstip"
              fallbackKeys={['hostname', 'dstcountry']}
              ariaLabel="Top destinations by event volume"
              enabled={ready}
              maxRows={10}
              withBytes
              emptyMessage="No destination-bearing events in the selected window."
              build={(ctx) => callSpec(fortinet.topDestinations, ctx, { limit: 15 })}
            />
          </Cell>

          <Cell span={6}>
            <RankingPanel
              keyField="devid"
              ariaLabel="QUIC activity by firewall"
              enabled={ready}
              maxRows={10}
              emptyMessage="No QUIC events in the selected window."
              emptyHint="QUIC is identified from the application and service fields; a quiet result means those fields did not match, not that UDP/443 is absent."
              build={(ctx) => callSpec(fortinet.quicActivity, ctx, { limit: 15, by: 'devid' })}
              caveats={[
                'QUIC is a high-volume, low-security-value pattern and a common optimization candidate. This panel counts it; it does not change any routing.',
              ]}
            />
          </Cell>

          <Cell span={6}>
            <RankingPanel
              keyField="devid"
              ariaLabel="Authentication events by firewall"
              enabled={ready}
              maxRows={10}
              emptyMessage="No authentication events in the selected window."
              build={(ctx) => callSpec(fortinet.authEvents, ctx, { limit: 15, by: 'devid' })}
              onRowClick={(device) => goScoped('/identity', device)}
            />
          </Cell>

          <Cell span={12}>
            <TimeSeriesPanel
              ariaLabel="Network event volume over time"
              variant="area"
              seriesName="Events"
              enabled={ready}
              emptyMessage="No events to chart in the selected window."
              height={300}
              yAxisLabel="Events"
              build={(ctx, span) => callSpec(fortinet.eventsOverTime, ctx, { span })}
              showQuery
            />
          </Cell>
        </DatasetGate>
      </Grid>

      <DeviceDetailDrawer
        device={selectedDevice}
        onClose={() => setSelectedDevid(null)}
        onInvestigate={(devid) => goScoped('/investigate', devid)}
        onOpenWifi={(devid) => goScoped('/wifi', devid)}
        onOpenVpn={(devid) => goScoped('/vpn', devid)}
      />
    </ModulePage>
  );
}

/* ------------------------------------------------------------------ *
 * Slots
 *
 * Thin wrappers that keep the JSX above readable and pass the resource (not the
 * hook result) down, so sub-panels stay dumb and testable.
 * ------------------------------------------------------------------ */

function AttributedUnitsCardSlot({ attribution }: { attribution: SpecResourceResult<Attribution> }): ReactNode {
  return <AttributedUnitsCard attribution={attribution.resource} onRetry={attribution.reload} />;
}

function UnmappedDevicesCardSlot({ attribution }: { attribution: SpecResourceResult<Attribution> }): ReactNode {
  return <UnmappedDevicesCard attribution={attribution.resource} onRetry={attribution.reload} />;
}

interface UnitMapSlotProps {
  attribution: SpecResourceResult<Attribution>;
  regions: SpecResourceResult<RegionBreakdown>;
  hasInventory: boolean;
  selectedUnitId: string | null;
  onSelectUnit: (unitId: string) => void;
  onSelectCountry: (country: string) => void;
  onShowUnmapped: () => void;
}

function UnitMapSlot({ attribution, regions, ...rest }: UnitMapSlotProps): ReactNode {
  return (
    <UnitMapPanel
      attribution={attribution.resource}
      regions={regions.resource}
      onRetry={() => { attribution.reload(); regions.reload(); }}
      {...rest}
    />
  );
}
