/**
 * roambook shell: the trip map is always underneath; Trips and Friends cover it as tabs; a trip and a
 * photo open as layers above everything, each one history entry deep so back gestures close them.
 */
import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { Compass, MapTrifold, SuitcaseRolling, UsersThree } from '../icons';
import { IconButton } from '../components/common/IconButton';
import { BottomTabBar, TabPanel } from '../components/navigation/Tabs';
import { useToast } from '../components/overlays/Toast';
import { DEMO_FRIENDS, DEMO_MATCH, DEMO_TRIPS } from '../demo/demoTrips';
import { sortTrips, TRIP_STATUS, tripStats, type Trip } from '../domain/trips';
import { TripMap, type CameraPadding } from '../map/TripMap';
import { FriendsPage, type TripMatch } from '../pages/FriendsPage';
import { PhotoPeek, TripCard } from '../pages/MapOverlays';
import { PhotoViewer } from '../pages/PhotoViewer';
import { TripPage } from '../pages/TripPage';
import { TripsPage } from '../pages/TripsPage';
import { HISTORY_MODE, useLayerRoute } from './useLayerRoute';
import { useMediaQuery } from './useMediaQuery';

const TABS = {
  map: 'map',
  trips: 'trips',
  friends: 'friends',
} as const;
type Tab = (typeof TABS)[keyof typeof TABS];

const TAB_ITEMS = [
  { value: TABS.map, label: 'Map', icon: <MapTrifold /> },
  { value: TABS.trips, label: 'Trips', icon: <SuitcaseRolling /> },
  { value: TABS.friends, label: 'Friends', icon: <UsersThree /> },
];

const WIDE_QUERY = '(min-width: 900px)';
/** Map area the floating UI covers, so the camera centers selections in the clear part. */
const PHONE_PADDING: CameraPadding = { top: 240, bottom: 360, left: 24, right: 24 };
const WIDE_PADDING: CameraPadding = { top: 220, bottom: 120, left: 460, right: 80 };

