/**
 * Unit / firewall inventory — the device-to-gym mapping.
 *
 * THE RULE THIS FILE EXISTS TO ENFORCE
 * ------------------------------------
 * A firewall is NOT a gym. Smart Fit's real estate includes concentrators and
 * regional POPs (`SF-POP-SP2-FW01` in the live sample) that carry traffic for
 * many units at once, and single-unit firewalls named after the unit
 * (`BRDFCASS4FRW01`). Any code that assumes one device = one unit will silently
 * attribute a whole region's traffic to one gym, so the relation modelled here
 * is many-to-many in both directions and `resolveUnit` refuses to pick a
 * favourite when the answer is genuinely ambiguous.
 *
 * THE OTHER RULE: NO INVENTED COORDINATES
 * ---------------------------------------
 * A `UnitRecord` with no usable latitude/longitude keeps both `undefined`. It
 * never gets `(0, 0)` — that is a point in the Gulf of Guinea, and a map marker
 * there for a São Paulo gym is a fabricated location that looks like real data.
 * A missing coordinate is reported as "not mappable", never as a place.
 *
 * Device names *look* like they encode geography (`BR`/`MX`/`PE`/`SCL` prefixes,
 * then a city code). They are deliberately NOT parsed: a naming convention is a
 * convention, not a data source, and one renamed firewall would move a gym to
 * another country with no warning. Location comes from the imported inventory
 * or it does not come at all.
 */

import type { DeviceRecord, InventoryMapping, UnitRecord, UnitRef } from '../types';
import { toCsv } from '../utils/format';
import { isAbsentToken, toCoordinates, toNum, toStr } from '../utils/validation';

/* ------------------------------------------------------------------ *
 * CSV reading
 * ------------------------------------------------------------------ */

/** The canonical column names. Any subset may be present, in any order. */
export const INVENTORY_COLUMNS = [
  'devid',
  'devname',
  'srcintf',
  'subnet',
  'tunnel',
  'unit_id',
  'unit_name',
  'city',
  'state',
  'country',
  'latitude',
  'longitude',
] as const;

export type InventoryColumn = (typeof INVENTORY_COLUMNS)[number];

/**
 * Header aliases.
 *
 * Covers the spellings a real export arrives with: spaces and hyphens instead
 * of underscores (handled by normalization before this lookup), the pt-BR
 * headers a Brazilian operations team actually exports from their CMDB, and the
 * short coordinate forms. Unknown headers are not an error — they are kept out
 * of the mapping and reported once, because an inventory file with an extra
 * `notes` column should still import.
 */
const HEADER_ALIASES: Record<string, InventoryColumn> = {
  devid: 'devid',
  device_id: 'devid',
  deviceid: 'devid',
  serial: 'devid',
  serial_number: 'devid',
  sn: 'devid',

  devname: 'devname',
  device: 'devname',
  device_name: 'devname',
  firewall: 'devname',
  hostname: 'devname',

  srcintf: 'srcintf',
  interface: 'srcintf',
  intf: 'srcintf',
  vlan: 'srcintf',

  subnet: 'subnet',
  cidr: 'subnet',
  network: 'subnet',

  tunnel: 'tunnel',
  vpntunnel: 'tunnel',
  vpn_tunnel: 'tunnel',

  unit_id: 'unit_id',
  unitid: 'unit_id',
  unit: 'unit_id',
  site_id: 'unit_id',
  loja: 'unit_id',
  codigo_unidade: 'unit_id',

  unit_name: 'unit_name',
  unitname: 'unit_name',
  site_name: 'unit_name',
  name: 'unit_name',
  unidade: 'unit_name',
  nome_unidade: 'unit_name',

  city: 'city',
  cidade: 'city',

  state: 'state',
  uf: 'state',
  estado: 'state',
  region: 'state',

  country: 'country',
  pais: 'country',
  país: 'country',

  latitude: 'latitude',
  lat: 'latitude',

  longitude: 'longitude',
  lon: 'longitude',
  lng: 'longitude',
  long: 'longitude',
};

