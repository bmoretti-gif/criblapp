/**
 * Inventory tables: units, devices, and the devices the inventory does not know.
 *
 * The unmapped panel is not an error state — it is a first-class result. On a
 * real estate some concentrators will be missing from the inventory CSV, and
 * the only honest thing to do is count their events, name them, and let the
 * analyst act on them. Folding them into "other" or dropping them is how a
 * dashboard quietly under-reports an entire region.
 */

import type { ReactNode } from 'react';
import {
  DataTable,
  EmptyPanel,
  ExportButton,
  PanelState,
  ProvenanceBadge,
} from '../../components';
import type { DataTableColumn } from '../../components/contracts';
import type { Resource } from '../../types';
import { formatBytes, formatNumber, toCsv, UNKNOWN } from '../../utils/format';
import type { Attribution, DeviceSummary, UnitSummary } from './inventory-view';

/* ------------------------------------------------------------------ *
 * Devices
 * ------------------------------------------------------------------ */

export interface DevicePanelProps {
  attribution: Resource<Attribution>;
  selectedDevid: string | null;
  onSelectDevice: (devid: string) => void;
  onRetry?: () => void;
}

const deviceColumns = (): Array<DataTableColumn<DeviceSummary>> => [
  {
    key: 'device',
    header: 'Firewall / concentrator',
    render: (row) => row.devname ?? row.devid,
    sort: (a, b) => (a.devname ?? a.devid).localeCompare(b.devname ?? b.devid),
  },
  {
    key: 'units',
    header: 'Units served',
    render: (row) =>
      row.unitIds.length === 0
        ? 'Unmapped'
        : row.unitIds.length === 1
          ? row.unitNames[0]
          : `${row.unitIds.length} units`,
    sort: (a, b) => a.unitIds.length - b.unitIds.length,
  },
  {
    key: 'interfaces',
    header: 'Interfaces',
    render: (row) => (row.interfaces.length ? row.interfaces.join(', ') : UNKNOWN),
    sort: (a, b) => a.interfaces.length - b.interfaces.length,
  },
  {
    key: 'events',
    header: 'Events',
    numeric: true,
    align: 'end',
    render: (row) => formatNumber(row.events),
    sort: (a, b) => a.events - b.events,
  },
  {
    key: 'bytes',
    header: 'Raw bytes',
    numeric: true,
    align: 'end',
    render: (row) => formatBytes(row.bytes),
    sort: (a, b) => (a.bytes ?? 0) - (b.bytes ?? 0),
  },
];

const deviceCsv = (devices: DeviceSummary[]): string =>
  toCsv(
    ['devid', 'devname', 'unit_ids', 'unit_names', 'interfaces', 'events', 'raw_bytes', 'unmapped'],
    devices.map((device) => [
      device.devid,
      device.devname ?? '',
      device.unitIds.join('|'),
      device.unitNames.join('|'),
      device.interfaces.join('|'),
      device.events,
      device.bytes ?? '',
      device.unmapped ? 'yes' : 'no',
    ]),
  );

export function DeviceInventoryPanel({
  attribution,
  selectedDevid,
  onSelectDevice,
  onRetry,
}: DevicePanelProps): ReactNode {
  return (
    <PanelState
      resource={attribution}
      skeletonHeight={320}
      onRetry={onRetry}
      emptyMessage="No firewall reported an event in the selected window."
      emptyHint="Widen the time range, or clear the device filter."
    >
      {(data, provenance) => (
        <>
          <ExportButton
            label="Export devices (CSV)"
            filename="smartfit-devices.csv"
            getContent={() => deviceCsv(data.devices)}
          />
          <DataTable
            ariaLabel="Firewalls and concentrators observed in the selected window"
            rows={data.devices}
            columns={deviceColumns()}
            rowKey={(row) => row.devid}
            pageSize={15}
            dense
            onRowClick={(row) => onSelectDevice(row.devid)}
            selectedRowKey={selectedDevid}
            filterPlaceholder="Filter firewalls"
            filterFields={[
              (row) => row.devid,
              (row) => row.devname,
              (row) => row.unitNames.join(' '),
              (row) => row.interfaces.join(' '),
            ]}
            emptyMessage="No firewalls matched the filter."
          />
          <ProvenanceBadge
            provenance={provenance}
            caveats={[
              'A firewall can carry traffic for many units, so "units served" is a count of inventory matches, not an assumption of one gym per device.',
            ]}
          />
        </>
      )}
    </PanelState>
  );
}

/* ------------------------------------------------------------------ *
 * Unmapped devices
 * ------------------------------------------------------------------ */

const unmappedColumns = (): Array<DataTableColumn<DeviceSummary>> => [
  { key: 'devid', header: 'Device id', render: (row) => row.devid },
  { key: 'devname', header: 'Device name', render: (row) => row.devname ?? UNKNOWN },
  {
    key: 'interfaces',
    header: 'Source interfaces seen',
    render: (row) => (row.interfaces.length ? row.interfaces.join(', ') : UNKNOWN),
  },
  {
    key: 'events',
    header: 'Events',
    numeric: true,
    align: 'end',
    render: (row) => formatNumber(row.events),
    sort: (a, b) => a.events - b.events,
  },
];

