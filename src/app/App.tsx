/**
 * roambook shell: the trip map is always underneath; Trips and Friends cover it as tabs; a trip and a
 * photo open as layers above everything, each one history entry deep so back gestures close them.
 */
import { useEffect, useMemo, useState, type PointerEvent } from 'react';
import { AnimatePresence } from 'motion/react';
import { Compass, MapTrifold, Plus, SignOut, SuitcaseRolling, UsersThree } from '../icons';
import { Button } from '../components/common/Button';
import { IconButton } from '../components/common/IconButton';
import { Avatar } from '../components/display/Avatar';
import { Banner } from '../components/display/Banner';
import { InstallPrompt } from '../components/display/InstallPrompt';
import { BottomTabBar, TabPanel } from '../components/navigation/Tabs';
import { Menu } from '../components/overlays/Menu';
import { useToast } from '../components/overlays/Toast';
import { addFriend, logout, respondToFriendRequest, respondToMatch, updateTrip, type PendingMatchRecord } from '../api/client';
import { sortTrips, TRIP_STATUS, tripStats } from '../domain/trips';
import { TripMap, type CameraPadding } from '../map/TripMap';
import { AddTripSheet, type ImportSummary } from '../pages/AddTripSheet';
import { FriendsPage, DECISION, type Decision } from '../pages/FriendsPage';
import { authErrorMessage, ConnectPhotosCard, SignInCard } from '../pages/MapPrompts';
import { PhotoPeek, TripCard } from '../pages/MapOverlays';
import { PhotoViewer } from '../pages/PhotoViewer';
import { TripPage } from '../pages/TripPage';
import { TripsPage } from '../pages/TripsPage';
import { ACCOUNT_STATUS, useAccount } from './useAccount';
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
const AUTH_ERROR_PARAM = 'auth_error';
const DISMISSED_STATUS = 'dismissed' as const;

/** Reads the OAuth callback's error code purely so StrictMode double-init keeps it. */
function readAuthError(): string | null {
  const code = new URL(window.location.href).searchParams.get(AUTH_ERROR_PARAM);
  return authErrorMessage(code);
}

