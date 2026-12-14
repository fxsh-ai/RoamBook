/**
 * The signed-in account and everything the screens read from the API: trips, friends and
 * pending trip matches. Nothing here falls back to sample data; a failed load is an error state.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchAuthState,
  fetchFriends,
  fetchMatches,
  fetchTrips,
  type AuthState,
  type FriendRecord,
  type PendingMatchRecord,
} from '../api/client';
import type { Trip } from '../domain/trips';

export const ACCOUNT_STATUS = {
  loading: 'loading',
  signedOut: 'signedOut',
  ready: 'ready',
  failed: 'failed',
} as const;
export type AccountStatus = (typeof ACCOUNT_STATUS)[keyof typeof ACCOUNT_STATUS];

export interface Account {
  status: AccountStatus;
  auth: AuthState | null;
  trips: Trip[];
  friends: FriendRecord[];
  matches: PendingMatchRecord[];
  error: string | null;
  matchesError: string | null;
  reload: () => Promise<void>;
  setTrips: (update: (trips: Trip[]) => Trip[]) => void;
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function useAccount(): Account {
  const [status, setStatus] = useState<AccountStatus>(ACCOUNT_STATUS.loading);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [trips, setTripsState] = useState<Trip[]>([]);
  const [friends, setFriends] = useState<FriendRecord[]>([]);
  const [matches, setMatches] = useState<PendingMatchRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [matchesError, setMatchesError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);

  const reload = useCallback(async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    const isCurrent = () => mountedRef.current && requestIdRef.current === requestId;

    try {
      const nextAuth = await fetchAuthState();
      if (!isCurrent()) return;
      setAuth(nextAuth);
      if (!nextAuth.authenticated) {
        setTripsState([]);
        setFriends([]);
        setMatches([]);
        setMatchesError(null);
        setError(null);
        setStatus(ACCOUNT_STATUS.signedOut);
        return;
      }

      const [nextTrips, nextFriends, matchesResult] = await Promise.all([
        fetchTrips(),
        fetchFriends(),
        fetchMatches().then(
          (value) => ({ ok: true as const, value }),
          (err: unknown) => ({ ok: false as const, error: errorMessage(err) }),
        ),
      ]);
      if (!isCurrent()) return;
      setTripsState(nextTrips);
      setFriends(nextFriends);
      setMatches(matchesResult.ok ? matchesResult.value : []);
      setMatchesError(matchesResult.ok ? null : matchesResult.error);
      setError(null);
      setStatus(ACCOUNT_STATUS.ready);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      setError(errorMessage(err));
      setStatus(ACCOUNT_STATUS.failed);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void reload();
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, [reload]);

  const setTrips = useCallback((update: (trips: Trip[]) => Trip[]) => setTripsState(update), []);

  return { status, auth, trips, friends, matches, error, matchesError, reload, setTrips };
}
