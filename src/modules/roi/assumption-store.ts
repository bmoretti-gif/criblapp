/**
 * The licensing-linearity assumption.
 *
 * WHY THIS IS NOT IN `AppSettings`
 * -------------------------------
 * `RoiAssumptions` (owned by the shared types file) has no field for "the user
 * asserts that downstream cost scales linearly with volume", and this agent
 * does not own that file. It still has to be persisted — a commercial
 * assumption that resets on every reload is worse than no toggle at all — so it
 * lives under its own key in the app-scoped Cribl KV store, which is exactly
 * what `kvGet`/`kvSet` exist for. Browser storage is never used: the app runs
 * in a partitioned sandboxed iframe.
 *
 * Flagged in the agent summary as a field that should move into
 * `RoiAssumptions`.
 */

import { useCallback, useEffect, useState } from 'react';
import { kvGet, kvSet } from '../../services/configuration';
import { toAppError } from '../../services/api';
import type { AppError } from '../../types';

export const LINEAR_LICENSING_KEY = 'roi/assume-linear-licensing/v1';

interface StoredAssumption {
  assumeLinearLicensing: boolean;
  assertedBy?: string;
  assertedAt?: number;
}

export interface LinearLicensingAssumption {
  /** Defaults to FALSE: linearity is a claim the user must make explicitly. */
  value: boolean;
  assertedBy?: string;
  assertedAt?: number;
  loading: boolean;
  saving: boolean;
  error?: AppError;
  set: (value: boolean, assertedBy?: string) => Promise<void>;
}

export function useLinearLicensingAssumption(): LinearLicensingAssumption {
  const [stored, setStored] = useState<StoredAssumption>({ assumeLinearLicensing: false });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<AppError | undefined>();

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    kvGet<StoredAssumption>(LINEAR_LICENSING_KEY, controller.signal)
      .then((value) => {
        if (!active || !value) return;
        setStored({
          assumeLinearLicensing: Boolean(value.assumeLinearLicensing),
          assertedBy: value.assertedBy,
          assertedAt: value.assertedAt,
        });
      })
      .catch(() => {
        // A missing or unreadable key means "not asserted", which is the safe
        // default. It is not worth an error banner on the whole page.
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const set = useCallback(async (value: boolean, assertedBy?: string) => {
    const next: StoredAssumption = {
      assumeLinearLicensing: value,
      assertedBy,
      assertedAt: Date.now(),
    };
    setStored(next);
    setSaving(true);
    try {
      await kvSet(LINEAR_LICENSING_KEY, next);
      setError(undefined);
    } catch (err) {
      setError(toAppError(err, LINEAR_LICENSING_KEY));
    } finally {
      setSaving(false);
    }
  }, []);

  return {
    value: stored.assumeLinearLicensing,
    assertedBy: stored.assertedBy,
    assertedAt: stored.assertedAt,
    loading,
    saving,
    error,
    set,
  };
}
