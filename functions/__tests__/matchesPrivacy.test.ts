import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSession } from '../api/_lib/auth.ts';
import type { Env } from '../api/_lib/env.ts';
import { onRequestGet as listMatches } from '../api/matches/index.ts';
import { onRequestPost as respondMatch } from '../api/matches/[id]/respond.ts';
import { onRequestGet as getPhotoImage } from '../api/photos/[id]/image.ts';
import { onRequestGet as listTrips } from '../api/trips/index.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../migrations');
const SCHEMA_SQL = [
  readFileSync(path.join(MIGRATIONS_DIR, '0001_initial.sql'), 'utf8'),
  readFileSync(path.join(MIGRATIONS_DIR, '0002_photo_blobs.sql'), 'utf8'),
].join('\n');

const APP_ORIGIN = 'http://localhost:8788';
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);

function createSqliteD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec(SCHEMA_SQL);

  const db = {
    prepare(sql: string) {
      let args: SQLInputValue[] = [];
      const stmt = {
        bind(...values: unknown[]) {
          args = values as SQLInputValue[];
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          const row = sqlite.prepare(sql).get(...args);
          return (row ?? null) as T | null;
        },
        async all<T = Record<string, unknown>>() {
          const results = sqlite.prepare(sql).all(...args) as T[];
          return { results };
        },
        async run() {
          const info = sqlite.prepare(sql).run(...args);
          return { success: true, meta: { changes: Number(info.changes) } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  return { sqlite, db, env: { DB: db, APP_ORIGIN } as Env };
}

function makeCtx<T extends (ctx: never) => unknown>(
  request: Request,
  env: Env,
  params: Record<string, string> = {},
) {
  return { request, env, params } as unknown as Parameters<T>[0];
}

function seedUser(
  sqlite: DatabaseSync,
  user: { id: string; email: string; name: string; aliases?: string[] },
) {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO users (id, google_sub, email, name, person_aliases_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      user.id,
      `sub-${user.id}`,
      user.email,
      user.name,
      JSON.stringify(user.aliases ?? []),
      now,
      now,
    );
}

function seedTrip(
  sqlite: DatabaseSync,
  trip: {
    id: string;
    userId: string;
    title: string;
    placeName: string;
    lat: number;
    lng: number;
    startDate: string;
    endDate: string;
  },
) {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO trips (id, user_id, title, place_name, country, lat, lng, start_date, end_date, status, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Japan', ?, ?, ?, ?, 'confirmed', 'takeout', ?, ?)`,
    )
    .run(
      trip.id,
      trip.userId,
      trip.title,
      trip.placeName,
      trip.lat,
      trip.lng,
      trip.startDate,
      trip.endDate,
      now,
      now,
    );
}

function seedPhoto(
  sqlite: DatabaseSync,
  photo: { id: string; userId: string; tripId: string; takenAtMs: number; people: string[] },
) {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO photos (id, user_id, trip_id, r2_key, source, external_id, file_name, taken_at_ms, people_json, mime_type, size_bytes, created_at)
       VALUES (?, ?, ?, ?, 'takeout', ?, ?, ?, ?, 'image/jpeg', ?, ?)`,
    )
    .run(
      photo.id,
      photo.userId,
      photo.tripId,
      `d1://${photo.id}`,
      `ext-${photo.id}`,
      `${photo.id}.jpg`,
      photo.takenAtMs,
      JSON.stringify(photo.people),
      JPEG_BYTES.byteLength,
      now,
    );
  sqlite
    .prepare(`INSERT INTO photo_blobs (photo_id, mime_type, data) VALUES (?, 'image/jpeg', ?)`)
    .run(photo.id, JPEG_BYTES);
}

function seedFriendship(
  sqlite: DatabaseSync,
  id: string,
  requesterId: string,
  addresseeId: string,
  status: 'pending' | 'accepted' | 'declined' = 'accepted',
) {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO friendships (id, requester_id, addressee_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, requesterId, addresseeId, status, now, now);
}

async function authHeaders(env: Env, userId: string) {
  const { rawToken } = await createSession(env, {
    userId,
    googleAccessToken: null,
    googleRefreshToken: null,
    googleTokenExpiresAt: null,
  });
  return {
    Cookie: `roambook_session=${encodeURIComponent(rawToken)}`,
    Origin: APP_ORIGIN,
    'Content-Type': 'application/json',
  };
}

describe('GET /api/matches shareProposal contract and race safety', () => {
  it('returns client shareProposal shape with ONLY friend-matched photos in withFriendIds', async () => {
    const { sqlite, env } = createSqliteD1();
    seedUser(sqlite, {
      id: 'u-alice',
      email: 'alice@example.com',
      name: 'Alice Kim',
      aliases: ['Alice'],
    });
    seedUser(sqlite, {
      id: 'u-bob',
      email: 'bob@example.com',
      name: 'Bob Lee',
      aliases: ['Bobby'],
    });
    seedFriendship(sqlite, 'f-ab', 'u-alice', 'u-bob', 'accepted');
    seedTrip(sqlite, {
      id: 'trip-alice',
      userId: 'u-alice',
      title: 'Kyoto',
      placeName: 'Kyoto',
      lat: 35.0116,
      lng: 135.7681,
      startDate: '2025-04-01',
      endDate: '2025-04-06',
    });
    seedTrip(sqlite, {
      id: 'trip-bob',
      userId: 'u-bob',
      title: 'Kyoto Spring',
      placeName: 'Kyoto',
      lat: 35.012,
      lng: 135.769,
      startDate: '2025-04-02',
      endDate: '2025-04-05',
    });

    const pSelfOnly = '11111111-1111-4111-8111-111111111111';
    const pWithBob = '22222222-2222-4222-8222-222222222222';
    const pScenery = '33333333-3333-4333-8333-333333333333';
    const pOther = '44444444-4444-4444-8444-444444444444';
    seedPhoto(sqlite, { id: pSelfOnly, userId: 'u-alice', tripId: 'trip-alice', takenAtMs: 1000, people: ['Alice'] });
    seedPhoto(sqlite, { id: pWithBob, userId: 'u-alice', tripId: 'trip-alice', takenAtMs: 2000, people: ['Alice', 'Bobby'] });
    seedPhoto(sqlite, { id: pScenery, userId: 'u-alice', tripId: 'trip-alice', takenAtMs: 3000, people: [] });
    seedPhoto(sqlite, { id: pOther, userId: 'u-alice', tripId: 'trip-alice', takenAtMs: 4000, people: ['Charlie'] });

    const headers = await authHeaders(env, 'u-alice');
    const res = await listMatches(makeCtx(new Request(`${APP_ORIGIN}/api/matches`, { headers }), env));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      matches: Array<{
        shareProposal: {
          totalTripPhotos: number;
          withFriendIds: string[];
          soloIds: string[];
          otherPeopleIds: string[];
        };
      }>;
    };

    expect(body.matches).toHaveLength(1);
    expect(body.matches[0]?.shareProposal).toEqual({
      totalTripPhotos: 4,
      withFriendIds: [pWithBob],
      soloIds: [pSelfOnly, pScenery],
      otherPeopleIds: [pOther],
    });
  });

  it('handles concurrent GET /api/matches calls without UNIQUE constraint errors', async () => {
    const { sqlite, env } = createSqliteD1();
    seedUser(sqlite, { id: 'u-alice', email: 'alice@example.com', name: 'Alice' });
    seedUser(sqlite, { id: 'u-bob', email: 'bob@example.com', name: 'Bob' });
    seedFriendship(sqlite, 'f-ab', 'u-alice', 'u-bob', 'accepted');
    seedTrip(sqlite, {
      id: 'trip-z',
      userId: 'u-alice',
      title: 'Kyoto',
      placeName: 'Kyoto',
      lat: 35.0116,
      lng: 135.7681,
      startDate: '2025-04-01',
      endDate: '2025-04-06',
    });
    seedTrip(sqlite, {
      id: 'trip-a',
      userId: 'u-bob',
      title: 'Kyoto',
      placeName: 'Kyoto',
      lat: 35.012,
      lng: 135.769,
      startDate: '2025-04-02',
      endDate: '2025-04-05',
    });

    const aliceHeaders = await authHeaders(env, 'u-alice');
    const bobHeaders = await authHeaders(env, 'u-bob');

    const [res1, res2, res3] = await Promise.all([
      listMatches(makeCtx(new Request(`${APP_ORIGIN}/api/matches`, { headers: aliceHeaders }), env)),
      listMatches(makeCtx(new Request(`${APP_ORIGIN}/api/matches`, { headers: aliceHeaders }), env)),
      listMatches(makeCtx(new Request(`${APP_ORIGIN}/api/matches`, { headers: bobHeaders }), env)),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res3.status).toBe(200);

    const rows = sqlite
      .prepare('SELECT requester_trip_id, target_trip_id FROM trip_match_requests')
      .all() as Array<{ requester_trip_id: string; target_trip_id: string }>;
    expect(rows).toEqual([{ requester_trip_id: 'trip-a', target_trip_id: 'trip-z' }]);
  });
});

describe('POST /api/matches/:id/respond privacy and read isolation', () => {
  it('isolates trip groups per pair so a third user cannot see photos Alice shared only with Bob', async () => {
    const { sqlite, env } = createSqliteD1();
    seedUser(sqlite, { id: 'u-alice', email: 'alice@example.com', name: 'Alice' });
    seedUser(sqlite, { id: 'u-bob', email: 'bob@example.com', name: 'Bob' });
    seedUser(sqlite, { id: 'u-charlie', email: 'charlie@example.com', name: 'Charlie' });

    // Even if Alice is also friends with Charlie, Alice only agreed to share this photo with Bob.
    seedFriendship(sqlite, 'f-ab', 'u-alice', 'u-bob', 'accepted');
    seedFriendship(sqlite, 'f-bc', 'u-bob', 'u-charlie', 'accepted');
    seedFriendship(sqlite, 'f-ac', 'u-alice', 'u-charlie', 'accepted');

    seedTrip(sqlite, {
      id: 'trip-alice',
      userId: 'u-alice',
      title: 'Kyoto',
      placeName: 'Kyoto',
      lat: 35.0116,
      lng: 135.7681,
      startDate: '2025-04-01',
      endDate: '2025-04-06',
    });
    seedTrip(sqlite, {
      id: 'trip-bob',
      userId: 'u-bob',
      title: 'Kyoto',
      placeName: 'Kyoto',
      lat: 35.012,
      lng: 135.769,
      startDate: '2025-04-02',
      endDate: '2025-04-05',
    });
    seedTrip(sqlite, {
      id: 'trip-charlie',
      userId: 'u-charlie',
      title: 'Kyoto',
      placeName: 'Kyoto',
      lat: 35.0125,
      lng: 135.7695,
      startDate: '2025-04-03',
      endDate: '2025-04-06',
    });

    const alicePhotoId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    seedPhoto(sqlite, {
      id: alicePhotoId,
      userId: 'u-alice',
      tripId: 'trip-alice',
      takenAtMs: 1000,
      people: ['Bob'],
    });

    const aliceHeaders = await authHeaders(env, 'u-alice');
    const bobHeaders = await authHeaders(env, 'u-bob');
    const charlieHeaders = await authHeaders(env, 'u-charlie');

    // Discover matches for Alice and Bob.
    const aliceMatchesRes = await listMatches(
      makeCtx(new Request(`${APP_ORIGIN}/api/matches`, { headers: aliceHeaders }), env),
    );
    const aliceMatches = (await aliceMatchesRes.json()) as {
      matches: Array<{ matchId: string; friendUserId: string }>;
    };
    const abMatch = aliceMatches.matches.find((m) => m.friendUserId === 'u-bob');
    expect(abMatch).toBeDefined();

    // Alice accepts the match with Bob and shares alicePhotoId.
    const acceptAbRes = await respondMatch(
      makeCtx(
        new Request(`${APP_ORIGIN}/api/matches/${abMatch!.matchId}/respond`, {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ decision: 'accept', selectedPhotoIds: [alicePhotoId] }),
        }),
        env,
        { id: abMatch!.matchId },
      ),
    );
    expect(acceptAbRes.status).toBe(200);
    const abBody = (await acceptAbRes.json()) as { tripGroupId: string };

    // Bob now accepts his match with Charlie on the same Kyoto trip.
    const bobMatchesRes = await listMatches(
      makeCtx(new Request(`${APP_ORIGIN}/api/matches`, { headers: bobHeaders }), env),
    );
    const bobMatches = (await bobMatchesRes.json()) as {
      matches: Array<{ matchId: string; friendUserId: string }>;
    };
    const bcMatch = bobMatches.matches.find((m) => m.friendUserId === 'u-charlie');
    expect(bcMatch).toBeDefined();

    const acceptBcRes = await respondMatch(
      makeCtx(
        new Request(`${APP_ORIGIN}/api/matches/${bcMatch!.matchId}/respond`, {
          method: 'POST',
          headers: bobHeaders,
          body: JSON.stringify({ decision: 'accept', selectedPhotoIds: [] }),
        }),
        env,
        { id: bcMatch!.matchId },
      ),
    );
    expect(acceptBcRes.status).toBe(200);
    const bcBody = (await acceptBcRes.json()) as { tripGroupId: string };
    expect(bcBody.tripGroupId).not.toBe(abBody.tripGroupId);

    // Bob CAN see Alice's shared photo via /api/trips and /api/photos/:id/image.
    const bobTripsRes = await listTrips(
      makeCtx(new Request(`${APP_ORIGIN}/api/trips`, { headers: bobHeaders }), env),
    );
    const bobTrips = (await bobTripsRes.json()) as {
      trips: Array<{ photos: Array<{ id: string }> }>;
    };
    expect(bobTrips.trips[0]?.photos.map((p) => p.id)).toContain(alicePhotoId);

    const bobImgRes = await getPhotoImage(
      makeCtx(new Request(`${APP_ORIGIN}/api/photos/${alicePhotoId}/image`, { headers: bobHeaders }), env, {
        id: alicePhotoId,
      }),
    );
    expect(bobImgRes.status).toBe(200);

    // Charlie MUST NOT see Alice's photo in /api/trips or /api/photos/:id/image.
    const charlieTripsRes = await listTrips(
      makeCtx(new Request(`${APP_ORIGIN}/api/trips`, { headers: charlieHeaders }), env),
    );
    const charlieTrips = (await charlieTripsRes.json()) as {
      trips: Array<{ photos: Array<{ id: string }> }>;
    };
    expect(charlieTrips.trips[0]?.photos.map((p) => p.id)).not.toContain(alicePhotoId);

    const charlieImgRes = await getPhotoImage(
      makeCtx(
        new Request(`${APP_ORIGIN}/api/photos/${alicePhotoId}/image`, { headers: charlieHeaders }),
        env,
        { id: alicePhotoId },
      ),
    );
    expect(charlieImgRes.status).toBe(404);

    // If Alice and Bob are no longer accepted friends, Bob also loses access on both read endpoints.
    sqlite.prepare(`UPDATE friendships SET status = 'declined' WHERE id = 'f-ab'`).run();

    const bobTripsAfterUnfriend = (await (
      await listTrips(makeCtx(new Request(`${APP_ORIGIN}/api/trips`, { headers: bobHeaders }), env))
    ).json()) as { trips: Array<{ photos: Array<{ id: string }> }> };
    expect(bobTripsAfterUnfriend.trips[0]?.photos.map((p) => p.id)).not.toContain(alicePhotoId);

    const bobImgAfterUnfriend = await getPhotoImage(
      makeCtx(new Request(`${APP_ORIGIN}/api/photos/${alicePhotoId}/image`, { headers: bobHeaders }), env, {
        id: alicePhotoId,
      }),
    );
    expect(bobImgAfterUnfriend.status).toBe(404);
  });

  it('rejects non-pending matches with 409 and non-accepted friendships with 403', async () => {
    const { sqlite, env } = createSqliteD1();
    seedUser(sqlite, { id: 'u-alice', email: 'alice@example.com', name: 'Alice' });
    seedUser(sqlite, { id: 'u-bob', email: 'bob@example.com', name: 'Bob' });
    seedFriendship(sqlite, 'f-ab', 'u-alice', 'u-bob', 'accepted');
    seedTrip(sqlite, {
      id: 'trip-alice',
      userId: 'u-alice',
      title: 'Kyoto',
      placeName: 'Kyoto',
      lat: 35.0116,
      lng: 135.7681,
      startDate: '2025-04-01',
      endDate: '2025-04-06',
    });
    seedTrip(sqlite, {
      id: 'trip-bob',
      userId: 'u-bob',
      title: 'Kyoto',
      placeName: 'Kyoto',
      lat: 35.012,
      lng: 135.769,
      startDate: '2025-04-02',
      endDate: '2025-04-05',
    });

    const aliceHeaders = await authHeaders(env, 'u-alice');
    const matchesRes = await listMatches(
      makeCtx(new Request(`${APP_ORIGIN}/api/matches`, { headers: aliceHeaders }), env),
    );
    const { matches } = (await matchesRes.json()) as { matches: Array<{ matchId: string }> };
    const matchId = matches[0]!.matchId;

    // Friendship downgraded before responding -> 403.
    sqlite.prepare(`UPDATE friendships SET status = 'declined' WHERE id = 'f-ab'`).run();
    const unfriendRes = await respondMatch(
      makeCtx(
        new Request(`${APP_ORIGIN}/api/matches/${matchId}/respond`, {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ decision: 'accept', selectedPhotoIds: [] }),
        }),
        env,
        { id: matchId },
      ),
    );
    expect(unfriendRes.status).toBe(403);

    // Restore friendship, decline once -> 200, second response -> 409.
    sqlite.prepare(`UPDATE friendships SET status = 'accepted' WHERE id = 'f-ab'`).run();
    const declineRes = await respondMatch(
      makeCtx(
        new Request(`${APP_ORIGIN}/api/matches/${matchId}/respond`, {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ decision: 'decline', selectedPhotoIds: [] }),
        }),
        env,
        { id: matchId },
      ),
    );
    expect(declineRes.status).toBe(200);

    const replayRes = await respondMatch(
      makeCtx(
        new Request(`${APP_ORIGIN}/api/matches/${matchId}/respond`, {
          method: 'POST',
          headers: aliceHeaders,
          body: JSON.stringify({ decision: 'accept', selectedPhotoIds: [] }),
        }),
        env,
        { id: matchId },
      ),
    );
    expect(replayRes.status).toBe(409);
  });
});
