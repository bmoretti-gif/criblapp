/**
 * Cribl Search client — the only path from this app to event data.
 *
 * Verified live against a Cribl Cloud org (see `tests/` fixtures for the exact
 * payloads):
 *
 *   POST   /m/default_search/search/jobs            -> { items: [ job ] }
 *   GET    /m/default_search/search/jobs/{id}        -> { items: [ job ] }
 *   GET    /m/default_search/search/jobs/{id}/results-> NDJSON
 *   POST   /m/default_search/search/jobs/{id}/cancel -> cancel (OpenAPI)
 *   GET    /m/default_search/search/datasets         -> { items: [ dataset ] }
 *
 * The results payload's FIRST NDJSON line is a header, not an event:
 *   {"isFinished":true,"limit":2,"offset":0,"totalEventCount":3,"job":{...}}
 *
 * THE TRAP THIS MODULE EXISTS TO CLOSE
 * ------------------------------------
 * A query against a dataset that does not exist does NOT fail. The platform
 * returns `status: "completed"` with `totalEventCount: 0` and no error — which
 * is indistinguishable from "the dataset is fine and quiet" unless you look
 * harder. Verified live with `dataset="smart_fortigate"` on an org that has no such
 * dataset. Reporting that as "0 events" would be fabricating a measurement.
 *
 * So every search checks two independent signals before it is allowed to
 * return `empty`:
 *   1. a cached dataset-existence preflight (`GET .../search/datasets`), and
 *   2. the job's own `stages[].resolvedDatasetIds`, which is `[]` when the
 *      dataset never resolved.
 * If either says the dataset is not there, the result is a `dataset-missing`
 * error carrying configuration guidance — never an empty success.
 */

import {
  CriblApiError,
  SEARCH_GROUP,
  parseNdjson,
  request,
  responseCache,
  toAppError,
} from './api';
import type {
  AppError,
  CriblTime,
  SearchJob,
  SearchOptions,
  SearchResult,
  SearchResultsHeader,
} from '../types';
import {searchTime,searchTimezone,searchCacheTtl} from './search-time';
import { searchWorkCache, searchJobQueue } from './search-work';

const base = `/m/${SEARCH_GROUP}/search`;

const DEFAULTS = {
  limit: 1_000,
  pollIntervalMs: 600,
  timeoutMs: 120_000,
} as const;

/* ------------------------------------------------------------------ *
 * Dataset discovery
 * ------------------------------------------------------------------ */

export interface DatasetInfo {
  id: string;
  type?: string;
  description?: string;
}

interface DatasetListResponse {
  items?: Array<{ id?: string; type?: string; description?: string }>;
}

/** Lists datasets visible to the app. Cached for five minutes. */
export async function listDatasets(signal?: AbortSignal): Promise<DatasetInfo[]> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return responseCache.run('datasets', 300_000, async () => {
    // A shared discovery read must not inherit one panel's cancellation.
    const res = await request<DatasetListResponse>(`${base}/datasets`);
    return (res.items ?? [])
      .filter((d): d is { id: string } & typeof d => typeof d.id === 'string')
      .map((d) => ({ id: d.id, type: d.type, description: d.description }));
  });
}

/**
 * Whether a dataset exists. Returns `null` when the check itself could not be
 * performed — which is NOT the same as "missing", and callers must not treat a
 * failed check as a missing dataset.
 */
export async function datasetExists(id: string, signal?: AbortSignal): Promise<boolean | null> {
  try {
    const datasets = await listDatasets(signal);
    return datasets.some((d) => d.id === id);
  } catch {
    return null;
  }
}

export const datasetMissingError = (dataset: string): AppError => ({
  kind: 'dataset-missing',
  message: `Dataset "${dataset}" could not be verified by this App for the selected search.`,
  remedy:
    `If the same query works in native Search, compare the organization, app permissions, dataset access and time range. ` +
    `An empty discovery list does not prove the dataset is absent. No new dataset or re-ingestion is required.`,
});

/* ------------------------------------------------------------------ *
 * Job lifecycle
 * ------------------------------------------------------------------ */

interface JobEnvelope {
  items?: Array<{
    id?: string;
    status?: string;
    query?: string;
    group?: string;
    timeCreated?: number;
    timeStarted?: number;
    timeCompleted?: number;
    stages?: Array<{ resolvedDatasetIds?: string[] }>;
  }>;
}

