import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../api/_lib/env.ts';
import { onRequestPost as knownPhotos } from '../api/photos/known.ts';
import {
  findMatchingTripForTimestamp,
  onRequestPost as importPicker,
} from '../api/picker/sessions/[id]/import.ts';
import {
  clearReversePlaceCache,
  extractReversePlace,
  onRequestGet as reversePlace,
} from '../api/places/reverse.ts';
import { onRequestPost as createTrip } from '../api/trips/index.ts';

const ORIGIN = 'http://localhost:8788';
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);

function makeSessionRow(userId = 'user-1', accessToken: string | null = 'google-token') {
  return {
    token_hash: 'hash',
    user_id: userId,
    google_access_token: accessToken,
    google_refresh_token: null,
    google_token_expires_at: Date.now() + 3_600_000,
    email: `${userId}@example.com`,
    name: 'Test User',
    avatar_url: null,
    home_bases_json: '[]',
    person_aliases_json: '[]',
  };
}

function makeCtx(request: Request, db: D1Database, params: Record<string, string> = {}) {
  return {
    request,
    env: { DB: db, APP_ORIGIN: ORIGIN } as Env,
    params,
  } as unknown as Parameters<typeof createTrip>[0];
}

describe('GET /api/places/reverse', () => {
  afterEach(() => {
    clearReversePlaceCache();
    vi.unstubAllGlobals();
  });

  it('prefers city/region over POI names and formats international City, Country and US/CA City, State', () => {
    expect(
      extractReversePlace(
        [
          {
            properties: {
              name: 'Fushimi Inari Taisha',
              city: 'Kyoto',
              state: 'Kyoto Prefecture',
              country: 'Japan',
            },
          },
        ],
        35.0116,
        135.7681,
      ),
    ).toEqual({
      title: 'Kyoto',
      placeName: 'Kyoto, Japan',
      country: 'Japan',
      lat: 35.0116,
      lng: 135.7681,
    });

    // Regression: feature 0 is a residential street in a subdivision ("Mill Run") with no city,
    // while feature 1 has city "Naples" and state "Florida".
    expect(
      extractReversePlace(
        [
          {
            properties: {
              name: 'Deerfield Circle',
              locality: 'Mill Run',
              county: 'Collier',
              state: 'Florida',
              country: 'United States',
              countrycode: 'US',
            },
          },
          {
            properties: {
              city: 'Naples',
              county: 'Collier',
              state: 'Florida',
              country: 'United States',
              countrycode: 'US',
            },
          },
        ],
        26.2301,
        -81.7778,
      ),
    ).toEqual({
      title: 'Naples, Florida',
      placeName: 'Naples, Florida',
      country: 'United States',
      lat: 26.2301,
      lng: -81.7778,
    });

    expect(extractReversePlace([], 35.0116, 135.7681)).toBeNull();
  });

  it('skips township/county names when a nearby feature has a city and formats Canadian and UK places cleanly', () => {
    expect(
      extractReversePlace(
        [
          {
            properties: {
              city: 'Lower Township',
              county: 'Cape May',
              state: 'New Jersey',
              country: 'United States',
              countrycode: 'US',
            },
          },
          {
            properties: {
              city: 'Cape May',
              county: 'Cape May',
              state: 'New Jersey',
              country: 'United States',
              countrycode: 'US',
            },
          },
        ],
        38.9325,
        -74.9381,
      ),
    ).toEqual({
      title: 'Cape May, New Jersey',
      placeName: 'Cape May, New Jersey',
      country: 'United States',
      lat: 38.9325,
      lng: -74.9381,
    });

    expect(
      extractReversePlace(
        [
          {
            properties: {
              city: 'Mont-Tremblant',
              state: 'Quebec',
              country: 'Canada',
              countrycode: 'CA',
            },
          },
        ],
        46.2134,
        -74.5845,
      ),
    ).toEqual({
      title: 'Mont-Tremblant, Quebec',
      placeName: 'Mont-Tremblant, Quebec',
      country: 'Canada',
      lat: 46.2134,
      lng: -74.5845,
    });

    expect(
      extractReversePlace(
        [
          {
            properties: {
              city: 'London',
              state: 'England',
              country: 'United Kingdom of Great Britain and Northern Ireland',
              countrycode: 'GB',
            },
          },
        ],
        51.5074,
        -0.1278,
      ),
    ).toEqual({
      title: 'London',
      placeName: 'London, United Kingdom',
      country: 'United Kingdom',
      lat: 51.5074,
      lng: -0.1278,
    });
  });

  it('caches resolved Photon places by rounded coordinates', async () => {
    const authedDb = {
      prepare: () => ({ bind: () => ({ first: async () => makeSessionRow() }) }),
    } as unknown as D1Database;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('photon.komoot.io/reverse');
      return new Response(
        JSON.stringify({
          features: [
            {
              properties: {
                city: 'Cape May',
                state: 'New Jersey',
                country: 'United States',
                countrycode: 'US',
              },
            },
          ],
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await reversePlace(
      makeCtx(
        new Request(`${ORIGIN}/api/places/reverse?lat=38.9325&lng=-74.9381`, {
          headers: { Cookie: 'roambook_session=tok' },
        }),
        authedDb,
      ),
    );
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      title: 'Cape May, New Jersey',
      placeName: 'Cape May, New Jersey',
      country: 'United States',
      lat: 38.9325,
      lng: -74.9381,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Nearby coordinate in same 0.01-deg bucket serves from cache without hitting upstream again.
    const second = await reversePlace(
      makeCtx(
        new Request(`${ORIGIN}/api/places/reverse?lat=38.9326&lng=-74.9382`, {
          headers: { Cookie: 'roambook_session=tok' },
        }),
        authedDb,
      ),
    );
    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('requires auth, validates coordinates, and returns 404 when no place is found', async () => {
    const anonDb = {
      prepare: () => ({ bind: () => ({ first: async () => null }) }),
    } as unknown as D1Database;
    const unauthRes = await reversePlace(
      makeCtx(new Request(`${ORIGIN}/api/places/reverse?lat=35&lng=135`), anonDb),
    );
    expect(unauthRes.status).toBe(401);

    const authedDb = {
      prepare: () => ({ bind: () => ({ first: async () => makeSessionRow() }) }),
    } as unknown as D1Database;

    const badCoordRes = await reversePlace(
      makeCtx(
        new Request(`${ORIGIN}/api/places/reverse?lat=0&lng=0`, {
          headers: { Cookie: 'roambook_session=tok' },
        }),
        authedDb,
      ),
    );
    expect(badCoordRes.status).toBe(422);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ features: [] }), { status: 200 })),
    );
    const emptyRes = await reversePlace(
      makeCtx(
        new Request(`${ORIGIN}/api/places/reverse?lat=35.0116&lng=135.7681`, {
          headers: { Cookie: 'roambook_session=tok' },
        }),
        authedDb,
      ),
    );
    expect(emptyRes.status).toBe(404);
  });
});

