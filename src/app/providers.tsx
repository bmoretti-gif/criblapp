/**
 * App-wide providers: host theme, settings, global filters, toasts.
 *
 * Owned by the orchestrator. Feature modules consume these through the hooks
 * exported here and never create their own global state.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { invalidateCache } from '../services/api';
import { setDisplayLocale } from '../utils/format';
import { loadSettings, saveSettings } from '../services/configuration';
import { effectiveSettings } from '../services/demo';
import { DEMO_PROFILE } from '../config/demo-profile';
import { DEFAULT_SETTINGS, EMPTY_FILTERS } from '../types';
import type { AppError, AppSettings, GlobalFilters, TimeRange } from '../types';

/* ------------------------------------------------------------------ *
 * Host theme
 * ------------------------------------------------------------------ */

export type HostTheme = 'light' | 'dark';

const ThemeContext = createContext<HostTheme>('dark');

/** The Cribl shell owns the theme; we only listen. Never add a switcher. */
export const useHostTheme = (): HostTheme => useContext(ThemeContext);

/**
 * Applies the shell's theme to the document and exposes it to React.
 *
 * Charts need the value in JS (canvas cannot read CSS tokens), which is why
 * this is a context and not only a body class.
 */
function ThemeProvider({ children }: { children: ReactNode }): ReactNode {
  const [theme, setTheme] = useState<HostTheme>(() =>
    document.body.classList.contains('dark') ? 'dark' : initialThemeHint(),
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const data = event.data as { type?: string; theme?: HostTheme } | null;
      if (data?.type !== 'CRIBL_APP_LAYOUT') return;
      if (data.theme !== 'light' && data.theme !== 'dark') return;
      document.body.classList.toggle('dark', data.theme === 'dark');
      setTheme(data.theme);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

/**
 * First-paint hint only. The host points `prefers-color-scheme` at the Cribl
 * theme, but it does not reflect a later toggle, so it is never authoritative.
 */
function initialThemeHint(): HostTheme {
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  if (dark) document.body.classList.add('dark');
  return dark ? 'dark' : 'light';
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

interface SettingsContextValue {
  configuredSettings: AppSettings;
  settings: AppSettings;
  /** True until the first KV read resolves. */
  loading: boolean;
  /** Set when settings could not be persisted or read. */
  error?: AppError;
  /** Merges a patch, persists it, and updates every consumer. */
  update: (patch: Partial<AppSettings>) => Promise<void>;
  /** Restores defaults. Persisted like any other change. */
  reset: () => Promise<void>;
  saving: boolean;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used inside <AppProviders>');
  return ctx;
}

function SettingsProvider({ children }: { children: ReactNode }): ReactNode {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<AppError | undefined>();
  const settingsRef = useRef(settings);
  const writeQueue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => { setDisplayLocale(settings.locale); document.documentElement.lang=settings.locale; }, [settings.locale]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    loadSettings(controller.signal)
      .then(({ settings: loaded, error: loadError }) => {
        if (!active) return;
        setSettings(loaded);
        settingsRef.current = loaded;
        setError(loadError);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const update = useCallback(async (patch: Partial<AppSettings>) => {
    setSaving(true);
    // Optimistic: the UI must respond on the interaction, not after a round
    // trip. A failed write surfaces as an error and the value stays visible,
    // because silently reverting a user's typing is worse than a warning.
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    try {
      const write = writeQueue.current.catch(() => undefined).then(() => saveSettings(next));
      writeQueue.current = write;
      await write;
      setError(undefined);
      // Settings changes invalidate every cached answer.
      invalidateCache();
    } catch (err) {
      setError({
        kind: 'unknown',
        message: 'Settings could not be saved to the Cribl KV store.',
        detail: String(err),
        remedy: 'Your changes apply to this session only. Retry, or check app permissions.',
      });
    } finally {
      setSaving(false);
    }
  }, []);

  const reset = useCallback(async () => {
    await update(DEFAULT_SETTINGS);
  }, [update]);

  const value = useMemo<SettingsContextValue>(
    () => ({ settings:effectiveSettings(settings), configuredSettings:settings, loading, error, update, reset, saving }),
    [settings, loading, error, update, reset, saving],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

/* ------------------------------------------------------------------ *
 * Global filters
 * ------------------------------------------------------------------ */

interface FiltersContextValue {
  filters: GlobalFilters;
  setTimeRange: (range: TimeRange) => void;
  setFilter: <K extends keyof GlobalFilters>(key: K, value: GlobalFilters[K]) => void;
  reset: () => void;
  /** Bumped by the Refresh control; include it in panel deps to force a refetch. */
  refreshNonce: number;
  refresh: () => void;
  /** True when any filter other than the time range is active. */
  hasActiveFilters: boolean;
}

const FiltersContext = createContext<FiltersContextValue | null>(null);

export function useFilters(): FiltersContextValue {
  const ctx = useContext(FiltersContext);
  if (!ctx) throw new Error('useFilters must be used inside <AppProviders>');
  return ctx;
}

/**
 * Filters are shared across modules so that drilling from Overview into
 * Investigation keeps the analyst's context. They are intentionally NOT
 * persisted: a stale country filter silently applied on next login would make
 * every number wrong in a way nobody would notice.
 */
function FiltersProvider({ children }: { children: ReactNode }): ReactNode {
  const { settings, loading } = useSettings();
  const [filters, setFilters] = useState<GlobalFilters>(EMPTY_FILTERS);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const appliedDefault = useRef(false);
  const previousDemo=useRef<boolean|null>(null);
  const liveRange=useRef<TimeRange|null>(null);

  // Adopt the configured default range once settings arrive.
  useEffect(() => {
    if (loading || appliedDefault.current) return;
    appliedDefault.current = true;
    setFilters((previous) => ({ ...previous, timeRange: settings.defaultTimeRange }));
  }, [loading, settings.defaultTimeRange]);
  useEffect(()=>{
    if(loading)return;
    if(previousDemo.current===settings.demo.enabled)return;
    if(settings.demo.enabled){
      liveRange.current=previousDemo.current===null?settings.defaultTimeRange:filters.timeRange;
      setFilters({...EMPTY_FILTERS,timeRange:DEMO_PROFILE.timeRange});
    }else if(previousDemo.current===true){
      setFilters({...EMPTY_FILTERS,timeRange:liveRange.current??settings.defaultTimeRange});
    }
    previousDemo.current=settings.demo.enabled;
  },[loading,settings.demo.enabled,settings.defaultTimeRange,filters.timeRange]);

  const setTimeRange = useCallback((timeRange: TimeRange) => {
    setFilters((previous) => ({ ...previous, timeRange }));
  }, []);

  const setFilter = useCallback(
    <K extends keyof GlobalFilters>(key: K, value: GlobalFilters[K]) => {
      setFilters((previous) => ({ ...previous, [key]: value }));
    },
    [],
  );

  const reset = useCallback(() => {
    setFilters((previous) => ({ ...EMPTY_FILTERS, timeRange: previous.timeRange }));
  }, []);

  const refresh = useCallback(() => {
    invalidateCache();
    setRefreshNonce((n) => n + 1);
  }, []);

  const hasActiveFilters =
    filters.country !== null ||
    filters.region !== null ||
    filters.unitId !== null ||
    filters.devid !== null ||
    Boolean(filters.search);

  const value = useMemo<FiltersContextValue>(
    () => ({ filters: {...filters, importSourceSha256: settings.demo.enabled ? DEMO_PROFILE.sha256 : null}, setTimeRange, setFilter, reset, refreshNonce, refresh, hasActiveFilters }),
    [filters, settings.demo.enabled, setTimeRange, setFilter, reset, refreshNonce, refresh, hasActiveFilters],
  );

  return <FiltersContext.Provider value={value}>{children}</FiltersContext.Provider>;
}

/* ------------------------------------------------------------------ *
 * Toasts
 * ------------------------------------------------------------------ */

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  intent: 'info' | 'success' | 'warning' | 'error';
}

interface ToastContextValue {
  toasts: ToastMessage[];
  push: (toast: Omit<ToastMessage, 'id'>) => void;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToasts(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToasts must be used inside <AppProviders>');
  return ctx;
}

function ToastProvider({ children }: { children: ReactNode }): ReactNode {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((previous) => previous.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (toast: Omit<ToastMessage, 'id'>) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((previous) => [...previous, { ...toast, id }]);
      // Errors stay until dismissed; transient confirmations time out.
      if (toast.intent !== 'error') {
        setTimeout(() => dismiss(id), 5_000);
      }
    },
    [dismiss],
  );

  const value = useMemo<ToastContextValue>(() => ({ toasts, push, dismiss }), [toasts, push, dismiss]);

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

/* ------------------------------------------------------------------ *
 * Reduced motion
 * ------------------------------------------------------------------ */

/**
 * Reactive `prefers-reduced-motion`. Components use this to swap a spring for
 * a short cross-fade rather than dropping feedback entirely.
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return;
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/* ------------------------------------------------------------------ *
 * Composition
 * ------------------------------------------------------------------ */

export function AppProviders({ children }: { children: ReactNode }): ReactNode {
  return (
    <ThemeProvider>
      <SettingsProvider>
        <FiltersProvider>
          <ToastProvider>{children}</ToastProvider>
        </FiltersProvider>
      </SettingsProvider>
    </ThemeProvider>
  );
}