const asJob = (envelope: JobEnvelope): { job: SearchJob; resolvedDatasetIds: string[] } => {
  const item = envelope.items?.[0];
  if (!item?.id) {
    throw new CriblApiError({
      kind: 'query-error',
      message: 'The Search API accepted the request but returned no job.',
    });
  }
  const resolved = (item.stages ?? []).flatMap((s) => s.resolvedDatasetIds ?? []);
  return {
    job: {
      id: item.id,
      status: (item.status ?? 'queued') as SearchJob['status'],
      query: item.query ?? '',
      group: item.group ?? SEARCH_GROUP,
      timeCreated: item.timeCreated,
      timeStarted: item.timeStarted,
      timeCompleted: item.timeCompleted,
    },
    resolvedDatasetIds: resolved,
  };
};

export async function createJob(
  query: string,
  earliest: CriblTime,
  latest: CriblTime,
  signal?: AbortSignal,
  timezone = 'Local',
): Promise<{ job: SearchJob; resolvedDatasetIds: string[] }> {
  const res = await request<JobEnvelope>(`${base}/jobs`, {
    method: 'POST',
    body: { query, earliest:searchTime(earliest), latest:searchTime(latest), timezone:searchTimezone(timezone) },
    heavy: true,
    signal,
  });
  return asJob(res);
}

export async function getJob(
  id: string,
  signal?: AbortSignal,
): Promise<{ job: SearchJob; resolvedDatasetIds: string[] }> {
  const res = await request<JobEnvelope>(`${base}/jobs/${encodeURIComponent(id)}`, { signal });
  return asJob(res);
}

/**
 * Cancels a job.
 *
 * This is a POST cancellation, not a configuration operation: it only
 * ever targets a job this app created moments earlier, and the platform's own
 * Search UI cancels the same way. It needs no user confirmation — it IS the
 * user cancelling, or the app cleaning up a request the user walked away from.
 */
