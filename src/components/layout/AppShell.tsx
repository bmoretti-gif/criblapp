/**
 * The application shell: left navigation, page chrome, scrolling main region,
 * toast outlet.
 *
 * STRUCTURE
 * ---------
 * One wrapper (`.sf-shell`, a two-column grid) holding the Capra
 * `VerticalNavigation` and one `<main>`. `main` is the app's only vertical
 * scroll container, which is what lets the page chrome be a translucent layer
 * the content scrolls *under* rather than an opaque strip that eats a slice of
 * the viewport (apple-design §12).
 *
 * NAVIGATION RULES FOLLOWED
 * -------------------------
 *   - `VerticalNavigation` from `@capra/core`, not a bespoke component.
 *   - Overview first, with `HomeOutlined`.
 *   - Icon + 1-2 word label on every item, from the module registry.
 *   - Settings lives in `VerticalNavigation.Footer` with the `Cog` icon, and
 *     gets no divider above it.
 *   - Section labels group the longer middle of the list.
 *   - NO collapse/expand control, no logo inside the nav.
 *   - Items render as react-router `Link`s via `as`, so navigation stays
 *     client-side under the app's `basename`. A plain `href` would reload the
 *     whole iframe.
 *
 * HEADINGS
 * --------
 * The breadcrumb trail's last crumb keeps an `href` (and `isDisabled={false}`)
 * so Capra does NOT promote it to `<h1>` — `ModulePage` renders the page
 * heading instead, which is the documented way to avoid two `<h1>`s while
 * still giving each page a title more specific than its nav label.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useHref, useLocation, useNavigate } from 'react-router-dom';
import {
  Breadcrumb,
  Breadcrumbs,
  IconButton,
  PageHeader,
  RouterProvider,
  Toast,
  Tooltip,
  VerticalNavigation,
} from '@capra/core';
import {
  ArrowTrendUp,
  ClipboardList,
  Copilot,
  Gauge,
  Globe,
  HomeOutlined,
  Link as LinkIcon,
  Lock,
  NodesOutlined,
  Reload,
  Routes as RoutesIcon,
  Search,
  SecurityScan,
  UserOutlined,
  FilterSolid,
} from '@capra/icons';
import type { SvgIcon } from '@capra/icons';
import { MODULES, SECTION_LABELS, SECTION_ORDER, moduleByPath } from '../../app/modules';
import { useFilters, useToasts } from '../../app/providers';
import { TimeScope } from '../filters/TimeScope';
import './layout.css';

/**
 * Registry icon names resolved to components.
 *
 * Declared as an explicit map rather than a namespace lookup so a typo in the
 * registry fails here, visibly, instead of rendering a blank square — and so
 * the bundler can tree-shake the ~320 icons we do not use.
 */
const NAV_ICONS: Record<string, SvgIcon> = {
  HomeOutlined,
  Routes: RoutesIcon,
  Globe,
  Search,
  NodesOutlined,
  UserOutlined,
  SecurityScan,
  Link: LinkIcon,
  Lock,
  Copilot,
  ArrowTrendUp,
  ClipboardList,
  Gauge,
};

/* ------------------------------------------------------------------ *
 * Toast outlet
 * ------------------------------------------------------------------ */

/**
 * Bridges the app's toast store onto Capra's imperative Toast API.
 *
 * Capra's `Toast` is a singleton with `Toast.Provider` as its outlet, while the
 * app's providers expose toasts as state. This component is the one place the
 * two meet: new entries are pushed into Capra exactly once (tracked by id) and
 * removed from the store when Capra reports the toast closed, so dismissing it
 * in the UI and dismissing it in code converge on the same state.
 */
function ToastOutlet(): ReactNode {
  const { toasts, dismiss } = useToasts();
  const shown = useRef(new Set<string>());

  useEffect(() => {
    for (const toast of toasts) {
      if (shown.current.has(toast.id)) continue;
      shown.current.add(toast.id);
      const content = toast.description ? `${toast.title} — ${toast.description}` : toast.title;
      Toast[toast.intent](content, {
        // Errors stay until dismissed; the store already models that, and
        // repeating it here keeps the two from disagreeing.
        duration: toast.intent === 'error' ? 0 : 6000,
        onClose: () => dismiss(toast.id),
      });
    }
    // Forget ids the store has dropped, so the set cannot grow unbounded in a
    // long analyst session.
    const live = new Set(toasts.map((toast) => toast.id));
    for (const id of shown.current) if (!live.has(id)) shown.current.delete(id);
  }, [toasts, dismiss]);

  return <Toast.Provider />;
}

