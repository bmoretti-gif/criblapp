/**
 * The data-fetching hook every panel uses.
 *
 * Responsibilities it centralizes so no module reimplements them:
 *   - maps a promise to the five-state `Resource` shape
 *   - cancels the in-flight request when inputs change or the panel unmounts,
 *     so navigating away stops the work instead of leaking a search job
 *   - distinguishes "cancelled" from "failed" (a cancelled request must not
 *     flash an error at the user)
 *   - never lets a rejected promise become an empty success
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toAppError } from '../services/api';
import { scheduleResourceRefresh } from './resource-refresh';
import type { AppError, Provenance, Resource } from '../types';

export interface UseResourceOptions {
  /** Skip the fetch entirely, e.g. while a prerequisite is unresolved. */
  enabled?: boolean;
  /** Re-fetch on this interval while the panel is mounted. */
  refreshIntervalMs?: number | null;
  /** Treat a successful result as empty when this returns true. */
  isEmpty?: (data: unknown) => boolean;
  /** Explicit retry/refresh bypasses cached answers. Periodic refresh does not. */
  onReload?: () => void;
}

export interface Fetcher<T> {
  (signal: AbortSignal): Promise<{ data: T; provenance?: Provenance }>;
}

export interface UseResourceResult<T> {
  resource: Resource<T>;
  /** Re-runs the fetcher, bypassing nothing but the current state. */
  reload: () => void;
  /** Aborts the in-flight request. */
  cancel: () => void;
}

const defaultIsEmpty = (data: unknown): boolean => {
  if (data === null || data === undefined) return true;
  if (Array.isArray(data)) return data.length === 0;
  return false;
};

/**
 * `deps` must list every value the fetcher closes over. The fetcher itself is
 * intentionally not a dependency: panels declare it inline, so using it as one
 * would refetch on every render.
 */
export function useResource<T>(
  fetcher: Fetcher<T>,
  deps: ReadonlyArray<unknown>,
  options: UseResourceOptions = {},
): UseResourceResult<T> {
  const { enabled = true, refreshIntervalMs = null, isEmpty = defaultIsEmpty } = options;

  const [resource, setResource] = useState<Resource<T>>(
    enabled ? { status: 'loading' } : { status: 'idle' },
  );
  const [nonce, setNonce] = useState(0);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const controllerRef = useRef<AbortController | null>(null);
  const onReloadRef = useRef(options.onReload);
  onReloadRef.current = options.onReload;

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  const reload = useCallback(() => { onReloadRef.current?.(); setNonce((n) => n + 1); }, []);

  useEffect(() => {
    if (!enabled) {
      setResource({ status: 'idle' });
      return;
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    let active = true;

    setResource((previous) =>
      // Keep the previous data visible while refreshing, so a periodic refresh
      // does not blank the dashboard every interval.
      previous.status === 'success'
        ? { ...previous, status: 'loading' }
        : { status: 'loading' },
    );

    fetcherRef
      .current(controller.signal)
      .then(({ data, provenance }) => {
        if (!active || controller.signal.aborted) return;
        setResource(
          isEmpty(data)
            ? { status: 'empty', provenance }
            : { status: 'success', data, provenance },
        );
      })
      .catch((err: unknown) => {
        if (!active) return;
        const error: AppError = toAppError(err);
        // A cancellation is an expected outcome of navigation, not a failure.
        if (error.kind === 'cancelled' || controller.signal.aborted) return;
        setResource({ status: 'error', error });
      });

    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, nonce, ...deps]);

  // Periodic refresh, opt-in via Settings.
  useEffect(() => {
    if (!enabled) return;
    // Wait a full interval after completion; never abort a slow periodic read.
    return scheduleResourceRefresh(resource.status, refreshIntervalMs, () => setNonce(n => n + 1));
  }, [enabled, refreshIntervalMs, resource.status, nonce]);

  return useMemo(() => ({ resource, reload, cancel }), [resource, reload, cancel]);
}

/**
 * Combines several resources into one, for a panel that needs all of them.
 *
 * Error wins over loading, and loading wins over success, so a panel never
 * renders a partial picture as if it were whole.
 */
export function combineResources<A, B, T>(
  a: Resource<A>,
  b: Resource<B>,
  merge: (a: A, b: B) => T,
): Resource<T> {
  if (a.status === 'error') return { status: 'error', error: a.error };
  if (b.status === 'error') return { status: 'error', error: b.error };
  if (a.status === 'not-connected' || b.status === 'not-connected')
    return { status: 'not-connected', error: a.error ?? b.error };
  if (a.status === 'loading' || b.status === 'loading') return { status: 'loading' };
  if (a.status === 'idle' || b.status === 'idle') return { status: 'idle' };
  if (a.data === undefined || b.data === undefined) return { status: 'empty' };
  const merged = merge(a.data, b.data);
  return {
    status: a.status === 'empty' && b.status === 'empty' ? 'empty' : 'success',
    data: merged,
    provenance: a.provenance ?? b.provenance,
  };
}