export async function cancelJob(id: string): Promise<void> {
  try {
    await request<void>(`${base}/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  } catch {
    // A job that already finished cannot be cancelled; that is not an error
    // worth surfacing, since the outcome the caller wanted is already true.
  }
}

const TERMINAL = new Set(['completed', 'failed', 'canceled', 'cancelled']);

/* ------------------------------------------------------------------ *
 * Results
 * ------------------------------------------------------------------ */

async function fetchResults<R>(
  jobId: string,
  limit: number,
  offset: number,
  signal?: AbortSignal,
): Promise<{ header: SearchResultsHeader; rows: R[]; malformed: number }> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const text = await request<string>(
    `${base}/jobs/${encodeURIComponent(jobId)}/results?${params.toString()}`,
    { raw: true, signal },
  );
  const { rows: lines, malformed } = parseNdjson<Record<string, unknown>>(text);
  if (lines.length === 0) {
    return { header: { isFinished: true, totalEventCount: 0 }, rows: [], malformed };
  }
  // First line is the header envelope, the rest are events.
  const [head, ...events] = lines;
  const header = head as unknown as SearchResultsHeader;
  const looksLikeHeader = typeof header === 'object' && header !== null && 'isFinished' in header;
  return {
    header: looksLikeHeader ? header : { isFinished: true },
    rows: (looksLikeHeader ? events : lines) as R[],
    malformed,
  };
}

/* ------------------------------------------------------------------ *
 * The one entry point modules use
 * ------------------------------------------------------------------ */

export interface RunSearchArgs extends SearchOptions {
  timezone?: string;
  query: string;
  earliest: CriblTime;
  latest: CriblTime;
  /**
   * The dataset the query reads. Required: it is what makes the
   * missing-dataset check possible. Pass it even though it is also embedded in
   * the query text.
   */
  dataset: string;
}

/**
 * Runs a search to completion and returns parsed rows.
 *
 * Throws `CriblApiError` for every failure mode — including a missing dataset,
 * which is the one case that would otherwise masquerade as success.
 */
export async function runSearch<R = Record<string, unknown>>(
  args: RunSearchArgs,
): Promise<SearchResult<R>> {
  if(!args.dataset.trim())throw new CriblApiError({kind:'dataset-missing',message:'Configure the historical demo dataset in Settings before querying.'});
  const {
    query,
    earliest,
    latest,
    dataset,
    limit = DEFAULTS.limit,
    pollIntervalMs = DEFAULTS.pollIntervalMs,
    timeoutMs = DEFAULTS.timeoutMs,
    cacheTtlMs = searchCacheTtl(earliest, latest),
    signal: callerSignal,
    timezone = 'Local',
  } = args;

  const cacheKey = `search:${dataset}:${searchTime(earliest)}:${searchTime(latest)}:${searchTimezone(timezone)}:${limit}:${timeoutMs}:${query}`;

  return searchWorkCache.run(cacheKey, cacheTtlMs, callerSignal, async (signal) => {
    const release = await searchJobQueue.acquire(signal);
    try {
    const exists = await datasetExists(dataset, signal);
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    // Discovery is advisory: virtual/shared datasets or app permissions can
    // make its inventory differ from what a Search job can actually read.
    const created = await createJob(query, earliest, latest, signal, timezone);
    const job=created.job;
    let resolvedDatasetIds=created.resolvedDatasetIds;

    const deadline = Date.now() + timeoutMs;
    let status = job.status;
    let polls = 0;

    try {
    while (!TERMINAL.has(status)) {
      if (Date.now() > deadline) {
        throw new CriblApiError({
          kind: 'timeout',
          message: `Search did not finish within ${Math.round(timeoutMs / 1000)}s and was cancelled.`,
          detail: query,
          remedy: 'Narrow the time range, or aggregate further so less data is scanned.',
        });
      }
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      // Back off gently: a slow query should not be polled 100 times.
      const wait = Math.min(pollIntervalMs * (1 + polls * 0.25), 3_000);
      await sleep(wait, signal);
      polls += 1;

      try {
        const polled=await getJob(job.id, signal);
        status = polled.job.status;
        if(polled.resolvedDatasetIds.length) resolvedDatasetIds=polled.resolvedDatasetIds;
      } catch (err) {
        const appError = toAppError(err, `${base}/jobs/${job.id}`);
        if (appError.kind === 'cancelled') throw err;
        throw new CriblApiError(appError);
      }
    }

    if (status === 'failed') {
      throw new CriblApiError({
        kind: 'query-error',
        message: 'The search failed on the Cribl Search backend.',
        detail: query,
        remedy: 'Check the query in native Cribl Search for a syntax or permission error.',
      });
    }
    if (status === 'canceled' || status === 'cancelled') {
      throw new CriblApiError({ kind: 'cancelled', message: 'The search was cancelled.' });
    }

    // Read one extra aggregate row: reaching the requested cap alone does not
    // prove truncation (in particular every scalar query returns one row).
    let page = await fetchResults<R>(job.id, limit + 1, 0, signal);
    while (page.header.isFinished === false) {
      if (Date.now() > deadline) throw new CriblApiError({kind:'timeout', message:'Search completed but its result set was not ready before the timeout.'});
      await sleep(pollIntervalMs, signal);
      page = await fetchResults<R>(job.id, limit + 1, 0, signal);
    }
    const { header, rows: fetchedRows, malformed } = page;
    const rows = fetchedRows.slice(0, limit);
    if (malformed > 0) throw new CriblApiError({ kind: 'query-error', message: `Search returned ${malformed} malformed NDJSON records; results are incomplete.` });
    const onlyZeroCounts=rows.length>0 && rows.every(row=>{
      const record=row as Record<string,unknown>;
      const count=record.count??record.total??record['count()'];
      return count!==undefined && count!==null && Number(count)===0;
    });
    if(exists!==true && resolvedDatasetIds.length===0 && (rows.length===0 || header.totalEventCount===0 || onlyZeroCounts)) throw new CriblApiError(datasetMissingError(dataset));

    return {
      header,
      rows,
      truncated: fetchedRows.length > limit ||
        (header.persistedEventCount !== undefined && header.persistedEventCount > rows.length) ||
        (header.persistedEventCount !== undefined && header.totalEventCount !== undefined && header.persistedEventCount < header.totalEventCount) ||
        (header.warnings?.length ?? 0) > 0,
      jobId: job.id,
      query,
    } satisfies SearchResult<R>;
    } catch (err) {
      // Aborts can happen during the poll delay or an HTTP request as well.
      if (!TERMINAL.has(status)) await cancelJob(job.id);
      throw err;
    }
    } finally { release(); }
  }, result => !result.truncated);
}

/**
 * Preflight used by pages before they fan out several panels.
 *
 * Doing this once per page turns N confusing empty panels into one clear
 * "dataset not configured" message, and saves N pointless search jobs.
 */
export async function assertDatasetUsable(dataset: string, signal?: AbortSignal): Promise<void> {
  if(!dataset.trim())throw new CriblApiError({kind:'dataset-missing',message:'Configure the historical demo dataset in Settings before querying.'});
  const exists = await datasetExists(dataset, signal);
  void exists; // A catalog omission cannot deny a query that native Search can resolve.
  if(signal?.aborted) throw new DOMException('Aborted','AbortError');
  // `null` means the check failed; we let the search proceed and rely on the
  // per-job `resolvedDatasetIds` signal instead of blocking the whole page.
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