describe('POST /api/trips takeout merge', () => {
  interface StoredTrip {
    id: string;
    user_id: string;
    start_date: string;
    end_date: string;
    lat: number;
    lng: number;
    status: string;
  }

  function createTripDb(existingTrips: StoredTrip[], sessionUserId = 'user-1') {
    const updates: Array<{ sql: string; args: unknown[] }> = [];
    const inserts: Array<{ sql: string; args: unknown[] }> = [];

    const db = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            bound = args;
            return stmt;
          },
          async first() {
            if (sql.includes('FROM sessions s')) return makeSessionRow(sessionUserId);
            return null;
          },
          async all() {
            if (sql.includes('FROM trips')) {
              const userId = bound[0];
              return {
                results: existingTrips.filter((t) => t.user_id === userId),
              };
            }
            return { results: [] };
          },
          async run() {
            if (sql.includes('UPDATE trips')) updates.push({ sql, args: bound });
            if (sql.includes('INSERT INTO trips')) inserts.push({ sql, args: bound });
            return { success: true };
          },
        };
        return stmt;
      },
    } as unknown as D1Database;

    return { db, updates, inserts };
  }

  it('merges overlapping takeout trips (1-day slack, <=120 km) and extends dates', async () => {
    const { db, updates, inserts } = createTripDb([
      {
        id: 'existing-kyoto',
        user_id: 'user-1',
        start_date: '2025-04-01',
        end_date: '2025-04-03',
        lat: 35.0116,
        lng: 135.7681,
        status: 'maybe',
      },
    ]);

    const req = new Request(`${ORIGIN}/api/trips`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        Cookie: 'roambook_session=tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Osaka',
        placeName: 'Osaka, Japan',
        country: 'Japan',
        lat: 34.6937,
        lng: 135.5023, // ~43 km from Kyoto
        startDate: '2025-04-04', // 1 day slack after 2025-04-03
        endDate: '2025-04-06',
        status: 'confirmed',
        source: 'takeout',
      }),
    });

    const res = await createTrip(makeCtx(req, db));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: 'existing-kyoto',
      status: 'confirmed',
      merged: true,
    });
    expect(inserts).toHaveLength(0);
    expect(updates).toHaveLength(1);
    expect(updates[0]!.args.slice(0, 3)).toEqual(['2025-04-01', '2025-04-06', 'confirmed']);
  });

  it('creates a new trip when distance >120 km, gap >1 day, or existing trip belongs to another user', async () => {
    const { db, updates, inserts } = createTripDb([
      // Different user in Kyoto on same dates
      {
        id: 'other-user-trip',
        user_id: 'user-2',
        start_date: '2025-04-01',
        end_date: '2025-04-05',
        lat: 35.0116,
        lng: 135.7681,
        status: 'confirmed',
      },
      // Same user, >120 km away (Tokyo)
      {
        id: 'tokyo-trip',
        user_id: 'user-1',
        start_date: '2025-04-01',
        end_date: '2025-04-05',
        lat: 35.6762,
        lng: 139.6503,
        status: 'confirmed',
      },
      // Same user, same city, 2 days apart (exceeds 1-day slack)
      {
        id: 'later-kyoto',
        user_id: 'user-1',
        start_date: '2025-04-07',
        end_date: '2025-04-09',
        lat: 35.0116,
        lng: 135.7681,
        status: 'confirmed',
      },
    ]);

    const req = new Request(`${ORIGIN}/api/trips`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        Cookie: 'roambook_session=tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Kyoto',
        placeName: 'Kyoto, Japan',
        country: 'Japan',
        lat: 35.0116,
        lng: 135.7681,
        startDate: '2025-04-01',
        endDate: '2025-04-05',
        status: 'confirmed',
        source: 'takeout',
      }),
    });

    const res = await createTrip(makeCtx(req, db));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; merged: boolean };
    expect(body.merged).toBe(false);
    expect(body.id).not.toBe('other-user-trip');
    expect(updates).toHaveLength(0);
    expect(inserts).toHaveLength(1);
  });
});

