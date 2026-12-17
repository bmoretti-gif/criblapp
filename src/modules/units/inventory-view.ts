/**
 * Turning per-interface telemetry into units, devices and map markers.
 *
 * THE RULE THIS FILE ENFORCES
 * ---------------------------
 * A firewall/concentrator processes events for MANY gym units. So:
 *
 *   - Volume is attributed to a unit only through `(devid, srcintf)`, via
 *     `resolveUnit`. Never by device alone.
 *   - A device with no inventory row is NOT given a unit, a country or a
 *     coordinate. It goes to the unmapped list with its event count, so the
 *     gap is visible and countable instead of being absorbed into a map.
 *   - A marker is emitted only when the imported inventory supplies latitude
 *     AND longitude. There is no default, no city-centroid guess, no fallback.
 */

import { resolveUnit } from '../../adapters/inventory';
import type { MapMarker, MapRegion } from '../../components/contracts';
import type { CountRow, InventoryMapping, UnitRecord, UnitRef } from '../../types';

/** One row of `count by devid, devname, srcintf`. */
export interface InterfaceVolume {
  devid?: string;
  devname?: string;
  srcintf?: string;
  count: number;
  bytes?: number;
}

export interface DeviceSummary {
  devid: string;
  devname?: string;
  /** Units this device carries traffic for, per the inventory. May be many. */
  unitIds: string[];
  unitNames: string[];
  interfaces: string[];
  events: number;
  bytes: number | null;
  unmapped: boolean;
}

export interface UnitSummary extends UnitRef {
  latitude?: number;
  longitude?: number;
  events: number;
  bytes: number | null;
  /** Devices observed carrying this unit's traffic in the selected window. */
  devids: string[];
  interfaces: string[];
}

export interface Attribution {
  units: UnitSummary[];
  devices: DeviceSummary[];
  unmappedDevices: DeviceSummary[];
  /** Events the inventory could tie to a unit. */
  attributedEvents: number;
  /** Events from devices or interfaces with no inventory row. */
  unattributedEvents: number;
  /** Markers for units that have real coordinates. */
  markers: MapMarker[];
  /** Units present in the inventory but with no coordinates. */
  unitsWithoutCoordinates: number;
}

type ResolveUnitFn = (
  devid: string | undefined,
  srcintf: string | undefined,
  inventory: InventoryMapping | null,
) => UnitRef | undefined;

/** Contracted as `(devid, srcintf, inventory)`; cast while the adapter lands. */
const resolve = resolveUnit as unknown as ResolveUnitFn;

const addBytes = (current: number | null, extra: number | undefined): number | null => {
  if (extra === undefined) return current;
  return (current ?? 0) + extra;
};

const unitRecord = (inventory: InventoryMapping | null, unitId: string): UnitRecord | undefined =>
  inventory?.units.find((unit) => unit.unitId === unitId);

/**
 * Attributes observed volume to units and devices.
 *
 * `unitFilter` applies the global unit filter here rather than in KQL, because
 * the unit is a property of the inventory and not of the event.
 */
