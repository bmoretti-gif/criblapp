/**
 * Settings persistence, on the app-scoped Cribl KV store.
 *
 * Browser storage is explicitly forbidden for app data (the app runs in a
 * sandboxed, partitioned iframe), so every persisted value goes through here.
 * KV paths are app-scoped by the platform proxy; no tenant prefixing needed.
 */

import { request, toAppError } from './api';
import { DEFAULT_SETTINGS, DEFAULT_ROI_ASSUMPTIONS, DEFAULT_TIME_RANGE } from '../types';
import type {
  AppError,
  AppSettings,
  InventoryMapping,
  RoiAssumptions,
  TimeRange,
} from '../types';

const KEYS = {
  settings: 'settings/v1',
  inventory: 'inventory/v1',
  investigations: 'investigations/v1',
  approvals: 'approvals/v1',
} as const;

const kvPath = (key: string): string => `/kvstore/${key}`;

/* ------------------------------------------------------------------ *
 * Raw KV access
 * ------------------------------------------------------------------ */

/**
 * Reads a KV key. A missing key is `null`, not an error — first run is normal.
 */
export async function kvGet<T>(key: string, signal?: AbortSignal): Promise<T | null> {
  try {
    const value = await request<T | null>(kvPath(key), { signal });
    return value ?? null;
  } catch (err) {
    const appError = toAppError(err, kvPath(key));
    if (appError.kind === 'not-found') return null;
    throw err;
  }
}

/** Writes a KV key. Overwrites by design — this is the app's own namespace. */
export async function kvSet<T>(key: string, value: T, signal?: AbortSignal): Promise<void> {
  await request<void>(kvPath(key), { method: 'PUT', body: value, signal });
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

/**
 * Merges a stored settings object over the defaults.
 *
 * Written as an explicit field-by-field merge rather than a spread so that a
 * settings blob written by an older version of the app can never leave a new
 * field `undefined` and crash a module that assumes it exists.
 */
export function normalizeSettings(stored: unknown): AppSettings {
  const raw = (stored ?? {}) as Partial<AppSettings>;
  return {
    demo:{enabled:Boolean(raw.demo?.enabled),dataset:nonEmptyString(raw.demo?.dataset)??null},
    dataset: nonEmptyString(raw.dataset) ?? DEFAULT_SETTINGS.dataset,
    searchGroup: nonEmptyString(raw.searchGroup) ?? DEFAULT_SETTINGS.searchGroup,
    workerGroups: Array.isArray(raw.workerGroups)
      ? raw.workerGroups.filter((g): g is string => typeof g === 'string')
      : [],
    originalRoute: nonEmptyString(raw.originalRoute) ?? null,
    optimizedRoute: nonEmptyString(raw.optimizedRoute) ?? null,
    defaultTimeRange: normalizeTimeRange(raw.defaultTimeRange),
    refreshIntervalMs:
      typeof raw.refreshIntervalMs === 'number' && raw.refreshIntervalMs >= 15_000
        ? raw.refreshIntervalMs
        : null,
    roi: normalizeRoi(raw.roi),
    inventory: normalizeInventory(raw.inventory),
    turnstile: {
      enabled: Boolean(raw.turnstile?.enabled),
      dataset: nonEmptyString(raw.turnstile?.dataset) ?? null,
      unitField: nonEmptyString(raw.turnstile?.unitField) ?? null,
      eventTypeField: nonEmptyString(raw.turnstile?.eventTypeField) ?? null,
      timestampField: nonEmptyString(raw.turnstile?.timestampField) ?? null,
    },
    redactIdentities: Boolean(raw.redactIdentities),
    locale:
      raw.locale === 'pt-BR' || raw.locale === 'es' || raw.locale === 'en'
        ? raw.locale
        : DEFAULT_SETTINGS.locale,
    aiProvider: {
      mode: raw.aiProvider?.mode === 'provider' ? 'provider' : 'guided',
      domain: nonEmptyString(raw.aiProvider?.domain) ?? null,
      model: nonEmptyString(raw.aiProvider?.model) ?? null,
    },
  };
}

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function normalizeTimeRange(value: unknown): TimeRange {
  const raw = (value ?? {}) as Partial<TimeRange>;
  const earliest =
    typeof raw.earliest === 'string' || typeof raw.earliest === 'number'
      ? raw.earliest
      : DEFAULT_TIME_RANGE.earliest;
  const latest =
    typeof raw.latest === 'string' || typeof raw.latest === 'number'
      ? raw.latest
      : DEFAULT_TIME_RANGE.latest;
  return {
    earliest,
    latest,
    label: nonEmptyString(raw.label),
    timezone: raw.timezone === 'UTC' ? 'UTC' : 'Local',
  };
}

/**
 * ROI assumptions.
 *
 * Volumes fall back to the figures the customer stated; every monetary field
 * stays `null` until a human enters it. The app must never ship a price.
 */
function normalizeRoi(value: unknown): RoiAssumptions {
  const raw = (value ?? {}) as Partial<RoiAssumptions>;
  const positive = (n: unknown, fallback: number): number => {
    const parsed = finiteNumber(n);
    return parsed !== undefined && parsed > 0 ? parsed : fallback;
  };
  const nullableNonNegative = (n: unknown): number | null => {
    const parsed = finiteNumber(n);
    return parsed !== undefined && parsed >= 0 ? parsed : null;
  };
  return {
    contractedGbPerDay: positive(raw.contractedGbPerDay, DEFAULT_ROI_ASSUMPTIONS.contractedGbPerDay),
    currentGbPerDay: positive(raw.currentGbPerDay, DEFAULT_ROI_ASSUMPTIONS.currentGbPerDay),
    projectedGbPerDay: positive(raw.projectedGbPerDay, DEFAULT_ROI_ASSUMPTIONS.projectedGbPerDay),
    appliedReductionPct: nullableNonNegative(raw.appliedReductionPct),
    retentionDays: nullableNonNegative(raw.retentionDays),
    costPerGbPerMonth: nullableNonNegative(raw.costPerGbPerMonth),
    currency: nonEmptyString(raw.currency) ?? DEFAULT_ROI_ASSUMPTIONS.currency,
    criblCostPerMonth: nullableNonNegative(raw.criblCostPerMonth),
    notes: nonEmptyString(raw.notes),
  };
}

function normalizeInventory(value: unknown): InventoryMapping | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<InventoryMapping>;
  if (!Array.isArray(raw.units) && !Array.isArray(raw.devices)) return null;
  return {
    units: Array.isArray(raw.units) ? raw.units : [],
    devices: Array.isArray(raw.devices) ? raw.devices : [],
    unmappedDevids: Array.isArray(raw.unmappedDevids) ? raw.unmappedDevids : [],
    source: raw.source ?? 'kv-store',
    updatedAt: finiteNumber(raw.updatedAt),
  };
}

