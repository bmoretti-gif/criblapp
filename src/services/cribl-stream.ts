/**
 * Cribl Stream configuration reader — routes, pipelines, outputs, groups.
 *
 * Strictly read-only. The app never writes Stream configuration: optimization
 * is analysis and simulation, and activating a filter stays a deliberate human
 * action in Stream itself. `config/policies.yml` declares GET only for these
 * paths, so a write would fail with 403 even if someone added one by mistake.
 *
 * Verified live:
 *   GET /api/v1/master/groups              -> { items: [{ id }] }
 *   GET /api/v1/products/stream/groups     -> { items: [{ id, workerCount }] }
 *   GET /api/v1/m/{group}/routes           -> { items: [{ routes: [ ... ] }] }
 *   GET /api/v1/m/{group}/pipelines        -> { items: [{ id, conf }] }
 *
 * Note the routes shape: `items` holds ONE object whose `routes` array is the
 * ordered route table, not a list of routes. Getting that wrong yields an empty
 * inventory with no error.
 */

import { request, responseCache } from './api';
import type { StreamPipeline, StreamPipelineFunction, StreamRoute, WorkerGroup } from '../types';

/** Groups that are not Stream worker groups and have no route table. */
const NON_STREAM_GROUP = /(_fleet|_search|_outpost)$/;

interface GroupsResponse {
  items?: Array<{ id?: string; name?: string; workerCount?: number; type?: string }>;
}

/**
 * Lists Stream worker groups.
 *
 * Prefers `/products/stream/groups` (which knows worker counts) and falls back
 * to `/master/groups` filtered to Stream-shaped ids, so the app still works on
 * deployments where the product endpoint is unavailable.
 */
export async function listWorkerGroups(signal?: AbortSignal): Promise<WorkerGroup[]> {
  return responseCache.run('stream:groups', 300_000, async () => {
    try {
      const res = await request<GroupsResponse>('/products/stream/groups', { signal });
      const groups = (res.items ?? [])
        .filter((g): g is { id: string } & typeof g => typeof g.id === 'string')
        .map((g) => ({
          id: g.id,
          name: g.name ?? g.id,
          workerCount: g.workerCount,
          type: g.type,
        }));
      if (groups.length) return groups;
    } catch {
      /* fall through to the leader endpoint */
    }

    const res = await request<GroupsResponse>('/master/groups', { signal });
    return (res.items ?? [])
      .filter((g): g is { id: string } & typeof g => typeof g.id === 'string')
      .filter((g) => !NON_STREAM_GROUP.test(g.id))
      .map((g) => ({ id: g.id, name: g.name ?? g.id, type: g.type }));
  });
}

interface RoutesResponse {
  items?: Array<{
    id?: string;
    routes?: Array<{
      id?: string;
      name?: string;
      pipeline?: string;
      output?: string;
      filter?: string;
      disabled?: boolean;
      final?: boolean;
      description?: string;
    }>;
  }>;
}

/** Reads one group's route table, in evaluation order. */
export async function listRoutes(group: string, signal?: AbortSignal): Promise<StreamRoute[]> {
  return responseCache.run(`stream:routes:${group}`, 120_000, async () => {
    const res = await request<RoutesResponse>(
      `/m/${encodeURIComponent(group)}/routes`,
      { signal },
    );
    const table = res.items?.[0]?.routes ?? [];
    return table
      .filter((r): r is { id: string } & typeof r => typeof r.id === 'string')
      .map((r) => ({
        id: r.id,
        name: r.name ?? r.id,
        pipeline: r.pipeline,
        output: r.output,
        filter: r.filter,
        disabled: r.disabled ?? false,
        final: r.final,
        description: r.description,
        group,
      }));
  });
}

/** Reads route tables across several groups, tolerating per-group failures. */
export async function listRoutesForGroups(
  groups: string[],
  signal?: AbortSignal,
): Promise<{ routes: StreamRoute[]; failures: Array<{ group: string; message: string }> }> {
  const settled = await Promise.allSettled(groups.map((g) => listRoutes(g, signal)));
  const routes: StreamRoute[] = [];
  const failures: Array<{ group: string; message: string }> = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') routes.push(...result.value);
    else failures.push({ group: groups[index], message: String(result.reason) });
  });
  return { routes, failures };
}

interface PipelinesResponse {
  items?: Array<{
    id?: string;
    conf?: {
      description?: string;
      functions?: Array<{
        id?: string;
        filter?: string;
        disabled?: boolean;
        final?: boolean;
        description?: string;
        conf?: Record<string, unknown>;
      }>;
    };
  }>;
}

