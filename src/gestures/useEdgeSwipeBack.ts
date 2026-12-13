/**
 * Edge swipe back, as on iOS: a touch that starts at the left edge and moves right drags the layer with
 * the finger; letting go past a third of the width (or with a flick) completes the back navigation.
 * Mouse and pen are ignored, and a mostly vertical start is left to scrolling. App-only, kit candidate.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { createVelocityTracker, DRAG_SLOP_PX, listenPointer, settleTransform, type SettleHandle } from './gestureMath';

/** Touches must start this close to the left edge (px). */
const EDGE_ZONE_PX = 28;
const COMMIT_RATIO = 0.33;
/** px/ms: a flick this fast commits even when short. */
const COMMIT_VELOCITY = 0.45;

export function useEdgeSwipeBack(layerRef: RefObject<HTMLElement | null>, onBack: () => void) {
  const onBackRef = useRef(onBack);
  useEffect(() => {
    onBackRef.current = onBack;
  });

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const tracker = createVelocityTracker();
    let start: { x: number; y: number; id: number } | null = null;
    let dragging = false;
    let committing = false;
    let settle: SettleHandle | null = null;

    const onDown = (event: PointerEvent) => {
      if (start || event.pointerType !== 'touch') return;
      const offsetX = event.clientX - layer.getBoundingClientRect().left;
      if (offsetX < 0 || offsetX > EDGE_ZONE_PX) return;
      start = { x: event.clientX, y: event.clientY, id: event.pointerId };
      dragging = false;
      tracker.reset();
      tracker.add(event.clientX, event.clientY);
    };

    const onMove = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (!dragging) {
        if (Math.abs(dy) > DRAG_SLOP_PX && Math.abs(dy) > Math.abs(dx)) {
          start = null;
          return;
        }
        if (dx < DRAG_SLOP_PX) return;
        const pending = settle;
        settle = null;
        if (committing) {
          pending?.finish();
          start = null;
          return;
        }
        dragging = true;
        pending?.finish();
        layer.setPointerCapture(event.pointerId);
      }
      tracker.add(event.clientX, event.clientY);
      layer.style.transition = 'none';
      layer.style.transform = `translate3d(${Math.max(0, dx)}px, 0, 0)`;
    };

    const onUp = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      start = null;
      if (!dragging) return;
      dragging = false;
      const width = layer.getBoundingClientRect().width;
      const commit = event.type === 'pointerup' && (dx > width * COMMIT_RATIO || tracker.velocity().x > COMMIT_VELOCITY);
      if (commit) {
        committing = true;
        settle = settleTransform(layer, `translate3d(${width}px, 0, 0)`, () => {
          committing = false;
          settle = null;
          onBackRef.current();
        });
      } else {
        settle = settleTransform(layer, 'translate3d(0, 0, 0)', () => {
          settle = null;
          layer.style.transform = '';
        });
      }
    };

    const unlisten = listenPointer(layer, {
      down: onDown,
      move: onMove,
      up: onUp,
    });
    return () => {
      settle?.();
      settle = null;
      committing = false;
      unlisten();
    };
  }, [layerRef]);
}