describe('POST /api/photos/known', () => {
  function createKnownDb(
    rows: Array<{ user_id: string; source: string; external_id: string }>,
    sessionUserId: string | null = 'user-1',
  ) {
    const queryCalls: number[] = [];
    const db = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            bound = args;
            return stmt;
          },
          async first() {
            if (sql.includes('FROM sessions s')) {
              return sessionUserId ? makeSessionRow(sessionUserId) : null;
            }
            return null;
          },
          async all() {
            if (sql.includes('FROM photos')) {
              const userId = bound[0];
              const source = bound[1];
              const ids = new Set(bound.slice(2));
              queryCalls.push(ids.size);
              return {
                results: rows
                  .filter(
                    (r) => r.user_id === userId && r.source === source && ids.has(r.external_id),
                  )
                  .map((r) => ({ external_id: r.external_id })),
              };
            }
            return { results: [] };
          },
        };
        return stmt;
      },
    } as unknown as D1Database;
    return { db, queryCalls };
  }

  it('rejects unauthenticated, cross-origin, and oversized (>500) requests', async () => {
    const { db: anonDb } = createKnownDb([], null);
    const unauth = await knownPhotos(
      makeCtx(
        new Request(`${ORIGIN}/api/photos/known`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: 'takeout', externalIds: ['a'] }),
        }),
        anonDb,
      ),
    );
    expect(unauth.status).toBe(401);

    const { db } = createKnownDb([]);
    const crossOrigin = await knownPhotos(
      makeCtx(
        new Request(`${ORIGIN}/api/photos/known`, {
          method: 'POST',
          headers: {
            Origin: 'https://evil.example',
            Cookie: 'roambook_session=tok',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ source: 'takeout', externalIds: ['a'] }),
        }),
        db,
      ),
    );
    expect(crossOrigin.status).toBe(403);

    const tooMany = await knownPhotos(
      makeCtx(
        new Request(`${ORIGIN}/api/photos/known`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: 'roambook_session=tok',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            source: 'takeout',
            externalIds: Array.from({ length: 501 }, (_, i) => `id-${i}`),
          }),
        }),
        db,
      ),
    );
    expect(tooMany.status).toBe(422);
  });

  it('returns only known IDs owned by the authenticated user and chunks queries for D1 limits', async () => {
    const { db, queryCalls } = createKnownDb([
      { user_id: 'user-1', source: 'takeout', external_id: 'id-0' },
      { user_id: 'user-1', source: 'takeout', external_id: 'id-99' },
      { user_id: 'user-2', source: 'takeout', external_id: 'id-1' },
      { user_id: 'user-1', source: 'picker', external_id: 'id-2' },
    ]);

    const ids = Array.from({ length: 120 }, (_, i) => `id-${i}`);
    const res = await knownPhotos(
      makeCtx(
        new Request(`${ORIGIN}/api/photos/known`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: 'roambook_session=tok',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ source: 'takeout', externalIds: ids }),
        }),
        db,
      ),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ knownIds: ['id-0', 'id-99'] });
    expect(queryCalls).toEqual([80, 40]);
  });
});

