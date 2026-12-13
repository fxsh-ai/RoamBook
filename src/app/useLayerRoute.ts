/**
 * Which layers are open (selected pin, trip, photo), kept in the URL and browser history. Opening a
 * layer pushes an entry, so the system back gesture (iOS edge swipe, Android back, browser back)
 * closes exactly one layer. Links like ?trip=kyoto&photo=3 reopen the same view.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export interface LayerRoute {
  /** Trip selected on the map, its card showing. */
  selected: string | null;
  /** Trip open full screen. */
  trip: string | null;
  /** Photo index open in the viewer, within `trip`. */
  photo: number | null;
}

interface HistoryState {
  /** How many entries this app pushed below the current one; 0 means back would leave the app. */
  depth: number;
}

const EMPTY: LayerRoute = { selected: null, trip: null, photo: null };

export function readRoute(search: string): LayerRoute {
  const params = new URLSearchParams(search);
  const trip = params.get('trip');
  const photo = Number.parseInt(params.get('photo') ?? '', 10);
  return {
    selected: params.get('at') ?? trip,
    trip,
    photo: trip && Number.isInteger(photo) && photo >= 0 ? photo : null,
  };
}

export function routeSearch(route: LayerRoute): string {
  const params = new URLSearchParams();
  if (route.trip) params.set('trip', route.trip);
  else if (route.selected) params.set('at', route.selected);
  if (route.trip && route.photo !== null) params.set('photo', String(route.photo));
  const search = params.toString();
  return search ? `?${search}` : '';
}

/** The route one back step leads to. */
export function parentRoute(route: LayerRoute): LayerRoute {
  if (route.photo !== null) return { ...route, photo: null };
  if (route.trip) return { selected: route.trip, trip: null, photo: null };
  return EMPTY;
}

function currentDepth(): number {
  const state = window.history.state as Partial<HistoryState> | null;
  return typeof state?.depth === 'number' ? state.depth : 0;
}

function routeDepth(route: LayerRoute): number {
  if (route.photo !== null) return 3;
  if (route.trip) return 2;
  if (route.selected) return 1;
  return 0;
}

export const HISTORY_MODE = { push: 'push', replace: 'replace' } as const;
type HistoryMode = (typeof HISTORY_MODE)[keyof typeof HISTORY_MODE];

export function useLayerRoute() {
  const [route, setRoute] = useState<LayerRoute>(() => readRoute(window.location.search));
  const pendingBackRef = useRef(false);
  const pendingReplaceRef = useRef<LayerRoute | null>(null);

  useEffect(() => {
    const onPop = () => {
      pendingBackRef.current = false;
      const replacement = pendingReplaceRef.current;
      if (replacement) {
        pendingReplaceRef.current = null;
        const url = `${window.location.pathname}${routeSearch(replacement)}`;
        window.history.replaceState({ depth: currentDepth() } satisfies HistoryState, '', url);
        setRoute(replacement);
        return;
      }
      setRoute(readRoute(window.location.search));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const write = useCallback((next: LayerRoute, mode: HistoryMode) => {
    const depth = currentDepth();
    const targetDepth = routeDepth(next);
    if (mode === HISTORY_MODE.replace && depth > targetDepth) {
      pendingReplaceRef.current = next;
      setRoute(next);
      if (!pendingBackRef.current) {
        pendingBackRef.current = true;
        window.history.go(targetDepth - depth);
      }
      return;
    }
    pendingBackRef.current = false;
    pendingReplaceRef.current = null;
    const url = `${window.location.pathname}${routeSearch(next)}`;
    if (mode === HISTORY_MODE.push) window.history.pushState({ depth: depth + 1 } satisfies HistoryState, '', url);
    else window.history.replaceState({ depth } satisfies HistoryState, '', url);
    setRoute(next);
  }, []);

  /** Closes the top layer: a real history step when the app pushed it, else a replace (deep link). */
  const back = useCallback(() => {
    if (pendingBackRef.current) return;
    if (currentDepth() > 0) {
      pendingBackRef.current = true;
      window.history.back();
      return;
    }
    write(parentRoute(readRoute(window.location.search)), HISTORY_MODE.replace);
  }, [write]);

  return { route, write, back };
}