/** Menu triggers open on pointer down, which stops :active, so the kit's held-press class stands in. */
const HELD_PRESS_CLASS = 'is-pressed-held';
const releasePress = (event: PointerEvent<HTMLElement>) => event.currentTarget.classList.remove(HELD_PRESS_CLASS);
const HELD_PRESS = {
  onPointerDown: (event: PointerEvent<HTMLElement>) => event.currentTarget.classList.add(HELD_PRESS_CLASS),
  onPointerUp: releasePress,
  onPointerCancel: releasePress,
  onPointerLeave: releasePress,
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function App() {
  const [tab, setTab] = useState<Tab>(TABS.map);
  const account = useAccount();
  const { trips, setTrips, reload } = account;
  const [authError] = useState(readAuthError);
  const [adding, setAdding] = useState(false);
  const knownTripPlaces = useMemo(
    () => trips.flatMap((t) => (t.status === TRIP_STATUS.confirmed && t.lat !== null && t.lng !== null ? [{ lat: t.lat, lng: t.lng }] : [])),
    [trips],
  );

  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(AUTH_ERROR_PARAM)) return;
    url.searchParams.delete(AUTH_ERROR_PARAM);
    window.history.replaceState(window.history.state, '', url);
  }, []);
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
      // An open Base UI dialog or sheet handles its own Escape; TripPage/PhotoViewer also carry role="dialog".
      if (document.querySelector('.ov-dialog-card:not([data-ending-style]), .ov-sheet:not([data-ending-style])')) return;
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

  const setStatus = async (id: string, keep: boolean) => {
    setTrips((all) => (keep ? all.map((t) => (t.id === id ? { ...t, status: TRIP_STATUS.confirmed } : t)) : all.filter((t) => t.id !== id)));
    try {
      const result = await updateTrip(id, { status: keep ? TRIP_STATUS.confirmed : DISMISSED_STATUS });
      if (result.promotedSiblingIds.length > 0) {
        const promoted = new Set(result.promotedSiblingIds);
        setTrips((all) => all.map((t) => (promoted.has(t.id) ? { ...t, status: TRIP_STATUS.confirmed } : t)));
      }
      toast.add({ title: keep ? 'Added to your trips' : 'Removed from trips', type: keep ? 'success' : undefined });
    } catch (error: unknown) {
      toast.add({ title: 'Could not save that change', description: errorText(error), type: 'error' });
      await reload();
    }
  };

  const onImported = (summary: ImportSummary) => {
    setAdding(false);
    toast.add({ title: summary.title, description: summary.description, type: 'success' });
    void reload().then(() => setTab(TABS.map));
  };

  const touchedUp = (summary: ImportSummary) => {
    toast.add({ title: summary.title, description: summary.description, type: 'success' });
    void reload();
  };

  const signOut = async () => {
    try {
      await logout();
    } catch (error: unknown) {
      toast.add({ title: 'Could not sign out', description: errorText(error), type: 'error' });
    }
    await reload();
  };

  const onAddFriend = async (email: string) => {
    await addFriend(email);
    toast.add({ title: 'Friend request sent', type: 'success' });
    await reload();
  };

  const onRespondFriend = async (friendshipId: string, decision: Decision) => {
    try {
      await respondToFriendRequest(friendshipId, decision);
      await reload();
    } catch (error: unknown) {
      toast.add({ title: 'Could not answer that request', description: errorText(error), type: 'error' });
    }
  };

  // Consent: only an explicit Share tap sends photo ids, and only the ones the card listed.
  const onRespondMatch = async (match: PendingMatchRecord, decision: Decision) => {
    try {
      const photoIds = decision === DECISION.accept ? match.shareProposal.withFriendIds : [];
      await respondToMatch(match.matchId, decision, photoIds);
      if (decision === DECISION.accept) {
        toast.add({ title: photoIds.length > 0 ? `Shared with ${match.friendName}` : `Linked with ${match.friendName}`, type: 'success' });
      }
      await reload();
    } catch (error: unknown) {
      toast.add({ title: 'Could not save your answer', description: errorText(error), type: 'error' });
    }
  };

  const user = account.auth?.user ?? null;
  const signInAvailable = Boolean(account.auth?.apiAvailable && account.auth.googleOAuthConfigured);
  const position = { index: Math.max(0, ordered.findIndex((t) => t.id === selected?.id)), count: ordered.length };
  const viewingPhoto = Boolean(openTrip && route.photo !== null && openTrip.photos.length > 0);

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
          {user ? (
            <>
              <Button variant="primary" size="sm" className="map-import-button" icon={<Plus weight="bold" />} onClick={() => setAdding(true)}>
                Import
              </Button>
              <Menu.Root>
                <Menu.Trigger
                  {...HELD_PRESS}
                  render={<IconButton variant="glass" label={`Account: ${user.name}`} icon={<Avatar name={user.name} src={user.avatarUrl ?? undefined} size="sm" />} />}
                />
                <Menu.Content align="end">
                  <Menu.Item icon={<Plus />} onClick={() => setAdding(true)}>
                    Import or touch up
                  </Menu.Item>
                  <Menu.Item icon={<SignOut />} onClick={() => void signOut()}>
                    Sign out
                  </Menu.Item>
                </Menu.Content>
              </Menu.Root>
            </>
          ) : null}
        </header>

        <InstallPrompt appName="roambook" sticky={false} className="app-install-slot" />

        <BottomTabBar items={TAB_ITEMS} value={tab} onValueChange={setTab} label="Sections" className="app-tabs">
          <TabPanel value={TABS.map} className="app-panel app-panel--map">
            <AnimatePresence>
              {account.status === ACCOUNT_STATUS.signedOut ? <SignInCard key="sign-in" signInAvailable={signInAvailable} error={authError} /> : null}
              {account.status === ACCOUNT_STATUS.ready && confirmed.length === 0 && !selected ? (
                <ConnectPhotosCard key="connect" onConnect={() => setAdding(true)} />
              ) : null}
              {account.status === ACCOUNT_STATUS.failed ? (
                <div key="failed" className="trip-card-slot onboard-slot">
                  <Banner
                    tone="danger"
                    title="Could not load your trips"
                    action={
                      <Button size="sm" variant="secondary" onClick={() => void reload()}>
                        Try again
                      </Button>
                    }
                  >
                    {account.error}
                  </Banner>
                </div>
              ) : null}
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
            <TripsPage
              trips={trips}
              onOpenTrip={showTrip}
              onKeepTrip={(id) => void setStatus(id, true)}
              onDismissTrip={(id) => void setStatus(id, false)}
              onImport={user ? () => setAdding(true) : undefined}
            />
          </TabPanel>
          <TabPanel value={TABS.friends} className="app-panel app-panel--page">
            <FriendsPage
              trips={trips}
              friends={account.friends}
              matches={account.matches}
              matchesError={account.matchesError}
              onRetryMatches={() => void reload()}
              onAddFriend={onAddFriend}
              onRespondFriend={onRespondFriend}
              onRespondMatch={onRespondMatch}
              onOpenFriend={(id) => {
                const latest = sortTrips(trips).find((t) => t.friends.some((f) => f.id === id));
                if (latest) showTrip(latest.id);
              }}
              onInvite={() => void share('Join me on roambook')}
            />
          </TabPanel>
        </BottomTabBar>
      </div>

      <AddTripSheet
        open={adding}
        onOpenChange={setAdding}
        homeBases={user?.homeBases ?? []}
        knownTripPlaces={knownTripPlaces}
        hasTrips={trips.length > 0}
        onImported={onImported}
      />

      <AnimatePresence>{peek ? <PhotoPeek key={peek.id} trip={peek} /> : null}</AnimatePresence>

      <div className="app-layer" inert={viewingPhoto}>
        <AnimatePresence>
          {openTrip ? (
            <TripPage key={openTrip.id} trip={openTrip} onBack={back} onOpenPhoto={(index) => showPhoto(openTrip.id, index)} onShare={() => void share(openTrip.title, `?trip=${openTrip.id}`)}
              onChanged={touchedUp}
            />
          ) : null}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {viewingPhoto && openTrip && route.photo !== null ? (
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
