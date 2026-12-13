import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_MODE, readRoute, routeSearch, useLayerRoute, type LayerRoute } from '../../app/useLayerRoute';

describe('useLayerRoute URL helpers', () => {
  it.each<{ route: LayerRoute; search: string }>([
    { route: { selected: null, trip: null, photo: null }, search: '' },
    { route: { selected: 'kyoto', trip: null, photo: null }, search: '?at=kyoto' },
    { route: { selected: 'kyoto', trip: 'kyoto', photo: null }, search: '?trip=kyoto' },
    { route: { selected: 'kyoto', trip: 'kyoto', photo: 3 }, search: '?trip=kyoto&photo=3' },
  ])('round-trips $search', ({ route, search }) => {
    expect(routeSearch(route)).toBe(search);
    expect(readRoute(search)).toEqual(route);
  });

  it('ignores photo without a trip or with a negative index', () => {
    expect(readRoute('?photo=2')).toEqual({ selected: null, trip: null, photo: null });
    expect(readRoute('?trip=kyoto&photo=-1')).toEqual({ selected: 'kyoto', trip: 'kyoto', photo: null });
  });
});

describe('useLayerRoute back re-entry guard', () => {
  beforeEach(() => {
    window.history.replaceState({ depth: 0 }, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({ depth: 0 }, '', '/');
  });

  it('calls history.back once for rapid double back() before popstate, then allows back() after popstate', () => {
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const { result } = renderHook(() => useLayerRoute());

    act(() => {
      result.current.write({ selected: 'kyoto', trip: null, photo: null }, HISTORY_MODE.push);
      result.current.write({ selected: 'kyoto', trip: 'kyoto', photo: null }, HISTORY_MODE.push);
    });

    act(() => {
      result.current.back();
      result.current.back();
    });
    expect(backSpy).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    act(() => {
      result.current.back();
    });
    expect(backSpy).toHaveBeenCalledTimes(2);
  });

  it('unwinds a pushed ?trip= layer when replacing with another ?at= so no stale layer stays behind', () => {
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => {
      window.history.replaceState({ depth: 1 }, '', '/?at=kyoto');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    const { result } = renderHook(() => useLayerRoute());

    act(() => {
      result.current.write({ selected: 'kyoto', trip: null, photo: null }, HISTORY_MODE.push);
      result.current.write({ selected: 'kyoto', trip: 'kyoto', photo: null }, HISTORY_MODE.push);
    });

    act(() => {
      result.current.write({ selected: 'lisbon', trip: null, photo: null }, HISTORY_MODE.replace);
    });

    expect(goSpy).toHaveBeenCalledWith(-1);
    expect(window.location.search).toBe('?at=lisbon');
    expect(window.history.state).toEqual({ depth: 1 });
    expect(result.current.route).toEqual({ selected: 'lisbon', trip: null, photo: null });
  });
});
