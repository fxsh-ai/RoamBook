/** Shared math for the app's touch gestures (edge swipe back, photo pager, pinch zoom). App-only, kit candidate. */

/** Movement (px) before a touch counts as a drag in some direction rather than a tap. */
export const DRAG_SLOP_PX = 8;

/** Tracks recent pointer positions to measure release velocity in px/ms. */
export function createVelocityTracker(windowMs = 80) {
  let samples: { t: number; x: number; y: number }[] = [];
  return {
    reset() {
      samples = [];
    },
    add(x: number, y: number, t = performance.now()) {
      samples.push({ t, x, y });
      samples = samples.filter((s) => t - s.t <= windowMs);
    },
    velocity(): { x: number; y: number } {
      const first = samples[0];
      const last = samples[samples.length - 1];
      if (!first || !last || last.t === first.t) return { x: 0, y: 0 };
      const dt = last.t - first.t;
      return { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt };
    },
  };
}

/** iOS-style resistance past an edge: movement shrinks the further it goes. */
export function rubberBand(overshoot: number, dimension: number, constant = 0.55): number {
  const sign = Math.sign(overshoot);
  const abs = Math.abs(overshoot);
  return sign * (1 - 1 / ((abs * constant) / dimension + 1)) * dimension;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const SETTLE_FALLBACK_MS = 400;

export interface SettleHandle {
  (): void;
  finish: () => void;
}

/**
 * Animates an element's transform to `target` with a CSS transition, then clears the transition.
 * Resolves when done (at once under reduced motion). Calling the returned handle cancels without
 * running `onDone` (for unmount); `.finish()` applies the final transform and runs `onDone` now.
 */
export function settleTransform(el: HTMLElement, target: string, onDone?: () => void): SettleHandle {
  if (prefersReducedMotion()) {
    el.style.transition = 'none';
    el.style.transform = target;
    onDone?.();
    const noop = () => {};
    return Object.assign(noop, { finish: noop });
  }
  el.style.transition = 'transform var(--duration-slow) var(--ease-out)';
  el.style.transform = target;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    el.style.transition = '';
    el.style.transform = target;
    el.removeEventListener('transitionend', onTransitionEnd);
    window.clearTimeout(fallback);
    onDone?.();
  };
  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.target !== el || event.propertyName !== 'transform') return;
    finish();
  };
  // transitionend never fires if the target equals the current transform.
  const fallback = window.setTimeout(finish, SETTLE_FALLBACK_MS);
  el.addEventListener('transitionend', onTransitionEnd);
  const cancel = () => {
    if (done) return;
    done = true;
    el.removeEventListener('transitionend', onTransitionEnd);
    window.clearTimeout(fallback);
  };
  return Object.assign(cancel, { finish });
}

/** Wires one element's drag lifecycle (cancel ends like up) and returns the disposer. */
export function listenPointer(
  el: HTMLElement,
  handlers: {
    down: (e: PointerEvent) => void;
    move: (e: PointerEvent) => void;
    up: (e: PointerEvent) => void;
  },
): () => void {
  const pairs: [string, (e: PointerEvent) => void][] = [
    ['pointerdown', handlers.down],
    ['pointermove', handlers.move],
    ['pointerup', handlers.up],
    ['pointercancel', handlers.up],
  ];
  for (const [type, fn] of pairs) el.addEventListener(type, fn as EventListener);
  return () => {
    for (const [type, fn] of pairs) el.removeEventListener(type, fn as EventListener);
  };
}