export function UnmappedDevicesPanel({
  attribution,
  selectedDevid,
  onSelectDevice,
  onRetry,
}: DevicePanelProps): ReactNode {
  return (
    <PanelState
      resource={attribution}
      skeletonHeight={280}
      onRetry={onRetry}
      emptyMessage="No device activity to reconcile."
    >
      {(data, provenance) => {
        if (data.unmappedDevices.length === 0) {
          return (
            <EmptyPanel
              message="Every device that reported in this window matched the inventory."
              hint="Unmapped devices appear here with their event counts so no telemetry is left unattributed."
            />
          );
        }
        const unattributedShare =
          data.attributedEvents + data.unattributedEvents > 0
            ? (data.unattributedEvents / (data.attributedEvents + data.unattributedEvents)) * 100
            : null;
        return (
          <>
            <DataTable
              ariaLabel="Devices observed in telemetry with no matching inventory row"
              rows={data.unmappedDevices}
              columns={unmappedColumns()}
              rowKey={(row) => row.devid}
              pageSize={10}
              dense
              onRowClick={(row) => onSelectDevice(row.devid)}
              selectedRowKey={selectedDevid}
              emptyMessage="No unmapped devices."
            />
            <ExportButton
              label="Export unmapped (CSV)"
              filename="smartfit-unmapped-devices.csv"
              getContent={() => deviceCsv(data.unmappedDevices)}
            />
            <ProvenanceBadge
              provenance={provenance}
              caveats={[
                unattributedShare === null
                  ? 'No events could be attributed to a unit in this window.'
                  : `${formatNumber(data.unattributedEvents)} events (${unattributedShare.toFixed(1)}% of the window) could not be attributed to a unit.`,
                'These devices are deliberately absent from the map. Placing them would require inventing a coordinate.',
              ]}
            />
          </>
        );
      }}
    </PanelState>
  );
}

/* ------------------------------------------------------------------ *
 * Unit roll-up
 * ------------------------------------------------------------------ */

export interface UnitRollupPanelProps {
  attribution: Resource<Attribution>;
  selectedUnitId: string | null;
  onSelectUnit: (unitId: string) => void;
  onRetry?: () => void;
}

const unitColumns = (): Array<DataTableColumn<UnitSummary>> => [
  {
    key: 'unit',
    header: 'Unit',
    render: (row) => row.unitName ?? row.unitId,
    sort: (a, b) => (a.unitName ?? a.unitId).localeCompare(b.unitName ?? b.unitId),
  },
  {
    key: 'where',
    header: 'Location',
    render: (row) => [row.city, row.state, row.country].filter(Boolean).join(', ') || UNKNOWN,
  },
  {
    key: 'devices',
    header: 'Firewalls',
    render: (row) => row.devids.join(', '),
  },
  {
    key: 'events',
    header: 'Events',
    numeric: true,
    align: 'end',
    render: (row) => formatNumber(row.events),
    sort: (a, b) => a.events - b.events,
  },
  {
    key: 'bytes',
    header: 'Raw bytes',
    numeric: true,
    align: 'end',
    render: (row) => formatBytes(row.bytes),
    sort: (a, b) => (a.bytes ?? 0) - (b.bytes ?? 0),
  },
];

export function UnitRollupPanel({
  attribution,
  selectedUnitId,
  onSelectUnit,
  onRetry,
}: UnitRollupPanelProps): ReactNode {
  return (
    <PanelState
      resource={attribution}
      skeletonHeight={320}
      onRetry={onRetry}
      emptyMessage="No unit could be resolved from this window's telemetry."
      emptyHint="Unit attribution needs an imported inventory that maps (device, interface) pairs to units."
    >
      {(data, provenance) =>
        data.units.length === 0 ? (
          <EmptyPanel
            message="No events could be attributed to a unit."
            hint="Import a unit inventory in Settings so that (device, interface) pairs resolve to gym units. Until then, use the country view and the device table."
          />
        ) : (
          <>
            <DataTable
              ariaLabel="Gym units with event volume attributed through firewall interface"
              rows={data.units}
              columns={unitColumns()}
              rowKey={(row) => row.unitId}
              pageSize={15}
              dense
              onRowClick={(row) => onSelectUnit(row.unitId)}
              selectedRowKey={selectedUnitId}
              filterPlaceholder="Filter units"
              filterFields={[
                (row) => row.unitId,
                (row) => row.unitName,
                (row) => row.city,
                (row) => row.state,
              ]}
              emptyMessage="No units matched the filter."
            />
            <ProvenanceBadge
              provenance={provenance}
              caveats={[
                'Volume is attributed per (device, interface) pair via the inventory. Events on an interface the inventory does not cover stay in the unmapped total.',
              ]}
            />
          </>
        )
      }
    </PanelState>
  );
}
