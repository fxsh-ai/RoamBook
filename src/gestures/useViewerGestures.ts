/**
 * Gesture engine for the full-screen photo viewer: swipe sideways to page, pull down to close,
 * pinch or double-tap to zoom, drag to pan while zoomed, ctrl+wheel (trackpad pinch) to zoom.
 * It writes transforms straight to the DOM so a drag never waits on a React render.
 */
import { useEffect, type RefObject } from 'react';
import { clamp, createVelocityTracker, DRAG_SLOP_PX, listenPointer, rubberBand, settleTransform, type SettleHandle } from './gestureMath';

const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_MS = 280;
const DOUBLE_TAP_SLOP_PX = 24;
const PAGE_COMMIT_RATIO = 0.2;
const PAGE_COMMIT_VELOCITY = 0.35;
const DISMISS_COMMIT_PX = 110;
const DISMISS_COMMIT_VELOCITY = 0.6;
/** How much the photo shrinks over a full-height pull. */
const DISMISS_SHRINK = 0.35;
/** Ctrl+wheel delta that zooms by a factor of e. */
const WHEEL_ZOOM_DIVISOR = 100;
/** The backdrop is fully gone halfway through a full-height pull. */
const DISMISS_FADE_RATE = 2;
/** A pinch released this close to 1x snaps back to fit. */
const ZOOM_SNAP_BACK_BELOW = 1.05;
const PAGE_EVENT = 'roambook:page';

const GESTURE = {
  idle: 'idle',
  pending: 'pending',
  page: 'page',
  dismiss: 'dismiss',
  pan: 'pan',
  pinch: 'pinch',
} as const;
type Gesture = (typeof GESTURE)[keyof typeof GESTURE];

export interface ViewerLatest {
  index: number;
  count: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}

interface ViewerRefs {
  rootRef: RefObject<HTMLDivElement | null>;
  trackRef: RefObject<HTMLDivElement | null>;
  backdropRef: RefObject<HTMLDivElement | null>;
  currentImageRef: RefObject<HTMLImageElement | null>;
  latest: RefObject<ViewerLatest>;
}