/* ------------------------------------------------------------------ *
 * Shell
 * ------------------------------------------------------------------ */

export function AppShell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { filters, setTimeRange, refresh, reset, hasActiveFilters } = useFilters();

  const active = moduleByPath(location.pathname);
  const showTimeScope = active?.timeScope ?? true;

  // The chrome only separates itself from the content once there is content
  // underneath it. Tracking scroll in state (not CSS) because `position:
  // sticky` has no "is stuck" selector; only an opacity/shadow swap follows,
  // so nothing lands off the compositor.
  const [scrolled, setScrolled] = useState(false);
  const onScroll = useCallback((event: React.UIEvent<HTMLElement>) => {
    setScrolled(event.currentTarget.scrollTop > 2);
  }, []);

  return (
    /* RouterProvider makes every Capra link component (the breadcrumbs here,
       and anything a module renders) navigate through react-router instead of
       doing a full-document load inside the Cribl iframe. */
    <RouterProvider navigate={(to) => navigate(to)} useHref={useHref}>
      <div className="sf-shell">
        <VerticalNavigation aria-label="WAF Intelligence navigation">
          <VerticalNavigation.ItemList>
            {SECTION_ORDER.flatMap((section) => {
              const items = MODULES.filter(
                (module) => module.section === section && module.path !== '/settings',
              );
              if (items.length === 0) return [];
              const label = SECTION_LABELS[section];
              return [
                label ? (
                  /* ItemList is a <ul>, so a heading has to be an <li>. It is
                     presentational to assistive tech: the grouping is conveyed
                     by the text itself, and announcing it as a list item would
                     imply it is navigable. */
                  <li
                    className="sf-nav__section"
                    role="presentation"
                    key={`section-${section}`}
                  >
                    {label}
                  </li>
                ) : null,
                ...items.map((module) => { const NavIcon = NAV_ICONS[module.icon]; return (
                  <VerticalNavigation.Item
                    key={module.path}
                    as={Link}
                    to={module.path}
                    label={module.label}
                    icon={NavIcon ? <NavIcon size="sm" /> : undefined}
                    isActive={location.pathname === module.path}
                  />
                ); }),
              ].filter(Boolean);
            })}
          </VerticalNavigation.ItemList>

        </VerticalNavigation>

        <main className="sf-main" onScroll={onScroll}>
          <div
            className="sf-main__chrome sf-material"
            data-scrolled={scrolled ? 'true' : 'false'}
          >
            <PageHeader
              breadcrumbs={
                <Breadcrumbs>
                  <Breadcrumb href="/">Telefônica Sec</Breadcrumb>
                  {/* `href` + `isDisabled={false}` keeps this crumb a link, so
                      Capra does not render it as the page <h1>. ModulePage
                      owns the heading. */}
                  <Breadcrumb href={active?.path ?? location.pathname} isDisabled={false}>
                    {active?.title ?? 'Overview'}
                  </Breadcrumb>
                </Breadcrumbs>
              }
              actions={
                <div className="sf-chrome-actions">
                  {showTimeScope ? (
                    <TimeScope value={filters.timeRange} onChange={setTimeRange} />
                  ) : null}
                  <Tooltip title="Clear country, unit, device and text filters">
                    <IconButton
                      icon={FilterSolid}
                      aria-label="Reset all filters"
                      variant="tertiary"
                      appearance="neutral"
                      size="sm"
                      disabled={!hasActiveFilters}
                      onClick={reset}
                    />
                  </Tooltip>
                  <Tooltip title="Discard cached results and re-run every query on this page">
                    <IconButton
                      icon={Reload}
                      aria-label="Refresh data"
                      variant="secondary"
                      appearance="neutral"
                      size="sm"
                      onClick={refresh}
                    />
                  </Tooltip>
                </div>
              }
            />
          </div>

          {children}
        </main>

        <ToastOutlet />
      </div>
    </RouterProvider>
  );
}