export function attribute(
  volumes: InterfaceVolume[],
  inventory: InventoryMapping | null,
  unitFilter?: string | null,
): Attribution {
  const devices = new Map<string, DeviceSummary>();
  const units = new Map<string, UnitSummary>();
  let attributedEvents = 0;
  let unattributedEvents = 0;

  for (const volume of volumes) {
    const devid = volume.devid ?? volume.devname;
    if (!devid) {
      // No device identifier at all: countable, but not placeable. The Data
      // Quality module reports these; here they only move the unattributed
      // total so the page's percentages stay truthful.
      unattributedEvents += volume.count;
      continue;
    }

    const ref = resolve(volume.devid, volume.srcintf, inventory);
    if (unitFilter && ref?.unitId !== unitFilter) continue;

    const device =
      devices.get(devid) ??
      ({
        devid,
        devname: volume.devname,
        unitIds: [],
        unitNames: [],
        interfaces: [],
        events: 0,
        bytes: null,
        unmapped: true,
      } satisfies DeviceSummary);

    device.devname ??= volume.devname;
    device.events += volume.count;
    device.bytes = addBytes(device.bytes, volume.bytes);
    if (volume.srcintf && !device.interfaces.includes(volume.srcintf)) {
      device.interfaces.push(volume.srcintf);
    }

    if (ref) {
      device.unmapped = false;
      if (!device.unitIds.includes(ref.unitId)) {
        device.unitIds.push(ref.unitId);
        device.unitNames.push(ref.unitName ?? ref.unitId);
      }
      attributedEvents += volume.count;

      const record = unitRecord(inventory, ref.unitId);
      const unit =
        units.get(ref.unitId) ??
        ({
          unitId: ref.unitId,
          unitName: ref.unitName ?? record?.unitName,
          city: ref.city ?? record?.city,
          state: ref.state ?? record?.state,
          country: ref.country ?? record?.country,
          latitude: record?.latitude,
          longitude: record?.longitude,
          events: 0,
          bytes: null,
          devids: [],
          interfaces: [],
        } satisfies UnitSummary);
      unit.events += volume.count;
      unit.bytes = addBytes(unit.bytes, volume.bytes);
      if (!unit.devids.includes(devid)) unit.devids.push(devid);
      if (volume.srcintf && !unit.interfaces.includes(volume.srcintf)) {
        unit.interfaces.push(volume.srcintf);
      }
      units.set(ref.unitId, unit);
    } else {
      unattributedEvents += volume.count;
    }

    devices.set(devid, device);
  }

  const deviceList = [...devices.values()].sort((a, b) => b.events - a.events);
  const unitList = [...units.values()].sort((a, b) => b.events - a.events);

  const markers: MapMarker[] = [];
  let unitsWithoutCoordinates = 0;
  for (const unit of unitList) {
    if (typeof unit.latitude !== 'number' || typeof unit.longitude !== 'number') {
      unitsWithoutCoordinates += 1;
      continue;
    }
    markers.push({
      id: unit.unitId,
      label: unit.unitName ?? unit.unitId,
      latitude: unit.latitude,
      longitude: unit.longitude,
      value: unit.events,
      sublabel: [unit.city, unit.state ?? unit.country].filter(Boolean).join(', ') || undefined,
      intent: unit.events === 0 ? 'neutral' : 'info',
    });
  }

  return {
    units: unitList,
    devices: deviceList,
    unmappedDevices: deviceList.filter((device) => device.unmapped),
    attributedEvents,
    unattributedEvents,
    markers,
    unitsWithoutCoordinates,
  };
}

/* ------------------------------------------------------------------ *
 * Country-level fallback
 * ------------------------------------------------------------------ */

/**
 * Values Fortinet puts in `srccountry`/`dstcountry` that are not countries.
 *
 * `Reserved` is what a FortiGate reports for RFC1918 space, which is most of a
 * gym's client traffic. Shading a map region called "Reserved" would be
 * meaningless, so these are split out and reported as a count instead.
 */
const NON_GEOGRAPHIC = new Set(['reserved', 'private', 'unknown', 'n/a', 'none', '—']);

export interface RegionBreakdown {
  regions: MapRegion[];
  /** Rows whose country value is not a real country, kept for disclosure. */
  nonGeographic: CountRow[];
}

export function regionsFrom(rows: CountRow[]): RegionBreakdown {
  const regions: MapRegion[] = [];
  const nonGeographic: CountRow[] = [];
  for (const row of rows) {
    if (NON_GEOGRAPHIC.has(row.key.trim().toLowerCase())) {
      nonGeographic.push(row);
      continue;
    }
    regions.push({ name: row.key, value: row.count });
  }
  return { regions, nonGeographic };
}
