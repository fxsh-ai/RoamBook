import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEdgeSwipeBack } from '../../gestures/useEdgeSwipeBack';
import { useViewerGestures, type ViewerLatest } from '../../gestures/useViewerGestures';

function pointerEvent(type: string, opts: { clientX: number; clientY: number; pointerId?: number; pointerType?: string }): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: opts.clientX,
    clientY: opts.clientY,
  });
  Object.defineProperty(event, 'pointerId', { value: opts.pointerId ?? 1 });
  Object.defineProperty(event, 'pointerType', { value: opts.pointerType ?? 'touch' });
  return event;
}

function transitionEnd(propertyName = 'transform'): Event {
  const event = new Event('transitionend', { bubbles: true });
  Object.defineProperty(event, 'propertyName', { value: propertyName });
  return event;
}

function mockBox(el: HTMLElement, width = 400, height = 600) {
  el.setPointerCapture = vi.fn();
  el.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

describe('useViewerGestures settle interrupts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false }) as MediaQueryList),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function mountViewer(index = 0, count = 3) {
    const root = document.createElement('div');
    const track = document.createElement('div');
    const backdrop = document.createElement('div');
    const img = document.createElement('img');
    img.className = 'viewer-image';
    track.append(img);
    root.append(backdrop, track);
    document.body.append(root);
    mockBox(root, 400, 600);

    const onIndexChange = vi.fn();
    const onClose = vi.fn();
    const latest = { current: { index, count, onIndexChange, onClose } as ViewerLatest };
    const refs = {
      rootRef: { current: root },
      trackRef: { current: track },
      backdropRef: { current: backdrop },
      currentImageRef: { current: img },
      latest,
    };

    const hook = renderHook(({ currentIndex }) => useViewerGestures(refs, currentIndex), {
      initialProps: { currentIndex: index },
    });

    return { root, track, onIndexChange, ...hook };
  }

  it('finishes a pending page settle on pointerdown before transitionend so rapid swipes do not lose pages', () => {
    const { root, track, onIndexChange, unmount } = mountViewer(0, 3);

    act(() => {
      root.dispatchEvent(pointerEvent('pointerdown', { clientX: 300, clientY: 200 }));
      root.dispatchEvent(pointerEvent('pointermove', { clientX: 150, clientY: 200 }));
      root.dispatchEvent(pointerEvent('pointerup', { clientX: 150, clientY: 200 }));
    });
    expect(onIndexChange).not.toHaveBeenCalled();

    act(() => {
      root.dispatchEvent(pointerEvent('pointerdown', { clientX: 280, clientY: 200, pointerId: 2 }));
    });

    expect(onIndexChange).toHaveBeenCalledTimes(1);
    expect(onIndexChange).toHaveBeenCalledWith(1);
    expect(track).toHaveStyle({ transform: 'translate3d(-400px, 0, 0)', transition: '' });

    act(() => {
      track.dispatchEvent(transitionEnd('transform'));
      vi.advanceTimersByTime(500);
    });
    expect(onIndexChange).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('finishes a pending page settle on ctrl+wheel before transitionend', () => {
    const { root, track, onIndexChange, unmount } = mountViewer(0, 3);

    act(() => {
      root.dispatchEvent(pointerEvent('pointerdown', { clientX: 300, clientY: 200 }));
      root.dispatchEvent(pointerEvent('pointermove', { clientX: 150, clientY: 200 }));
      root.dispatchEvent(pointerEvent('pointerup', { clientX: 150, clientY: 200 }));
    });
    expect(onIndexChange).not.toHaveBeenCalled();

    act(() => {
      root.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -20 }));
    });

    expect(onIndexChange).toHaveBeenCalledTimes(1);
    expect(onIndexChange).toHaveBeenCalledWith(1);
    expect(track).toHaveStyle({ transform: 'translate3d(-400px, 0, 0)', transition: '' });

    unmount();
  });

  it('cancels a pending page settle on unmount without calling onIndexChange', () => {
    const { root, track, onIndexChange, unmount } = mountViewer(0, 3);

    act(() => {
      root.dispatchEvent(pointerEvent('pointerdown', { clientX: 300, clientY: 200 }));
      root.dispatchEvent(pointerEvent('pointermove', { clientX: 150, clientY: 200 }));
      root.dispatchEvent(pointerEvent('pointerup', { clientX: 150, clientY: 200 }));
    });

    unmount();

    act(() => {
      track.dispatchEvent(transitionEnd('transform'));
      vi.advanceTimersByTime(500);
    });
    expect(onIndexChange).not.toHaveBeenCalled();
  });
});

