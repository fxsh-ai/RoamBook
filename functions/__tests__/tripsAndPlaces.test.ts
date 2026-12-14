import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../api/_lib/env.ts';
import { normalizePhotonFeatures, onRequestGet as searchPlaces } from '../api/places/search.ts';
import { onRequestGet as listTrips } from '../api/trips/index.ts';

function createContext(request: Request, env: Env) {
  return {
    request,
    env,
    params: {},
  } as unknown as Parameters<typeof listTrips>[0];
}

describe('places search normalization and auth', () => {
  it('normalizes and deduplicates valid Photon features while dropping invalid coordinates', () => {
    const places = normalizePhotonFeatures([
      {
        geometry: { coordinates: [135.7681, 35.0116] },
        properties: { name: 'Kyoto', state: 'Kyoto Prefecture', country: 'Japan' },
      },
      {
        geometry: { coordinates: [135.7681, 35.0116] },
        properties: { name: 'Kyoto', state: 'Kyoto Prefecture', country: 'Japan' },
      },
      {
        geometry: { coordinates: [999, 999] },
        properties: { name: 'Broken Place', country: 'Nowhere' },
      },
      {
        geometry: { coordinates: [2.3522, 48.8566] },
        properties: { name: 'Paris', country: 'France' },
      },
    ]);

    expect(places).toEqual([
      {
        label: 'Kyoto, Kyoto Prefecture, Japan',
        placeName: 'Kyoto',
        country: 'Japan',
        lat: 35.0116,
        lng: 135.7681,
      },
      {
        label: 'Paris, France',
        placeName: 'Paris',
        country: 'France',
        lat: 48.8566,
        lng: 2.3522,
      },
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects unauthenticated requests to /api/places/search with 401', async () => {
    const db = {
      prepare: () => ({ bind: () => ({ first: async () => null }) }),
    } as unknown as D1Database;
    const req = new Request('http://localhost:8788/api/places/search?q=Kyoto');
    const res = await searchPlaces(createContext(req, { DB: db } as Env));
    expect(res.status).toBe(401);
  });

  it('returns 502 JSON error when upstream returns invalid JSON or missing features array', async () => {
    const authedDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => ({
            token_hash: 'hash',
            user_id: 'user-1',
            google_access_token: null,
            google_refresh_token: null,
            google_token_expires_at: null,
            email: 'me@example.com',
            name: 'Jonah',
            avatar_url: null,
            home_bases_json: '[]',
            person_aliases_json: '[]',
          }),
        }),
      }),
    } as unknown as D1Database;

    const req = () =>
      new Request('http://localhost:8788/api/places/search?q=Kyoto', {
        headers: { Cookie: 'roambook_session=valid-token' },
      });

    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>bad</html>', { status: 200 })));
    const badJsonRes = await searchPlaces(createContext(req(), { DB: authedDb } as Env));
    expect(badJsonRes.status).toBe(502);
    expect(badJsonRes.headers.get('Content-Type')).toContain('application/json');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ features: 'not-an-array' }), { status: 200 })),
    );
    const badShapeRes = await searchPlaces(createContext(req(), { DB: authedDb } as Env));
    expect(badShapeRes.status).toBe(502);
    expect(badShapeRes.headers.get('Content-Type')).toContain('application/json');
  });
});

describe('GET /api/trips hydration', () => {
  it('attaches own photos, friends and photos friends shared, in time order', async () => {
    const db = {
      prepare(sql: string) {
        return {
          bind() {
            return {
              async first() {
                if (sql.includes('FROM sessions s')) {
                  return {
                    token_hash: 'hash',
                    user_id: 'user-1',
                    google_access_token: null,
                    google_refresh_token: null,
                    google_token_expires_at: null,
                    email: 'me@example.com',
                    name: 'Jonah',
                    avatar_url: null,
                    home_bases_json: '[]',
                    person_aliases_json: '[]',
                  };
                }
                return null;
              },
              async all() {
                if (sql.includes('FROM trips t')) {
                  return {
                    results: [
                      {
                        id: 'trip-1',
                        title: 'Kyoto',
                        place_name: 'Kyoto',
                        country: 'Japan',
                        lat: 35.0116,
                        lng: 135.7681,
                        start_date: '2026-04-01',
                        end_date: '2026-04-05',
                        status: 'confirmed',
                        promoted_from_known_place: 0,
                        source: 'picker',
                        photo_count: 1,
                      },
                    ],
                  };
                }
                if (sql.includes('FROM photos')) {
                  return {
                    results: [
                      {
                        id: 'photo-1',
                        trip_id: 'trip-1',
                        file_name: 'IMG_001.jpg',
                        taken_at_ms: Date.parse('2026-04-02T10:00:00Z'),
                        lat: 35.0116,
                        lng: 135.7681,
                        width: 1600,
                        height: 1200,
                      },
                    ],
                  };
                }
                if (sql.includes('JOIN shared_trip_photos stp')) {
                  return {
                    results: [
                      {
                        id: 'photo-shared',
                        trip_id: 'trip-1',
                        owner_name: 'Maya',
                        taken_at_ms: Date.parse('2026-04-01T09:00:00Z'),
                        lat: null,
                        lng: null,
                        width: 1200,
                        height: 1600,
                      },
                    ],
                  };
                }
                if (sql.includes('FROM trip_group_members m1')) {
                  return {
                    results: [{ trip_id: 'trip-1', friend_id: 'friend-1', friend_name: 'Maya' }],
                  };
                }
                return { results: [] };
              },
            };
          },
        };
      },
    } as unknown as D1Database;

    const req = new Request('http://localhost:8788/api/trips', {
      headers: { Cookie: 'roambook_session=valid-token' },
    });
    const res = await listTrips(createContext(req, { DB: db } as Env));
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      trips: Array<{ id: string; photos: Array<{ id: string; file_name: string }>; friends: Array<{ name: string }> }>;
    };
    expect(data.trips).toHaveLength(1);
    expect(data.trips[0]?.photos.map((p) => p.id)).toEqual(['photo-shared', 'photo-1']);
    expect(data.trips[0]?.photos[0]?.file_name).toBe('Shared by Maya');
    expect(data.trips[0]?.friends.map((f) => f.name)).toEqual(['Maya']);
  });
});
