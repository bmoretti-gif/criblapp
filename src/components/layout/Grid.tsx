/**
 * The Capra 12-column grid.
 *
 * Exists as a component so no module hand-rolls the track definition: the
 * Overview template fixes 12 fluid columns with 16px gutters and 16px inline
 * padding, and a module that writes its own `grid-template-columns` is a
 * module that will drift. Children must be `Cell`s.
 */

import type { GridProps } from '../contracts';
import './layout.css';

export function Grid({ children }: GridProps) {
  return <div className="sf-grid">{children}</div>;
}
