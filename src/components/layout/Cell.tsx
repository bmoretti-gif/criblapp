/**
 * One placement on the 12-column grid.
 *
 * The span is a data attribute rather than an inline style so the responsive
 * reflow rules in `layout.css` can override it — an inline
 * `grid-column: span 3` would beat any media query and the app would need
 * horizontal scrolling at 400% zoom (WCAG 1.4.10).
 */

import type { CellProps } from '../contracts';
import './layout.css';

export function Cell({ span = 12, children }: CellProps) {
  return (
    <div className="sf-cell" data-span={span}>
      {children}
    </div>
  );
}