/**
 * Reads a group's pipelines, including each function's configuration.
 *
 * The Governance module uses this to show which optimization rules exist and
 * whether they are enabled — evidence that original data is preserved, rather
 * than a claim that it is.
 */
export async function listPipelines(group: string, signal?: AbortSignal): Promise<StreamPipeline[]> {
  return responseCache.run(`stream:pipelines:${group}`, 120_000, async () => {
    const res = await request<PipelinesResponse>(
      `/m/${encodeURIComponent(group)}/pipelines`,
      { signal },
    );
    return (res.items ?? [])
      .filter((p): p is { id: string } & typeof p => typeof p.id === 'string')
      .map((p) => {
        const functions: StreamPipelineFunction[] = (p.conf?.functions ?? [])
          .filter((f): f is { id: string } & typeof f => typeof f.id === 'string')
          .map((f) => ({
            id: f.id,
            filter: f.filter,
            disabled: f.disabled ?? false,
            final: f.final,
            description: f.description,
            conf: f.conf,
          }));
        return {
          id: p.id,
          description: p.conf?.description,
          functionCount: functions.length,
          functions,
          group,
        };
      });
  });
}

interface OutputsResponse {
  items?: Array<{ id?: string; type?: string; disabled?: boolean }>;
}

export interface StreamOutput {
  id: string;
  type?: string;
  disabled?: boolean;
  group: string;
}

/**
 * Reads a group's destinations, used to identify original/optimized outputs.
 *
 * Note the path: destinations live at `/m/{group}/system/outputs`, NOT
 * `/m/{group}/outputs` (which returns a non-JSON 404 body). Verified live —
 * `/m/Lab/system/outputs` returns 5 destinations while `/m/Lab/outputs` does
 * not parse. So the "`/system/` paths are never group-contextual" rule has
 * exceptions: `/system/metrics/*` is Leader-level, but `/system/outputs` is
 * group-scoped. Both forms are declared in config/policies.yml accordingly.
 */
export async function listOutputs(group: string, signal?: AbortSignal): Promise<StreamOutput[]> {
  return responseCache.run(`stream:outputs:${group}`, 120_000, async () => {
    const res = await request<OutputsResponse>(
      `/m/${encodeURIComponent(group)}/system/outputs`,
      { signal },
    );
    return (res.items ?? [])
      .filter((o): o is { id: string } & typeof o => typeof o.id === 'string')
      .map((o) => ({ id: o.id, type: o.type, disabled: o.disabled, group }));
  });
}

/* ------------------------------------------------------------------ *
 * Optimization-rule introspection
 * ------------------------------------------------------------------ */

/**
 * Functions that reduce or discard data. Used by Governance to list what a
 * pipeline actually does, and to confirm no unrestricted Drop is in place.
 */
const REDUCING_FUNCTIONS = new Set([
  'drop',
  'sampling',
  'suppress',
  'dynamic_sampling',
  'aggregation',
  'eval',
  'mask',
  'serialize',
  'flatten',
]);

export interface PipelineRuleSummary {
  pipeline: string;
  group: string;
  functionId: string;
  description?: string;
  filter?: string;
  enabled: boolean;
  /** True for a Drop with no filter — would discard everything. */
  unrestrictedDrop: boolean;
  conf?: Record<string, unknown>;
}

/**
 * Summarizes the data-reducing functions in a set of pipelines.
 *
 * `unrestrictedDrop` is called out because the reference lab pipeline
 * deliberately avoided one; the app should be able to show that this is still
 * true rather than asserting it.
 */
export function summarizeReducingRules(pipelines: StreamPipeline[]): PipelineRuleSummary[] {
  const rules: PipelineRuleSummary[] = [];
  for (const pipeline of pipelines) {
    for (const fn of pipeline.functions) {
      if (!REDUCING_FUNCTIONS.has(fn.id)) continue;
      const filter = fn.filter?.trim();
      rules.push({
        pipeline: pipeline.id,
        group: pipeline.group,
        functionId: fn.id,
        description: fn.description,
        filter: fn.filter,
        enabled: !fn.disabled,
        unrestrictedDrop:
          fn.id === 'drop' && !fn.disabled && (!filter || filter === 'true'),
        conf: fn.conf,
      });
    }
  }
  return rules;
}

/* ------------------------------------------------------------------ *
 * Platform identity
 * ------------------------------------------------------------------ */

interface SystemInfoResponse {
  items?: Array<Record<string, unknown>>;
}

/** Reads `/system/info`, used by the diagnostics panel to prove connectivity. */
export async function getSystemInfo(signal?: AbortSignal): Promise<Record<string, unknown> | null> {
  try {
    const res = await request<SystemInfoResponse>('/system/info', { signal });
    return res.items?.[0] ?? null;
  } catch {
    return null;
  }
}
