import {
  buildTripShareProposal,
  findOverlappingFriendTrips,
  type MatchableTrip,
  type ShareablePhoto,
} from '../../../src/core/tripMatcher.ts';
import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import { errorResponse, jsonResponse } from '../_lib/http.ts';

const MATCH_STATUS_PENDING = 'pending';

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  } catch {
    return [];
  }
}

/**
 * Scans accepted friends for overlapping trips (dates + GPS or place name), ensures pending
 * match records exist, and returns consent-first photo-sharing proposals sorted by trip.
 */
export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const myAliases = parseStringArray(session.personAliasesJson);

  const myTripRows = await env.DB.prepare(
    `SELECT id, user_id, title, place_name, lat, lng, start_date, end_date
     FROM trips
     WHERE user_id = ? AND status = 'confirmed'
     ORDER BY start_date DESC`,
  )
    .bind(session.userId)
    .all<{
      id: string;
      user_id: string;
      title: string;
      place_name: string | null;
      lat: number | null;
      lng: number | null;
      start_date: string;
      end_date: string;
    }>();

  const myMatchable: MatchableTrip[] = myTripRows.results.map((t) => ({
    id: t.id,
    userId: t.user_id,
    placeName: t.place_name ?? t.title,
    lat: t.lat,
    lng: t.lng,
    startDate: t.start_date,
    endDate: t.end_date,
  }));

  const friendRows = await env.DB.prepare(
    `SELECT
       f.requester_id, f.addressee_id, f.requester_friend_alias, f.addressee_friend_alias,
       u.id AS friend_id, u.name AS friend_name, u.person_aliases_json
     FROM friendships f
     JOIN users u ON u.id = CASE
       WHEN f.requester_id = ? THEN f.addressee_id
       ELSE f.requester_id
     END
     WHERE (f.requester_id = ? OR f.addressee_id = ?) AND f.status = 'accepted'`,
  )
    .bind(session.userId, session.userId, session.userId)
    .all<{
      requester_id: string;
      addressee_id: string;
      requester_friend_alias: string | null;
      addressee_friend_alias: string | null;
      friend_id: string;
      friend_name: string;
      person_aliases_json: string;
    }>();

  const now = Date.now();
  const friendInfoById = new Map<string, { name: string; aliases: string[] }>();

  for (const friend of friendRows.results) {
    const customAlias =
      friend.requester_id === session.userId
        ? friend.requester_friend_alias
        : friend.addressee_friend_alias;
    const aliases = [
      friend.friend_name,
      ...(customAlias ? [customAlias] : []),
      ...parseStringArray(friend.person_aliases_json),
    ];
    friendInfoById.set(friend.friend_id, { name: friend.friend_name, aliases });

    const friendTrips = await env.DB.prepare(
      `SELECT id, user_id, title, place_name, lat, lng, start_date, end_date
       FROM trips
       WHERE user_id = ? AND status = 'confirmed'`,
    )
      .bind(friend.friend_id)
      .all<{
        id: string;
        user_id: string;
        title: string;
        place_name: string | null;
        lat: number | null;
        lng: number | null;
        start_date: string;
        end_date: string;
      }>();

    const overlaps = findOverlappingFriendTrips(
      myMatchable,
      friendTrips.results.map((t) => ({
        id: t.id,
        userId: t.user_id,
        placeName: t.place_name ?? t.title,
        lat: t.lat,
        lng: t.lng,
        startDate: t.start_date,
        endDate: t.end_date,
      })),
    );

    for (const overlap of overlaps) {
      // Check either direction so legacy non-canonical rows are never duplicated, then insert
      // in canonical trip-ID order with INSERT OR IGNORE so concurrent GETs cannot hit UNIQUE.
      const existing = await env.DB.prepare(
        `SELECT id FROM trip_match_requests
         WHERE (requester_trip_id = ? AND target_trip_id = ?)
            OR (requester_trip_id = ? AND target_trip_id = ?)`,
      )
        .bind(
          overlap.myTripId,
          overlap.friendTripId,
          overlap.friendTripId,
          overlap.myTripId,
        )
        .first<{ id: string }>();

      if (!existing) {
        const myTripFirst = overlap.myTripId < overlap.friendTripId;
        const firstUserId = myTripFirst ? session.userId : overlap.friendUserId;
        const secondUserId = myTripFirst ? overlap.friendUserId : session.userId;
        const firstTripId = myTripFirst ? overlap.myTripId : overlap.friendTripId;
        const secondTripId = myTripFirst ? overlap.friendTripId : overlap.myTripId;

        await env.DB.prepare(
          `INSERT OR IGNORE INTO trip_match_requests (
            id, requester_user_id, target_user_id, requester_trip_id, target_trip_id,
            status, overlap_days, distance_km, matched_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            crypto.randomUUID(),
            firstUserId,
            secondUserId,
            firstTripId,
            secondTripId,
            MATCH_STATUS_PENDING,
            overlap.overlapDays,
            overlap.distanceKm,
            overlap.matchedBy,
            now,
            now,
          )
          .run();
      }
    }
  }

  // Return all pending match requests involving this user, sorted by trip start date,
  // together with consent-first photo-sharing proposals for this user's trip.
  const pendingRows = await env.DB.prepare(
    `SELECT
       r.id, r.requester_user_id, r.target_user_id,
       r.requester_trip_id, r.target_trip_id,
       r.status, r.overlap_days, r.distance_km, r.matched_by,
       my_t.id AS my_trip_id, my_t.title AS my_trip_title,
       my_t.place_name AS my_trip_place, my_t.start_date AS my_start_date, my_t.end_date AS my_end_date,
       fr_t.title AS friend_trip_title, fr_t.start_date AS friend_start_date, fr_t.end_date AS friend_end_date
     FROM trip_match_requests r
     JOIN trips my_t ON my_t.id = CASE
       WHEN r.requester_user_id = ? THEN r.requester_trip_id
       ELSE r.target_trip_id
     END
     JOIN trips fr_t ON fr_t.id = CASE
       WHEN r.requester_user_id = ? THEN r.target_trip_id
       ELSE r.requester_trip_id
     END
     WHERE (r.requester_user_id = ? OR r.target_user_id = ?) AND r.status = 'pending'
     ORDER BY my_t.start_date DESC`,
  )
    .bind(session.userId, session.userId, session.userId, session.userId)
    .all<{
      id: string;
      requester_user_id: string;
      target_user_id: string;
      requester_trip_id: string;
      target_trip_id: string;
      status: string;
      overlap_days: number;
      distance_km: number | null;
      matched_by: string;
      my_trip_id: string;
      my_trip_title: string;
      my_trip_place: string | null;
      my_start_date: string;
      my_end_date: string;
      friend_trip_title: string;
      friend_start_date: string;
      friend_end_date: string;
    }>();

  const myAliasSet = new Set(
    [session.name, ...myAliases].map((alias) => alias.trim().toLowerCase()).filter(Boolean),
  );

  const matches = [];
  for (const row of pendingRows.results) {
    const friendUserId =
      row.requester_user_id === session.userId ? row.target_user_id : row.requester_user_id;
    const friendInfo = friendInfoById.get(friendUserId);
    if (!friendInfo) continue;

    const photoRows = await env.DB.prepare(
      `SELECT id, trip_id, taken_at_ms, people_json
       FROM photos
       WHERE trip_id = ? AND user_id = ?
       ORDER BY taken_at_ms ASC`,
    )
      .bind(row.my_trip_id, session.userId)
      .all<{ id: string; trip_id: string; taken_at_ms: number; people_json: string }>();

    const shareable: ShareablePhoto[] = photoRows.results.map((p) => ({
      id: p.id,
      tripId: p.trip_id,
      takenAtMs: p.taken_at_ms,
      people: parseStringArray(p.people_json),
    }));

    // Match only against the friend's aliases so one-tap sharing proposes only photos with them.
    const proposal = buildTripShareProposal(
      row.my_trip_id,
      friendUserId,
      shareable,
      [],
      friendInfo.aliases,
    );
    const peopleByPhotoId = new Map(shareable.map((photo) => [photo.id, photo.people]));
    const withFriendIds: string[] = [];
    const soloIds: string[] = [];
    const otherPeopleIds: string[] = [];
    for (const item of proposal.items) {
      if (item.preselected) {
        withFriendIds.push(item.photoId);
        continue;
      }
      const people = peopleByPhotoId.get(item.photoId) ?? [];
      const hasOtherPerson = people.some((person) => {
        const clean = person.trim().toLowerCase();
        return clean.length > 0 && !myAliasSet.has(clean);
      });
      if (hasOtherPerson) {
        otherPeopleIds.push(item.photoId);
      } else {
        soloIds.push(item.photoId);
      }
    }

    matches.push({
      matchId: row.id,
      friendUserId,
      friendName: friendInfo.name,
      overlapDays: row.overlap_days,
      distanceKm: row.distance_km,
      matchedBy: row.matched_by,
      myTrip: {
        id: row.my_trip_id,
        title: row.my_trip_title,
        placeName: row.my_trip_place,
        startDate: row.my_start_date,
        endDate: row.my_end_date,
      },
      friendTrip: {
        title: row.friend_trip_title,
        startDate: row.friend_start_date,
        endDate: row.friend_end_date,
      },
      shareProposal: {
        totalTripPhotos: proposal.totalCount,
        withFriendIds,
        soloIds,
        otherPeopleIds,
      },
    });
  }

  return jsonResponse({ matches });
};
