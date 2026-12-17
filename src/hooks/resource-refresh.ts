/** Periodic refresh starts only after the previous resource has settled. */
export function scheduleResourceRefresh(status: string, intervalMs: number | null, reload: () => void): () => void {
  if (!intervalMs || intervalMs < 15_000 || status === 'loading' || status === 'idle') return () => {};
  const timer = setTimeout(reload, intervalMs);
  return () => clearTimeout(timer);
}