describe('useEdgeSwipeBack settle interrupts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false }) as MediaQueryList),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function mountEdgeSwipe() {
    const layer = document.createElement('div');
    document.body.append(layer);
    mockBox(layer, 400, 800);
    const onBack = vi.fn();
    const layerRef = { current: layer };
    const hook = renderHook(() => useEdgeSwipeBack(layerRef, onBack));
    return { layer, onBack, ...hook };
  }

  it('finishes a pending commit settle when a new drag starts instead of dropping onBack', () => {
    const { layer, onBack, unmount } = mountEdgeSwipe();

    act(() => {
      layer.dispatchEvent(pointerEvent('pointerdown', { clientX: 10, clientY: 200 }));
      layer.dispatchEvent(pointerEvent('pointermove', { clientX: 200, clientY: 200 }));
      layer.dispatchEvent(pointerEvent('pointerup', { clientX: 200, clientY: 200 }));
    });
    expect(onBack).not.toHaveBeenCalled();

    act(() => {
      layer.dispatchEvent(pointerEvent('pointerdown', { clientX: 10, clientY: 200, pointerId: 2 }));
      layer.dispatchEvent(pointerEvent('pointermove', { clientX: 30, clientY: 200, pointerId: 2 }));
    });

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(layer).toHaveStyle({ transform: 'translate3d(400px, 0, 0)', transition: '' });

    act(() => {
      layer.dispatchEvent(transitionEnd('transform'));
      vi.advanceTimersByTime(500);
    });
    expect(onBack).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('allows a new drag when interrupting a non-commit snap-back settle', () => {
    const { layer, onBack, unmount } = mountEdgeSwipe();

    act(() => {
      layer.dispatchEvent(pointerEvent('pointerdown', { clientX: 10, clientY: 200 }));
      layer.dispatchEvent(pointerEvent('pointermove', { clientX: 50, clientY: 200 }));
      layer.dispatchEvent(pointerEvent('pointerup', { clientX: 50, clientY: 200 }));
    });
    expect(onBack).not.toHaveBeenCalled();

    act(() => {
      layer.dispatchEvent(pointerEvent('pointerdown', { clientX: 10, clientY: 200, pointerId: 2 }));
      layer.dispatchEvent(pointerEvent('pointermove', { clientX: 30, clientY: 200, pointerId: 2 }));
    });

    expect(onBack).not.toHaveBeenCalled();
    expect(layer).toHaveStyle({ transform: 'translate3d(20px, 0, 0)', transition: 'none' });

    unmount();
  });

  it('cancels a pending commit settle on unmount without calling onBack', () => {
    const { layer, onBack, unmount } = mountEdgeSwipe();

    act(() => {
      layer.dispatchEvent(pointerEvent('pointerdown', { clientX: 10, clientY: 200 }));
      layer.dispatchEvent(pointerEvent('pointermove', { clientX: 200, clientY: 200 }));
      layer.dispatchEvent(pointerEvent('pointerup', { clientX: 200, clientY: 200 }));
    });

    unmount();

    act(() => {
      layer.dispatchEvent(transitionEnd('transform'));
      vi.advanceTimersByTime(500);
    });
    expect(onBack).not.toHaveBeenCalled();
  });
});