export function App() {
  const [tab, setTab] = useState<Tab>(TABS.map);
  const [trips, setTrips] = useState<Trip[]>(DEMO_TRIPS);
  const [match, setMatch] = useState<TripMatch | null>(() => {
    const trip = DEMO_TRIPS.find((t) => t.id === DEMO_MATCH.tripId);
    return trip ? { ...DEMO_MATCH, trip } : null;
  });
  const [peekId, setPeekId] = useState<string | null>(null);
  const [resetToken, setResetToken] = useState(0);
  const { route, write, back } = useLayerRoute();
  const wide = useMediaQuery(WIDE_QUERY);
  const toast = useToast();

  const confirmed = useMemo(() => sortTrips(trips).filter((t) => t.status === TRIP_STATUS.confirmed), [trips]);
  const ordered = [...confirmed].reverse();
  const tripById = (id: string | null) => (id ? trips.find((t) => t.id === id) : undefined);
  const selected = tripById(route.selected);
  const openTrip = tripById(route.trip);
  const peek = tripById(peekId);
  const stats = tripStats(trips);

  const select = (id: string | null) => {
    if (id === route.selected) return;
    if (id === null) {
      back();
      return;
    }
    // The first selection is one back step; switching between trips replaces it.
    write({ selected: id, trip: null, photo: null }, route.selected || route.trip ? HISTORY_MODE.replace : HISTORY_MODE.push);
  };
  const showTrip = (id: string) => write({ selected: id, trip: id, photo: null }, HISTORY_MODE.push);
  const showPhoto = (tripId: string, index: number) => {
    if (route.trip === tripId) {
      write({ ...route, photo: index }, HISTORY_MODE.push);
      return;
    }
    write({ selected: tripId, trip: tripId, photo: null }, HISTORY_MODE.push);
    write({ selected: tripId, trip: tripId, photo: index }, HISTORY_MODE.push);
  };
  const step = (delta: -1 | 1) => {
    const at = ordered.findIndex((t) => t.id === route.selected);
    const next = ordered[at + delta];
    if (next) write({ selected: next.id, trip: null, photo: null }, HISTORY_MODE.replace);
  };

  // Escape closes the top layer, like the back gesture.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (route.photo !== null || route.trip || route.selected) back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route, back]);

  const share = async (title: string, search = '') => {
    const url = `${window.location.origin}${window.location.pathname}${search}`;
    const canShare = typeof navigator.share === 'function';
    try {
      if (canShare) {
        await navigator.share({ title, url });
        return;
      }
      if (typeof navigator.clipboard?.writeText !== 'function') {
        toast.add({ title: 'Could not copy link', type: 'error' });
        return;
      }
      await navigator.clipboard.writeText(url);
      toast.add({ title: 'Link copied', type: 'success' });
    } catch (error: unknown) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      toast.add({ title: canShare ? 'Could not share link' : 'Could not copy link', type: 'error' });
    }
  };

  const setStatus = (id: string, keep: boolean) => {
    setTrips((all) => (keep ? all.map((t) => (t.id === id ? { ...t, status: TRIP_STATUS.confirmed } : t)) : all.filter((t) => t.id !== id)));
    toast.add({ title: keep ? 'Added to your trips' : 'Removed from trips', type: keep ? 'success' : undefined });
  };

  const friends = Object.values(DEMO_FRIENDS);
  const position = { index: Math.max(0, ordered.findIndex((t) => t.id === selected?.id)), count: ordered.length };

  return (
    <div className="app" data-tab={tab}>
      {/* The trip page and viewer are modal: inert keeps focus and taps off the layers under them. */}
      <div className="app-layer" inert={Boolean(openTrip)}>
        <TripMap
          trips={confirmed}
          selectedId={route.selected}
          onSelect={select}
          onPeek={setPeekId}
          padding={wide ? WIDE_PADDING : PHONE_PADDING}
          resetToken={resetToken}
        />

        <header className="map-top" aria-label="roambook">
          <div className="map-brand glass-chip">
            <span className="wordmark">roambook</span>
            <span className="map-brand-stats">
              {stats.trips} trips · {stats.countries} countries
            </span>
          </div>
          <IconButton variant="glass" label="Show the whole world" icon={<Compass />} onClick={() => setResetToken((n) => n + 1)} />
        </header>

        <BottomTabBar items={TAB_ITEMS} value={tab} onValueChange={setTab} label="Sections" className="app-tabs">
          <TabPanel value={TABS.map} className="app-panel app-panel--map">
            <AnimatePresence>
              {selected && !openTrip ? (
                <TripCard
                  key="card"
                  trip={selected}
                  position={position}
                  onStep={step}
                  onOpen={() => showTrip(selected.id)}
                  onOpenPhoto={(index) => showPhoto(selected.id, index)}
                  onClose={() => select(null)}
                />
              ) : null}
            </AnimatePresence>
          </TabPanel>
          <TabPanel value={TABS.trips} className="app-panel app-panel--page">
            <TripsPage trips={trips} onOpenTrip={showTrip} onKeepTrip={(id) => setStatus(id, true)} onDismissTrip={(id) => setStatus(id, false)} />
          </TabPanel>
          <TabPanel value={TABS.friends} className="app-panel app-panel--page">
            <FriendsPage
              trips={trips}
              friends={friends}
              match={match}
              onReviewMatch={() => match && showTrip(match.trip.id)}
              onDismissMatch={() => setMatch(null)}
              onOpenFriend={(id) => {
                const latest = sortTrips(trips).find((t) => t.friends.some((f) => f.id === id));
                if (latest) showTrip(latest.id);
              }}
              onInvite={() => void share('Join me on roambook')}
            />
          </TabPanel>
        </BottomTabBar>
      </div>

      <AnimatePresence>{peek ? <PhotoPeek key={peek.id} trip={peek} /> : null}</AnimatePresence>

      <div className="app-layer" inert={route.photo !== null}>
        <AnimatePresence>
          {openTrip ? (
            <TripPage key={openTrip.id} trip={openTrip} onBack={back} onOpenPhoto={(index) => showPhoto(openTrip.id, index)} onShare={() => void share(openTrip.title, `?trip=${openTrip.id}`)} />
          ) : null}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {openTrip && route.photo !== null ? (
          <PhotoViewer
            key="viewer"
            trip={openTrip}
            index={Math.min(route.photo, openTrip.photos.length - 1)}
            onIndexChange={(index) => write({ ...route, photo: index }, HISTORY_MODE.replace)}
            onClose={back}
          />
        ) : null}
      </AnimatePresence>
    </div>
  );
}
