/**
 * The one HTTP layer for every Cribl API call in this app.
 *
 * Nothing else in the codebase calls `fetch` against the Cribl API directly.
 * That keeps error classification, concurrency limits, caching and
 * cancellation in a single place, and makes the app's API surface auditable
 * against `config/policies.yml`.
 *
 * The platform proxies `fetch()` to `CRIBL_API_URL` and injects auth, so we
 * never handle tokens here. See AGENTS.md "How API Calls Work".
 */

import type { AppError, AppErrorKind } from '../types';
import { searchWorkCache } from './search-work';

declare global {
  interface Window {
    CRIBL_API_URL?: string;
    CRIBL_BASE_PATH?: string;
    CRIBL_APP_ID?: string;
    getCriblUser?: () => Promise<{
      id: string;
      username: string;
      email?: string;
      firstName?: string;
      lastName?: string;
      initials?: string;
    }>;
  }
}

/**
 * Base for all API calls. Inside Cribl this is always present. In `npm run dev`
 * outside the platform it is absent, and we fall back to a relative path so the
 * app renders its "not connected" states instead of throwing at import time.
 */
export const apiBase = (): string => window.CRIBL_API_URL ?? '/api/v1';

/** The search group is fixed by the platform contract. Never parameterize it. */
export const SEARCH_GROUP = 'default_search';

/* ------------------------------------------------------------------ *
 * Errors
 * ------------------------------------------------------------------ */

export class CriblApiError extends Error {
  readonly appError: AppError;

  constructor(appError: AppError) {
    super(appError.message);
    this.name = 'CriblApiError';
    this.appError = appError;
  }
}

const kindForStatus = (status: number): AppErrorKind => {
  if (status === 401) return 'auth';
  if (status === 403) return 'permission';
  if (status === 404) return 'not-found';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 500) return 'network';
  return 'query-error';
};

const remedyForStatus = (status: number, path: string): string | undefined => {
  if (status === 403)
    return `Cribl denied access to "${path}". Review the installed app policies and the member permissions for this deployment.`;
  if (status === 401) return 'Sign in to Cribl again, then reload the app.';
  if (status === 404) return `The platform has no handler for "${path}" in this deployment.`;
  if (status >= 500) return 'The Cribl API returned a server error. Retry, then check Leader health.';
  return undefined;
};

/** Normalizes anything thrown by `fetch` or the API into an `AppError`. */
export const toAppError = (err: unknown, path = ''): AppError => {
  if (err instanceof CriblApiError) return err.appError;
  if (err instanceof DOMException && err.name === 'AbortError')
    return { kind: 'cancelled', message: 'Request cancelled.' };
  if (err instanceof Error)
    return {
      kind: 'network',
      message: err.message || 'Network request failed.',
      detail: path || undefined,
      remedy: 'Check connectivity to the Cribl Leader, then retry.',
    };
  return { kind: 'unknown', message: String(err), detail: path || undefined };
};

/* ------------------------------------------------------------------ *
 * Concurrency limiter
 * ------------------------------------------------------------------ */

/**
 * The platform rate-limits proxied requests and a Search job is expensive.
 * A dashboard that fires 20 panels at once would queue behind itself and feel
 * broken, so every request passes through a small semaphore.
 */
class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  private readonly limit: number;
  constructor(limit: number) { this.limit = limit; }

  async acquire(): Promise<() => void> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      this.queue.shift()?.();
    };
  }
}

/** Search jobs are the heavy path; config/metric reads are cheap. */
const searchSemaphore = new Semaphore(4);
const genericSemaphore = new Semaphore(8);

/* ------------------------------------------------------------------ *
 * Core request
 * ------------------------------------------------------------------ */

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: unknown;
  signal?: AbortSignal;
  /** Parse the response as NDJSON text instead of JSON. */
  raw?: boolean;
  /** Use the tighter search semaphore. */
  heavy?: boolean;
  /** Abort the request after this many ms. Platform proxy caps at 30s. */
  timeoutMs?: number;
  headers?: Record<string, string>;
}