export function useViewerGestures({ rootRef, trackRef, backdropRef, currentImageRef, latest }: ViewerRefs, index: number) {
  useEffect(() => {
    const root = rootRef.current;
    const track = trackRef.current;
    const backdrop = backdropRef.current;
    if (!root || !track || !backdrop) return;

    const pointers = new Map<number, { x: number; y: number }>();
    const tracker = createVelocityTracker();
    let mode: Gesture = GESTURE.idle;
    let start = { x: 0, y: 0 };
    let zoom = { scale: 1, x: 0, y: 0 };
    let pinch = { distance: 1, scale: 1, x: 0, y: 0, midX: 0, midY: 0 };
    let lastTap = { t: 0, x: 0, y: 0 };
    const settles: SettleHandle[] = [];
    const finishSettles = () => {
      for (const settle of settles.splice(0)) settle.finish();
    };
    const cancelSettles = () => {
      for (const settle of settles.splice(0)) settle();
    };

    const image = () => currentImageRef.current;
    const center = () => {
      const rect = root.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        width: rect.width,
        height: rect.height,
      };
    };
    const writeZoom = () => {
      const img = image();
      if (!img) return;
      img.style.transition = 'none';
      img.style.transform = `translate3d(${zoom.x}px, ${zoom.y}px, 0) scale(${zoom.scale})`;
    };
    const resetZoom = (animated: boolean) => {
      zoom = { scale: 1, x: 0, y: 0 };
      const img = image();
      if (!img) return;
      if (animated) settles.push(settleTransform(img, 'translate3d(0, 0, 0) scale(1)'));
      else img.style.transform = '';
    };
    /** Keeps a zoomed photo from being dragged past its own edges. */
    const clampPan = () => {
      const { width, height } = center();
      const maxX = (width * (zoom.scale - 1)) / 2;
      const maxY = (height * (zoom.scale - 1)) / 2;
      zoom.x = clamp(zoom.x, -maxX, maxX);
      zoom.y = clamp(zoom.y, -maxY, maxY);
    };
    const midpoint = () => {
      const [a, b] = [...pointers.values()];
      if (!a || !b) return { x: 0, y: 0, distance: 1 };
      return {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      };
    };

    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('button')) return;
      finishSettles();
      root.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size >= 2) {
        if (mode !== GESTURE.pinch) {
          const mid = midpoint();
          pinch = {
            distance: mid.distance,
            scale: zoom.scale,
            x: zoom.x,
            y: zoom.y,
            midX: mid.x,
            midY: mid.y,
          };
          mode = GESTURE.pinch;
          track.style.transition = '';
          track.style.transform = '';
          backdrop.style.transition = '';
          backdrop.style.opacity = '1';
          writeZoom();
        }
        return;
      }
      start = { x: event.clientX, y: event.clientY };
      tracker.reset();
      tracker.add(event.clientX, event.clientY);
      mode = GESTURE.pending;
    };

    const onMove = (event: PointerEvent) => {
      const pointer = pointers.get(event.pointerId);
      if (!pointer) return;
      const previous = { ...pointer };
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      tracker.add(event.clientX, event.clientY);
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const { width, height, x: cx, y: cy } = center();

      if (mode === GESTURE.pinch) {
        const mid = midpoint();
        const scale = clamp((pinch.scale * mid.distance) / pinch.distance, 1, MAX_SCALE);
        // Keep the photo point that started under the fingers under them as they spread and move.
        const qx = (pinch.midX - cx - pinch.x) / pinch.scale;
        const qy = (pinch.midY - cy - pinch.y) / pinch.scale;
        zoom = {
          scale,
          x: mid.x - cx - qx * scale,
          y: mid.y - cy - qy * scale,
        };
        clampPan();
        writeZoom();
        return;
      }
      if (mode === GESTURE.pan) {
        zoom.x += event.clientX - previous.x;
        zoom.y += event.clientY - previous.y;
        clampPan();
        writeZoom();
        return;
      }
      if (mode === GESTURE.pending) {
        if (Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
        if (zoom.scale > 1) {
          mode = GESTURE.pan;
          zoom.x += dx;
          zoom.y += dy;
          clampPan();
          writeZoom();
          return;
        }
        mode = Math.abs(dx) > Math.abs(dy) ? GESTURE.page : dy > 0 ? GESTURE.dismiss : GESTURE.idle;
      }
      if (mode === GESTURE.page) {
        const { index: i, count } = latest.current;
        const atEdge = (dx > 0 && i === 0) || (dx < 0 && i === count - 1);
        const offset = atEdge ? rubberBand(dx, width) : dx;
        track.style.transition = 'none';
        track.style.transform = `translate3d(${offset}px, 0, 0)`;
        return;
      }
      if (mode === GESTURE.dismiss) {
        const pull = Math.max(0, dy);
        const progress = Math.min(1, pull / height);
        const img = image();
        if (img) {
          img.style.transition = 'none';
          img.style.transform = `translate3d(${dx}px, ${pull}px, 0) scale(${1 - progress * DISMISS_SHRINK})`;
        }
        backdrop.style.transition = 'none';
        backdrop.style.opacity = String(1 - progress * DISMISS_FADE_RATE);
      }
    };

    const onUp = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return;
      const released = mode;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const velocity = tracker.velocity();
      const cancelled = event.type === 'pointercancel';

      if (released === GESTURE.pinch) {
        if (pointers.size >= 2) {
          const mid = midpoint();
          pinch = {
            distance: mid.distance,
            scale: zoom.scale,
            x: zoom.x,
            y: zoom.y,
            midX: mid.x,
            midY: mid.y,
          };
          return;
        }
        if (zoom.scale < ZOOM_SNAP_BACK_BELOW) {
          resetZoom(true);
          mode = GESTURE.idle;
          return;
        }
        if (pointers.size === 1) {
          const [rest] = [...pointers.values()];
          if (rest) start = rest;
          mode = GESTURE.pan;
        } else mode = GESTURE.idle;
        return;
      }
      mode = GESTURE.idle;
      if (released === GESTURE.page) {
        const { index: i, count, onIndexChange: go } = latest.current;
        const width = center().width;
        const wantsNext = dx < -width * PAGE_COMMIT_RATIO || velocity.x < -PAGE_COMMIT_VELOCITY;
        const wantsPrev = dx > width * PAGE_COMMIT_RATIO || velocity.x > PAGE_COMMIT_VELOCITY;
        const target = cancelled ? i : wantsNext && i < count - 1 ? i + 1 : wantsPrev && i > 0 ? i - 1 : i;
        const offset = (i - target) * width;
        settles.push(settleTransform(track, `translate3d(${offset}px, 0, 0)`, () => target !== i && go(target)));
        return;
      }
      if (released === GESTURE.dismiss) {
        const commit = !cancelled && (dy > DISMISS_COMMIT_PX || velocity.y > DISMISS_COMMIT_VELOCITY);
        if (commit) {
          latest.current.onClose();
          return;
        }
        const img = image();
        if (img) settles.push(settleTransform(img, 'translate3d(0, 0, 0) scale(1)'));
        backdrop.style.transition = 'opacity var(--duration-slow) var(--ease-out)';
        backdrop.style.opacity = '1';
        return;
      }
      if (released === GESTURE.pending && !cancelled) {
        const now = performance.now();
        const isDoubleTap = now - lastTap.t < DOUBLE_TAP_MS && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < DOUBLE_TAP_SLOP_PX;
        lastTap = isDoubleTap ? { t: 0, x: 0, y: 0 } : { t: now, x: event.clientX, y: event.clientY };
        if (!isDoubleTap) return;
        if (zoom.scale > 1) {
          resetZoom(true);
          return;
        }
        const { x: cx, y: cy } = center();
        zoom = {
          scale: DOUBLE_TAP_SCALE,
          x: (event.clientX - cx) * (1 - DOUBLE_TAP_SCALE),
          y: (event.clientY - cy) * (1 - DOUBLE_TAP_SCALE),
        };
        clampPan();
        const img = image();
        if (img) settles.push(settleTransform(img, `translate3d(${zoom.x}px, ${zoom.y}px, 0) scale(${zoom.scale})`));
      }
    };

    // Trackpad pinch arrives as ctrl+wheel; plain wheel is left alone.
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      finishSettles();
      zoom.scale = clamp(zoom.scale * Math.exp(-event.deltaY / WHEEL_ZOOM_DIVISOR), 1, MAX_SCALE);
      if (zoom.scale === 1) zoom = { scale: 1, x: 0, y: 0 };
      clampPan();
      writeZoom();
    };

    const resetOnPage = () => {
      zoom = { scale: 1, x: 0, y: 0 };
      for (const img of track.querySelectorAll<HTMLImageElement>('.viewer-image')) {
        img.style.transition = '';
        img.style.transform = '';
      }
    };
    const unlisten = listenPointer(root, {
      down: onDown,
      move: onMove,
      up: onUp,
    });
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener(PAGE_EVENT, resetOnPage);
    return () => {
      cancelSettles();
      unlisten();
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener(PAGE_EVENT, resetOnPage);
    };
  }, [rootRef, trackRef, backdropRef, currentImageRef, latest]);

  // Paging swaps which <img> is current; the gesture state must forget the old zoom.
  useEffect(() => {
    rootRef.current?.dispatchEvent(new Event(PAGE_EVENT));
  }, [index, rootRef]);
}