describe('POST /api/picker/sessions/[id]/import date filing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('picks the nearest matching trip within 1-day slack and rejects out-of-range timestamps', () => {
    const trips = [
      { id: 'trip-a', start_date: '2025-04-01', end_date: '2025-04-03' },
      { id: 'trip-b', start_date: '2025-04-04', end_date: '2025-04-06' },
      { id: 'trip-c', start_date: '2025-04-08', end_date: '2025-04-09' },
    ];

    // Inside trip-a (also within 1-day slack of trip-b): trip-a must win
    expect(findMatchingTripForTimestamp(Date.parse('2025-04-03T18:00:00Z'), trips)?.id).toBe(
      'trip-a',
    );
    // In gap 2025-04-07 early morning: closer to trip-b (ends Apr 6 23:59) than trip-c (starts Apr 8 00:00)
    expect(findMatchingTripForTimestamp(Date.parse('2025-04-07T03:00:00Z'), trips)?.id).toBe(
      'trip-b',
    );
    // In gap 2025-04-07 late evening: closer to trip-c
    expect(findMatchingTripForTimestamp(Date.parse('2025-04-07T21:00:00Z'), trips)?.id).toBe(
      'trip-c',
    );
    // 2 days before trip-a: unmatched
    expect(findMatchingTripForTimestamp(Date.parse('2025-03-30T12:00:00Z'), trips)).toBeNull();
  });

  it('files picked photos into existing trips without requiring title/placeName and counts unmatched photos', async () => {
    const insertedPhotos: Array<{ tripId: string; externalId: string }> = [];
    const userTrips = [
      { id: 'trip-kyoto', user_id: 'user-1', start_date: '2025-04-01', end_date: '2025-04-03' },
      { id: 'trip-tokyo', user_id: 'user-1', start_date: '2025-04-10', end_date: '2025-04-12' },
    ];

    const db = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        const stmt = {
          sql,
          args: bound,
          bind(...args: unknown[]) {
            bound = args;
            stmt.args = args;
            return stmt;
          },
          async first() {
            if (sql.includes('FROM sessions s')) return makeSessionRow('user-1');
            if (sql.includes('FROM trips WHERE id = ?')) {
              return userTrips.find((t) => t.id === bound[0] && t.user_id === bound[1]) ?? null;
            }
            if (sql.includes('FROM photos WHERE user_id = ?')) {
              return bound[1] === 'dup-item' ? { id: 'existing-photo' } : null;
            }
            return null;
          },
          async all() {
            if (sql.includes('FROM trips')) {
              return { results: userTrips.filter((t) => t.user_id === bound[0]) };
            }
            return { results: [] };
          },
          async run() {
            return { success: true };
          },
        };
        return stmt;
      },
      async batch(statements: Array<{ sql: string; args: unknown[] }>) {
        const photoInsert = statements.find((s) => s.sql.includes('INSERT INTO photos'));
        if (photoInsert) {
          insertedPhotos.push({
            tripId: String(photoInsert.args[2]),
            externalId: String(photoInsert.args[4]),
          });
        }
        return statements.map(() => ({ success: true }));
      },
    } as unknown as D1Database;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://photospicker.googleapis.com/v1/mediaItems')) {
          return new Response(
            JSON.stringify({
              mediaItems: [
                {
                  id: 'kyoto-slack',
                  type: 'PHOTO',
                  createTime: '2025-04-04T09:00:00Z', // 1 day after Kyoto
                  mediaFile: {
                    baseUrl: 'https://lh3.googleusercontent.com/lr/kyoto-slack',
                    filename: 'kyoto.jpg',
                  },
                },
                {
                  id: 'tokyo-in-range',
                  type: 'PHOTO',
                  createTime: '2025-04-11T12:00:00Z',
                  mediaFile: {
                    baseUrl: 'https://lh3.googleusercontent.com/lr/tokyo-in-range',
                    filename: 'tokyo.jpg',
                  },
                },
                {
                  id: 'dup-item',
                  type: 'PHOTO',
                  createTime: '2025-04-02T12:00:00Z',
                  mediaFile: {
                    baseUrl: 'https://lh3.googleusercontent.com/lr/dup-item',
                    filename: 'dup.jpg',
                  },
                },
                {
                  id: 'out-of-range',
                  type: 'PHOTO',
                  createTime: '2025-09-15T12:00:00Z',
                  mediaFile: {
                    baseUrl: 'https://lh3.googleusercontent.com/lr/out-of-range',
                    filename: 'orphan.jpg',
                  },
                },
                {
                  id: 'no-date',
                  type: 'PHOTO',
                  mediaFile: {
                    baseUrl: 'https://lh3.googleusercontent.com/lr/no-date',
                    filename: 'nodate.jpg',
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200 });
      }),
    );

    const res = await importPicker(
      makeCtx(
        new Request(`${ORIGIN}/api/picker/sessions/sess-1/import`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: 'roambook_session=tok',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        }),
        db,
        { id: 'sess-1' },
      ),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      tripIds: ['trip-kyoto', 'trip-tokyo'],
      importedCount: 2,
      skippedDuplicateCount: 1,
      unmatchedCount: 2,
      failedCount: 0,
    });
    expect(insertedPhotos).toEqual([
      { tripId: 'trip-kyoto', externalId: 'kyoto-slack' },
      { tripId: 'trip-tokyo', externalId: 'tokyo-in-range' },
    ]);
  });

  it('forces all picked photos into existingTripId when provided and rejects unowned trips with 404', async () => {
    const insertedPhotos: Array<{ tripId: string; externalId: string }> = [];
    const db = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        const stmt = {
          sql,
          args: bound,
          bind(...args: unknown[]) {
            bound = args;
            stmt.args = args;
            return stmt;
          },
          async first() {
            if (sql.includes('FROM sessions s')) return makeSessionRow('user-1');
            if (sql.includes('FROM trips WHERE id = ?')) {
              return bound[0] === 'trip-owned' && bound[1] === 'user-1'
                ? { id: 'trip-owned' }
                : null;
            }
            return null;
          },
        };
        return stmt;
      },
      async batch(statements: Array<{ sql: string; args: unknown[] }>) {
        const photoInsert = statements.find((s) => s.sql.includes('INSERT INTO photos'));
        if (photoInsert) {
          insertedPhotos.push({
            tripId: String(photoInsert.args[2]),
            externalId: String(photoInsert.args[4]),
          });
        }
        return statements.map(() => ({ success: true }));
      },
    } as unknown as D1Database;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith('https://photospicker.googleapis.com/v1/mediaItems')) {
          return new Response(
            JSON.stringify({
              mediaItems: [
                {
                  id: 'any-date-photo',
                  type: 'PHOTO',
                  createTime: '2020-01-01T00:00:00Z',
                  mediaFile: {
                    baseUrl: 'https://lh3.googleusercontent.com/lr/any-date',
                    filename: 'old.jpg',
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200 });
      }),
    );

    const notOwnedRes = await importPicker(
      makeCtx(
        new Request(`${ORIGIN}/api/picker/sessions/sess-1/import`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: 'roambook_session=tok',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ existingTripId: 'trip-other-user' }),
        }),
        db,
        { id: 'sess-1' },
      ),
    );
    expect(notOwnedRes.status).toBe(404);

    const forcedRes = await importPicker(
      makeCtx(
        new Request(`${ORIGIN}/api/picker/sessions/sess-1/import`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: 'roambook_session=tok',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ existingTripId: 'trip-owned' }),
        }),
        db,
        { id: 'sess-1' },
      ),
    );
    expect(forcedRes.status).toBe(200);
    expect(await forcedRes.json()).toEqual({
      tripIds: ['trip-owned'],
      importedCount: 1,
      skippedDuplicateCount: 0,
      unmatchedCount: 0,
      failedCount: 0,
    });
    expect(insertedPhotos).toEqual([{ tripId: 'trip-owned', externalId: 'any-date-photo' }]);
  });
});