const DEFAULT_TIMEOUT_MS = 28_000;

/**
 * Issues one Cribl API request.
 *
 * `path` is relative to the API base and must start with `/`, e.g.
 * `/m/default_search/search/jobs`.
 */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    body,
    signal,
    raw = false,
    heavy = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    headers = {},
  } = options;

  const release = await (heavy ? searchSemaphore : genericSemaphore).acquire();

  // Our own timeout, linked to the caller's signal so either can abort.
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      release();
      throw new DOMException('Aborted', 'AbortError');
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException('Request timed out', 'TimeoutError'));
  }, timeoutMs);

  try {
    const response = await fetch(`${apiBase()}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        accept: raw ? 'application/x-ndjson, application/json' : 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new CriblApiError({
        kind: kindForStatus(response.status),
        message: extractApiMessage(detail) ?? `${method} ${path} failed with ${response.status}.`,
        detail: detail.slice(0, 2000) || undefined,
        remedy: remedyForStatus(response.status, path),
        status: response.status,
      });
    }

    if (raw) return (await response.text()) as unknown as T;
    // 204 and empty bodies are legal on DELETE.
    const text = await response.text();
    if (!text) return undefined as unknown as T;
    return JSON.parse(text) as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new CriblApiError({
        kind: 'timeout',
        message: `${method} ${path} timed out after ${Math.round(timeoutMs / 1000)}s.`,
        remedy: 'Narrow the time range or aggregate further in the query.',
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    release();
  }
}

/**
 * Cribl error bodies are `{"status":"error","message":"..."}`. Pull the message
 * out when present so the UI shows the platform's own words, not a status code.
 */
const extractApiMessage = (text: string): string | undefined => {
  if (!text || !text.trimStart().startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(text) as { message?: unknown };
    if (typeof parsed.message === 'string' && parsed.message) return parsed.message;
  } catch {
    /* not JSON — fall through to the generic message */
  }
  return undefined;
};

/* ------------------------------------------------------------------ *
 * NDJSON
 * ------------------------------------------------------------------ */

/**
 * Parses an NDJSON payload, skipping blank lines and tolerating a truncated
 * final line (which happens when a stream is cut mid-record).
 */
export function parseNdjson<T>(text: string): { rows: T[]; malformed: number } {
  const rows: T[] = [];
  let malformed = 0;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed) as T);
    } catch {
      malformed += 1;
    }
  }
  return { rows, malformed };
}

/* ------------------------------------------------------------------ *
 * Response cache
 * ------------------------------------------------------------------ */

interface CacheEntry {
  expires: number;
  value: unknown;
}

/**
 * Small TTL cache keyed by a caller-supplied string. Also deduplicates
 * in-flight requests, so two panels asking the same question issue one job.
 */
class ResponseCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<unknown>>();

  async run<T>(key: string, ttlMs: number, producer: () => Promise<T>): Promise<T> {
    if (ttlMs > 0) {
      const hit = this.entries.get(key);
      if (hit && hit.expires > Date.now()) return hit.value as T;

      const pending = this.inFlight.get(key);
      if (pending) return pending as Promise<T>;
    }

    const promise = producer()
      .then((value) => {
        if (ttlMs > 0) this.entries.set(key, { expires: Date.now() + ttlMs, value });
        return value;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    if (ttlMs > 0) this.inFlight.set(key, promise);
    return promise;
  }

  invalidate(prefix?: string): void {
    if (!prefix) {
      this.entries.clear();
      return;
    }
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }
}

export const responseCache = new ResponseCache();

/** Clears cached API responses. Called by the global Refresh control. */
export const invalidateCache = (prefix?: string): void => {
  responseCache.invalidate(prefix);
  searchWorkCache.invalidate(prefix);
};