/** Lowercase, strip accents-insensitive punctuation, collapse separators. */
function normalizeHeader(header: string): string {
  return header
    .replace(/^﻿/, '') // UTF-8 BOM, which Excel writes on every export
    .trim()
    .toLowerCase()
    .replace(/["']/g, '')
    .replace(/[\s.\-/]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * RFC 4180 CSV reader.
 *
 * Hand-written because the three things that break naive splitting all occur in
 * real inventory exports: quoted fields containing commas
 * (`"Rio de Janeiro, RJ"`), escaped quotes (`""`), and CRLF line endings from
 * Windows. A `text.split(',')` import loses a column the first time someone
 * types a comma in a unit name.
 *
 * Newlines inside quoted fields are preserved, which is why this is a character
 * scanner rather than a line loop.
 */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const body = text.replace(/^﻿/, '');

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    // Drop rows that are entirely empty — a trailing newline is not a record.
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
    row = [];
  };

  while (i < body.length) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      i += 1;
      continue;
    }
    if (ch === ',' || ch === ';' || ch === '\t') {
      // Semicolon and tab are accepted as delimiters because a pt-BR Excel
      // export uses `;` by default. Mixing them in one file is pathological and
      // not supported, but tolerating either saves a failed import.
      endField();
      i += 1;
      continue;
    }
    if (ch === '\r') {
      if (body[i + 1] === '\n') i += 1;
      endRow();
      i += 1;
      continue;
    }
    if (ch === '\n') {
      endRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length > 0) endRow();

  return rows;
}

export interface ParseInventoryResult {
  mapping: InventoryMapping;
  /**
   * Genuinely malformed input only.
   *
   * A row with a MISSING coordinate is not an error — most inventories have no
   * geocoding and the app simply cannot map those units. A row with an
   * out-of-range coordinate IS reported, because that is a data entry mistake
   * the operator can fix.
   */
  errors: string[];
}

const emptyMapping = (source: InventoryMapping['source']): InventoryMapping => ({
  units: [],
  devices: [],
  unmappedDevids: [],
  source,
});

/**
 * Parses a unit inventory CSV into the many-to-many mapping.
 *
 * One CSV row is one (device, unit) association. The same unit may appear on
 * several rows with different devids, and the same devid on several rows with
 * different units — both are merged rather than overwritten, which is the whole
 * point of this file.
 */
export function parseInventoryCsv(text: string): ParseInventoryResult {
  const errors: string[] = [];
  const rows = parseCsvRows(text);
  if (rows.length === 0) {
    errors.push('The file is empty.');
    return { mapping: emptyMapping('csv-import'), errors };
  }

  // --- header -------------------------------------------------------
  const headerCells = rows[0].map(normalizeHeader);
  const columns: Array<InventoryColumn | undefined> = headerCells.map(
    (cell) => HEADER_ALIASES[cell],
  );
  const recognized = columns.filter(Boolean) as InventoryColumn[];
  if (recognized.length === 0) {
    errors.push(
      `No recognizable columns in the header row (${headerCells.join(', ')}). ` +
        `Expected at least one of: ${INVENTORY_COLUMNS.join(', ')}.`,
    );
    return { mapping: emptyMapping('csv-import'), errors };
  }
  const unknown = headerCells.filter((cell, idx) => cell !== '' && !columns[idx]);
  if (unknown.length > 0) {
    errors.push(`Ignored unrecognized column(s): ${unknown.join(', ')}.`);
  }

  // --- rows ---------------------------------------------------------
  // Keyed accumulators, so repeated rows merge instead of replacing.
  const units = new Map<string, UnitRecord>();
  const deviceNames = new Map<string, string | undefined>();
  const deviceUnits = new Map<string, Set<string>>();
  const deviceCountries = new Map<string, string | undefined>();
  /** (devid, lowercased srcintf) -> unitId, the specific-match index. */
  const intfIndex = new Map<string, string>();

  for (let r = 1; r < rows.length; r += 1) {
    const cells = rows[r];
    const rowNumber = r + 1; // 1-based, counting the header, as a spreadsheet shows
    const get = (column: InventoryColumn): string | undefined => {
      const idx = columns.indexOf(column);
      if (idx < 0 || idx >= cells.length) return undefined;
      return toStr(cells[idx]);
    };

    const devid = get('devid');
    const devname = get('devname');
    const unitIdRaw = get('unit_id');
    const unitName = get('unit_name');

    // A unit needs a key. `unit_id` is preferred; falling back to `unit_name`
    // is a deterministic derivation, not an invented identifier, and it is the
    // difference between importing a name-only inventory and rejecting it.
    const unitId = unitIdRaw ?? unitName;

    if (!unitId && !devid) {
      errors.push(`row ${rowNumber}: skipped — neither a unit nor a device identifier.`);
      continue;
    }

    // --- coordinates ---
    const latRaw = get('latitude');
    const lonRaw = get('longitude');
    const coords = toCoordinates(latRaw, lonRaw);
    if (coords === undefined && (latRaw !== undefined || lonRaw !== undefined)) {
      // Present but unusable: worth telling the operator about. Out of range,
      // non-numeric, or only one of the pair.
      const problems: string[] = [];
      const lat = toNum(latRaw);
      const lon = toNum(lonRaw);
      if (latRaw !== undefined && lat === undefined) problems.push(`latitude ${JSON.stringify(latRaw)} is not a number`);
      else if (lat !== undefined && (lat < -90 || lat > 90)) problems.push(`latitude ${lat} is outside -90..90`);
      if (lonRaw !== undefined && lon === undefined) problems.push(`longitude ${JSON.stringify(lonRaw)} is not a number`);
      else if (lon !== undefined && (lon < -180 || lon > 180)) problems.push(`longitude ${lon} is outside -180..180`);
      if (latRaw === undefined) problems.push('latitude is missing');
      if (lonRaw === undefined) problems.push('longitude is missing');
      errors.push(
        `row ${rowNumber}: ${problems.join('; ')} — the unit is imported WITHOUT ` +
          `coordinates and will not appear on the map.`,
      );
    }

    // --- unit ---
    if (unitId) {
      const existing = units.get(unitId);
      const unit: UnitRecord = existing ?? { unitId, devids: [] };
      // First non-empty value wins for scalars; a later row contradicting an
      // earlier one is reported rather than silently overwriting.
      unit.unitName = pick(unit.unitName, unitName, rowNumber, 'unit_name', unitId, errors);
      unit.city = pick(unit.city, get('city'), rowNumber, 'city', unitId, errors);
      unit.state = pick(unit.state, get('state'), rowNumber, 'state', unitId, errors);
      unit.country = pick(unit.country, get('country'), rowNumber, 'country', unitId, errors);
      unit.srcintf = pick(unit.srcintf, get('srcintf'), rowNumber, 'srcintf', unitId, errors);
      unit.subnet = pick(unit.subnet, get('subnet'), rowNumber, 'subnet', unitId, errors);
      unit.tunnel = pick(unit.tunnel, get('tunnel'), rowNumber, 'tunnel', unitId, errors);
      if (coords) {
        unit.latitude = coords.latitude;
        unit.longitude = coords.longitude;
      }
      if (devid) {
        unit.devids = [...new Set([...(unit.devids ?? []), devid])];
      }
      units.set(unitId, unit);
    }

    // --- device ---
    if (devid) {
      if (!deviceNames.has(devid) || deviceNames.get(devid) === undefined) {
        deviceNames.set(devid, devname);
      }
      if (!deviceCountries.has(devid) || deviceCountries.get(devid) === undefined) {
        deviceCountries.set(devid, get('country'));
      }
      if (!deviceUnits.has(devid)) deviceUnits.set(devid, new Set());
      if (unitId) deviceUnits.get(devid)!.add(unitId);

      const srcintf = get('srcintf');
      if (unitId && srcintf) {
        const key = intfKey(devid, srcintf);
        const previous = intfIndex.get(key);
        if (previous !== undefined && previous !== unitId) {
          errors.push(
            `row ${rowNumber}: device ${devid} interface "${srcintf}" is already ` +
              `mapped to unit ${previous}; the mapping to ${unitId} is ambiguous and ` +
              `was not applied.`,
          );
        } else {
          intfIndex.set(key, unitId);
        }
      } else if (!unitId) {
        errors.push(
          `row ${rowNumber}: device ${devid} has no unit — it is recorded but its ` +
            `traffic cannot be attributed to a gym.`,
        );
      }
    }
  }

  const devices: DeviceRecord[] = [...deviceUnits.entries()].map(([devid, unitIds]) => ({
    devid,
    devname: deviceNames.get(devid),
    unitIds: [...unitIds],
    country: deviceCountries.get(devid),
    // A device that came from the inventory is by definition mapped. `unmapped`
    // is set by `reconcileDevices` for devids seen in telemetry only.
    unmapped: false,
  }));

  return {
    mapping: {
      units: [...units.values()],
      devices,
      unmappedDevids: [],
      source: 'csv-import',
      updatedAt: Date.now(),
    },
    errors,
  };
}

/** First non-empty wins; a genuine contradiction is reported, not merged. */
function pick(
  current: string | undefined,
  incoming: string | undefined,
  rowNumber: number,
  field: string,
  unitId: string,
  errors: string[],
): string | undefined {
  if (incoming === undefined) return current;
  if (current === undefined) return incoming;
  if (current !== incoming) {
    errors.push(
      `row ${rowNumber}: unit ${unitId} already has ${field}="${current}"; ` +
        `the conflicting value "${incoming}" was ignored.`,
    );
  }
  return current;
}

const intfKey = (devid: string, srcintf: string): string =>
  `${devid}\u0000${srcintf.trim().toLowerCase()}`;

/* ------------------------------------------------------------------ *
 * Resolution
 * ------------------------------------------------------------------ */

const asRef = (unit: UnitRecord): UnitRef => ({
  unitId: unit.unitId,
  unitName: unit.unitName,
  city: unit.city,
  state: unit.state,
  country: unit.country,
});

/**
 * Resolves an event's device (and optionally its source interface) to a gym unit.
 *
 * Most specific match first:
 *   1. devid + srcintf — the only reliable answer for a concentrator, where the
 *      interface or VLAN is what distinguishes one unit's traffic from another's
 *   2. devid alone, but ONLY when exactly one unit is mapped to it
 *
 * When a devid serves several units and no interface narrows it down, this
 * returns `undefined`. That is the important case: picking the first of five
 * units would attribute a whole region's traffic to one gym, and the resulting
 * number would look entirely plausible. "I don't know" is the correct answer and
 * the UI shows it as unattributed.
 *
 * Use `resolveUnits` when the question is "which units does this firewall serve".
 */
export function resolveUnit(
  devid: string | null | undefined,
  srcintf: string | null | undefined,
  inventory: InventoryMapping | null | undefined,
): UnitRef | undefined {
  if (!inventory || isAbsentToken(devid)) return undefined;
  const id = String(devid).trim();

  const candidates = inventory.units.filter((u) => (u.devids ?? []).includes(id));
  if (candidates.length === 0) return undefined;

  if (!isAbsentToken(srcintf)) {
    const intf = String(srcintf).trim().toLowerCase();
    const specific = candidates.filter((u) => u.srcintf?.trim().toLowerCase() === intf);
    if (specific.length === 1) return asRef(specific[0]);
    // Several units claiming the same interface on the same device is an
    // inventory contradiction, already reported at import time. Do not guess.
    if (specific.length > 1) return undefined;
  }

  return candidates.length === 1 ? asRef(candidates[0]) : undefined;
}

/** Every unit a device carries traffic for. Empty when the device is unknown. */
export function resolveUnits(
  devid: string | null | undefined,
  inventory: InventoryMapping | null | undefined,
): UnitRef[] {
  if (!inventory || isAbsentToken(devid)) return [];
  const id = String(devid).trim();
  return inventory.units.filter((u) => (u.devids ?? []).includes(id)).map(asRef);
}

/** True when a device carries more than one unit — the caller must then use srcintf. */
export const isSharedDevice = (
  devid: string,
  inventory: InventoryMapping | null | undefined,
): boolean => resolveUnits(devid, inventory).length > 1;

/* ------------------------------------------------------------------ *
 * Reconciliation
 * ------------------------------------------------------------------ */

/**
 * Compares the devids seen in telemetry against the inventory.
 *
 * Returns a NEW mapping (the input is not mutated) in which:
 *  - `unmappedDevids` lists every reporting device with no inventory row
 *  - those devices are added to `devices` with `unmapped: true`, so a device
 *    table shows them instead of omitting them
 *
 * Surfacing unmapped devices is the whole job here. A dashboard that quietly
 * drops events from an unknown firewall under-reports every total it shows, and
 * nobody notices because the missing rows look like nothing at all.
 */
export function reconcileDevices(
  seenDevids: readonly string[],
  inventory: InventoryMapping | null | undefined,
): InventoryMapping {
  const base = inventory ?? emptyMapping('none');
  const known = new Map(base.devices.map((d) => [d.devid, d]));

  const seen = [...new Set(seenDevids.map((d) => String(d).trim()).filter((d) => d !== ''))];
  const unmappedDevids: string[] = [];
  const devices: DeviceRecord[] = base.devices.map((d) => ({ ...d, unmapped: false }));

  for (const devid of seen) {
    if (known.has(devid)) continue;
    unmappedDevids.push(devid);
    devices.push({ devid, unitIds: [], unmapped: true });
  }

  return { ...base, devices, unmappedDevids };
}

/** Devices in the inventory that reported nothing in the window. */
export function silentDevices(
  seenDevids: readonly string[],
  inventory: InventoryMapping | null | undefined,
): DeviceRecord[] {
  if (!inventory) return [];
  const seen = new Set(seenDevids.map((d) => String(d).trim()));
  return inventory.devices.filter((d) => !d.unmapped && !seen.has(d.devid));
}

/* ------------------------------------------------------------------ *
 * Export
 * ------------------------------------------------------------------ */

/**
 * Serializes a mapping back to CSV, round-tripping through `parseInventoryCsv`.
 *
 * One row per (unit, device) pair — the flat shape the file format has — plus
 * one row for a unit with no devices and one for a device with no unit, so
 * nothing is lost by exporting and re-importing. A unit with no coordinates
 * exports EMPTY latitude/longitude cells, never `0`.
 *
 * Uses `toCsv` from src/utils/format.ts, which prefixes formula characters so a
 * device name beginning with `=` cannot execute when the file opens in Excel.
 */
export function toInventoryCsv(mapping: InventoryMapping): string {
  const rows: Array<Array<string | number | null | undefined>> = [];
  const devicesById = new Map(mapping.devices.map((d) => [d.devid, d]));
  const unitsInRows = new Set<string>();

  for (const unit of mapping.units) {
    const devids = unit.devids ?? [];
    const list = devids.length > 0 ? devids : [undefined];
    for (const devid of list) {
      unitsInRows.add(unit.unitId);
      rows.push([
        devid,
        devid ? devicesById.get(devid)?.devname : undefined,
        unit.srcintf,
        unit.subnet,
        unit.tunnel,
        unit.unitId,
        unit.unitName,
        unit.city,
        unit.state,
        unit.country,
        unit.latitude,
        unit.longitude,
      ]);
    }
  }

  // Devices with no unit — including the ones `reconcileDevices` flagged as
  // unmapped. Exporting them is what lets an operator fill in the missing rows.
  for (const device of mapping.devices) {
    if (device.unitIds.length > 0) continue;
    rows.push([
      device.devid,
      device.devname,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      device.country,
      undefined,
      undefined,
    ]);
  }

  return toCsv([...INVENTORY_COLUMNS], rows);
}
