import type { CriblTime } from '../types';

/** App absolute bounds are milliseconds; this Search endpoint requires Unix seconds. */
export function searchTime(value: CriblTime): CriblTime {
  if (typeof value === 'string' && (value==='now' || /^[+-]\d/.test(value))) return value;
  const milliseconds=typeof value==='number' ? value : Date.parse(value);
  const date=new Date(milliseconds);
  if(!Number.isFinite(date.getTime())) throw Error('Invalid absolute Search time');
  return milliseconds / 1000;
}
export function searchTimezone(value: string = 'Local'): string {
  return value==='Local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : value;
}

/** Fixed windows ending at least five minutes ago can reuse completed reads
 * for five minutes. Live/relative windows retain the one-minute freshness. */
export function searchCacheTtl(earliest: CriblTime, latest: CriblTime, now = Date.now()): number {
  const start = searchTime(earliest), end = searchTime(latest);
  return typeof start === 'number' && typeof end === 'number' && start <= end &&
    end * 1000 <= now - 300_000 ? 300_000 : 60_000;
}

/** Fixed past windows refresh on demand; live windows follow Settings. */
export function searchRefreshInterval(earliest: CriblTime, latest: CriblTime, interval: number | null, now = Date.now()): number | null {
  return searchCacheTtl(earliest, latest, now) === 300_000 ? null : interval;
}
