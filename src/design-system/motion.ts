/**
 * The app's single motion vocabulary.
 *
 * Every animated surface in `src/components` imports from here. The point is
 * not tidiness — it is that a spring you can grab mid-flight has to be the
 * same spring everywhere, or the app feels like two products.
 *
 * WHY SPRINGS AND NOT DURATIONS
 * -----------------------------
 * A fixed-duration CSS transition cannot be redirected: re-target it and it
 * restarts from its logical value, which shows up as a visible jump. A spring
 * animates from the *presentation* value and carries velocity through a
 * re-target, which is exactly what interruption needs. So anything a pointer
 * can touch is a spring, and CSS transitions are reserved for things a pointer
 * cannot interrupt (an opacity cross-fade, a colour change).
 *
 * WHY THESE NUMBERS
 * -----------------
 * Apple parameterises springs as damping ratio + response, not mass/stiffness.
 * Motion's `{ bounce, duration }` maps onto that pair directly:
 *
 *   damping 1.0 (no overshoot)  -> bounce: 0
 *   damping ~0.8 (slight bounce) -> bounce: 0.2
 *   response (seconds)           -> duration
 *
 * Default is critically damped, response 0.4: graceful and non-distracting.
 * Overshoot is added ONLY after a gesture that carried momentum — a flick or a
 * drag release. Overshoot on a popover that merely appeared feels wrong;
 * overshoot on a panel you threw feels right. That is the whole rule.
 */

import type { Transition } from 'motion/react';

/* ------------------------------------------------------------------ *
 * Spring presets
 * ------------------------------------------------------------------ */

/**
 * The house default. Damping 1.0, response 0.4 — Apple's "move / reposition"
 * row. Use for anything that appears, moves or resizes without the user
 * having thrown it.
 */
export const SPRING_DEFAULT: Transition = { type: 'spring', bounce: 0, duration: 0.4 };

/**
 * Snappier critically damped spring, response 0.25. For small, high-frequency
 * feedback — a press highlight, a chip toggling — where 0.4s reads as lag.
 */
export const SPRING_SNAP: Transition = { type: 'spring', bounce: 0, duration: 0.25 };

/**
 * Momentum spring. Damping ~0.8, response 0.4 — only after a flick, throw or
 * drag release, where the user's own gesture justifies the overshoot.
 */
export const SPRING_MOMENTUM: Transition = { type: 'spring', bounce: 0.2, duration: 0.4 };

/**
 * Drawer / sheet spring: damping ~0.8, response 0.3, straight off Apple's
 * drawer row. Sheets are grabbable, so they get both the bounce and the
 * shorter response.
 */
export const SPRING_DRAWER: Transition = { type: 'spring', bounce: 0.2, duration: 0.3 };

/**
 * The reduced-motion substitute: a short opacity cross-fade. Not "no
 * animation" — feedback still has to exist, it just must not translate or
 * overshoot.
 */
export const CROSS_FADE: Transition = { type: 'tween', duration: 0.14, ease: 'linear' };

/* ------------------------------------------------------------------ *
 * Reduced-motion aware helpers
 * ------------------------------------------------------------------ */

/**
 * Picks the transition to hand to Motion.
 *
 * Call it with the value from `usePrefersReducedMotion()`. When the user has
 * asked for reduced motion we return the cross-fade, which also drops any
 * overshoot the caller's spring had.
 */
export const transition = (spring: Transition, reducedMotion: boolean): Transition =>
  reducedMotion ? CROSS_FADE : spring;

/**
 * Enter/exit variants for a surface that slides in from a given edge.
 *
 * Spatial consistency (apple-design §7): the exit mirrors the entry, so a
 * panel that arrives from the right leaves to the right. Under reduced motion
 * the offset collapses to 0 and only opacity moves.
 */
export function slideFrom(
  edge: 'right' | 'left' | 'top' | 'bottom',
  distance: number,
  reducedMotion: boolean,
): { initial: Record<string, number>; animate: Record<string, number>; exit: Record<string, number> } {
  if (reducedMotion) {
    return { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } };
  }
  const axis = edge === 'left' || edge === 'right' ? 'x' : 'y';
  const sign = edge === 'right' || edge === 'bottom' ? 1 : -1;
  const offset = sign * distance;
  return {
    initial: { [axis]: offset, opacity: 0 },
    animate: { [axis]: 0, opacity: 1 },
    exit: { [axis]: offset, opacity: 0 },
  };
}