/** Loads settings, falling back to defaults when nothing is stored yet. */
export async function loadSettings(
  signal?: AbortSignal,
): Promise<{ settings: AppSettings; error?: AppError }> {
  try {
    const stored = await kvGet<unknown>(KEYS.settings, signal);
    return { settings: normalizeSettings(stored) };
  } catch (err) {
    // A KV failure must not block the app — it runs on defaults and says so.
    return { settings: normalizeSettings(null), error: toAppError(err, KEYS.settings) };
  }
}

export async function saveSettings(settings: AppSettings, signal?: AbortSignal): Promise<void> {
  await kvSet(KEYS.settings, settings, signal);
}

/* ------------------------------------------------------------------ *
 * Inventory (unit / firewall mapping)
 * ------------------------------------------------------------------ */

export async function loadInventory(signal?: AbortSignal): Promise<InventoryMapping | null> {
  try {
    return normalizeInventory(await kvGet<unknown>(KEYS.inventory, signal));
  } catch {
    return null;
  }
}

export async function saveInventory(
  inventory: InventoryMapping,
  signal?: AbortSignal,
): Promise<void> {
  await kvSet(KEYS.inventory, { ...inventory, updatedAt: Date.now() }, signal);
}

/* ------------------------------------------------------------------ *
 * Saved investigations and optimization approvals
 * ------------------------------------------------------------------ */

export interface SavedInvestigation {
  id: string;
  name: string;
  term: string;
  kind: string;
  query: string;
  createdAt: number;
  createdBy?: string;
  notes?: string;
}

export async function loadInvestigations(signal?: AbortSignal): Promise<SavedInvestigation[]> {
  const stored = await kvGet<SavedInvestigation[]>(KEYS.investigations, signal).catch(() => null);
  return Array.isArray(stored) ? stored : [];
}

export async function saveInvestigations(
  items: SavedInvestigation[],
  signal?: AbortSignal,
): Promise<void> {
  await kvSet(KEYS.investigations, items, signal);
}

/**
 * An optimization approval record.
 *
 * This is the audit trail Virgílio's governance review needs: who accepted a
 * candidate, when, and on what evidence. Recording an approval here does NOT
 * apply anything in Stream — activation stays a manual action in Stream, and
 * the app says so wherever an approval is shown.
 */
export interface OptimizationApproval {
  candidateId: string;
  candidateLabel: string;
  decision: 'approved' | 'rejected' | 'pending';
  reviewer: string;
  decidedAt: number;
  evidenceQuery?: string;
  matchedEvents?: number;
  notes?: string;
}

export async function loadApprovals(signal?: AbortSignal): Promise<OptimizationApproval[]> {
  const stored = await kvGet<OptimizationApproval[]>(KEYS.approvals, signal).catch(() => null);
  return Array.isArray(stored) ? stored : [];
}

export async function saveApprovals(
  items: OptimizationApproval[],
  signal?: AbortSignal,
): Promise<void> {
  await kvSet(KEYS.approvals, items, signal);
}

/* ------------------------------------------------------------------ *
 * Current user
 * ------------------------------------------------------------------ */

/** Resolves the signed-in Cribl user, for approval attribution. */
export async function getCurrentUser(): Promise<{ username: string; displayName: string } | null> {
  try {
    const user = await window.getCriblUser?.();
    if (!user) return null;
    const displayName =
      [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username;
    return { username: user.username, displayName };
  } catch {
    return null;
  }
}
