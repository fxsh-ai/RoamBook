import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAuthState } from '../../api/client';
import { ACCOUNT_STATUS, useAccount } from '../../app/useAccount';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const USER = {
  id: 'u-1',
  email: 'me@example.com',
  name: 'Alex',
  avatarUrl: null,
  homeBases: [],
  personAliases: [],
  hasGooglePickerAccess: true,
};

const TRIP_ROW = {
  id: 'trip-1',
  title: 'Kyoto',
  place_name: 'Kyoto',
  country: 'Japan',
  lat: 35.0116,
  lng: 135.7681,
  start_date: '2025-04-01',
  end_date: '2025-04-05',
  status: 'confirmed',
  source: 'picker',
  photos: [],
  friends: [],
};

describe('useAccount and fetchAuthState', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('moves to failed (not signedOut) on 5xx or unreachable /api/auth/me, and signedOut only on clean 200', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'Database unavailable' }, 503)),
    );

    await expect(fetchAuthState()).rejects.toThrow(/Database unavailable/);

    const { result: failed5xx } = renderHook(() => useAccount());
    await waitFor(() => expect(failed5xx.current.status).toBe(ACCOUNT_STATUS.failed));
    expect(failed5xx.current.error).toContain('Database unavailable');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );

    const { result: failedNetwork } = renderHook(() => useAccount());
    await waitFor(() => expect(failedNetwork.current.status).toBe(ACCOUNT_STATUS.failed));
    expect(failedNetwork.current.error).toContain('Failed to fetch');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ authenticated: false, googleOAuthConfigured: true, user: null }, 200),
      ),
    );

    const { result: signedOut } = renderHook(() => useAccount());
    await waitFor(() => expect(signedOut.current.status).toBe(ACCOUNT_STATUS.signedOut));
    expect(signedOut.current.error).toBeNull();
  });

  it('keeps trips and friends loaded when /api/matches fails and surfaces matchesError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') {
          return jsonResponse({ authenticated: true, googleOAuthConfigured: true, user: USER });
        }
        if (url === '/api/trips') return jsonResponse({ trips: [TRIP_ROW] });
        if (url === '/api/friends') {
          return jsonResponse({
            friends: [
              {
                friendshipId: 'f-1',
                status: 'accepted',
                direction: 'outgoing',
                friendUserId: 'u-2',
                name: 'Maya',
                email: 'maya@example.com',
                avatarUrl: null,
                aliasInMyPhotos: null,
              },
            ],
          });
        }
        if (url === '/api/matches') return jsonResponse({ error: 'Match scan failed' }, 500);
        return jsonResponse({ error: 'Not found' }, 404);
      }),
    );

    const { result } = renderHook(() => useAccount());
    await waitFor(() => expect(result.current.status).toBe(ACCOUNT_STATUS.ready));
    expect(result.current.trips).toHaveLength(1);
    expect(result.current.friends).toHaveLength(1);
    expect(result.current.matches).toEqual([]);
    expect(result.current.matchesError).toContain('Match scan failed');
  });

  it('ignores stale out-of-order reload results and results resolving after unmount', async () => {
    const firstTrips = deferred<Response>();
    let authCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') {
          authCalls += 1;
          if (authCalls === 1) {
            return Promise.resolve(
              jsonResponse({ authenticated: true, googleOAuthConfigured: true, user: USER }),
            );
          }
          return Promise.resolve(
            jsonResponse({ authenticated: false, googleOAuthConfigured: true, user: null }),
          );
        }
        if (url === '/api/trips') return firstTrips.promise;
        if (url === '/api/friends') return Promise.resolve(jsonResponse({ friends: [] }));
        if (url === '/api/matches') return Promise.resolve(jsonResponse({ matches: [] }));
        return Promise.resolve(jsonResponse({ error: 'Not found' }, 404));
      }),
    );

    const { result, unmount } = renderHook(() => useAccount());

    // Trigger a second reload (e.g. sign-out) before the first reload's /api/trips finishes.
    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.status).toBe(ACCOUNT_STATUS.signedOut);

    // Now the stale first load resolves with old trips; it must be ignored.
    await act(async () => {
      firstTrips.resolve(jsonResponse({ trips: [TRIP_ROW] }));
      await Promise.resolve();
    });

    expect(result.current.status).toBe(ACCOUNT_STATUS.signedOut);
    expect(result.current.trips).toEqual([]);

    // Unmount while a new reload is pending; resolving later must not throw.
    const lateAuth = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn(() => lateAuth.promise));
    void result.current.reload();
    unmount();
    lateAuth.resolve(jsonResponse({ authenticated: true, googleOAuthConfigured: true, user: USER }));
    await Promise.resolve();
  });
});