/**
 * Enter/exit for a surface anchored to its trigger — a popover growing out of
 * the button that opened it rather than out of its own centre. The caller sets
 * `transform-origin` in CSS; this only supplies the scale/opacity pair.
 *
 * "Materialize, don't just fade" (§12): scale and opacity move together so the
 * surface reads as a real material arriving.
 */
export function anchoredPop(reducedMotion: boolean): {
  initial: Record<string, number>;
  animate: Record<string, number>;
  exit: Record<string, number>;
} {
  if (reducedMotion) {
    return { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } };
  }
  return {
    initial: { opacity: 0, scale: 0.96 },
    animate: { opacity: 1, scale: 1 },
    exit: { opacity: 0, scale: 0.98 },
  };
}

/* ------------------------------------------------------------------ *
 * Press feedback
 * ------------------------------------------------------------------ */

/**
 * How far an interactive surface compresses while pressed.
 *
 * Feedback happens on pointer-DOWN, not on release (apple-design §1). Motion's
 * `whileTap` fires on pointer-down, which is why we use it rather than CSS
 * `:active` on anything that also animates — mixing the two gives two
 * competing sources of truth for the same transform.
 *
 * The value is deliberately small: at enterprise density a 0.97 scale on a
 * 96px-tall card is a lurch, 0.99 is a press.
 */
export const PRESS_SCALE = 0.99;

/** Slightly firmer press for small targets, where 0.99 is imperceptible. */
export const PRESS_SCALE_SMALL = 0.96;

/**
 * The `whileTap`/`whileHover` pair for a pressable surface. Returns `{}` under
 * reduced motion so the component falls back to its colour-only hover state,
 * which still conveys the press.
 */
export function pressable(
  reducedMotion: boolean,
  scale: number = PRESS_SCALE,
): { whileTap?: { scale: number }; transition: Transition } {
  if (reducedMotion) return { transition: CROSS_FADE };
  return { whileTap: { scale }, transition: SPRING_SNAP };
}

/* ------------------------------------------------------------------ *
 * Gesture physics
 * ------------------------------------------------------------------ */

/**
 * Apple's momentum projection, from the *Designing Fluid Interfaces* sample
 * code. Given a release velocity in px/s it returns the distance the content
 * would travel if it decelerated naturally, so a flick can be snapped to the
 * target nearest where the gesture was *going* rather than where it stopped.
 *
 * Note this is the exponential-decay form, not the textbook `v^2 / 2a`.
 */
export const projectMomentum = (velocity: number, decelerationRate = 0.998): number =>
  ((velocity / 1000) * decelerationRate) / (1 - decelerationRate);

/**
 * Progressive resistance past a boundary. A hard stop reads as "frozen";
 * continuous resistance reads as "responsive, but there is nothing more here".
 */
export const rubberband = (overshoot: number, dimension: number, constant = 0.55): number =>
  (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));

/* ------------------------------------------------------------------ *
 * Chart animation
 * ------------------------------------------------------------------ */

/**
 * ECharts animation settings.
 *
 * Charts animate on data change so the eye can follow a value moving, but the
 * animation must never delay *reading* the number: the series is drawn at its
 * final position and only the transition between old and new data is animated,
 * with no entry delay. Under reduced motion animation is off entirely —
 * a canvas cannot cross-fade a line chart meaningfully.
 */
export function chartAnimation(reducedMotion: boolean): Record<string, unknown> {
  if (reducedMotion) {
    return { animation: false, animationDurationUpdate: 0 };
  }
  return {
    animation: true,
    // Entry: short, no stagger. A 1000ms default sweep on a 60-bucket series
    // means the analyst waits a second to read a spike.
    animationDuration: 240,
    animationDelay: 0,
    animationEasing: 'cubicOut',
    // Update: slightly longer than entry because following a moving value is
    // the point, and no delay for the same reason as above.
    animationDurationUpdate: 320,
    animationDelayUpdate: 0,
    animationEasingUpdate: 'cubicInOut',
  };
}
