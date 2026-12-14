import { z } from 'zod';
import { getSession } from '../../_lib/auth.ts';
import type { AppContext } from '../../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  readJsonBody,
  verifySameOrigin,
} from '../../_lib/http.ts';

const MATCH_STATUS = {
  pending: 'pending',
  accepted: 'accepted',
  declined: 'declined',
} as const;
const DECISION = {
  accept: 'accept',
  decline: 'decline',
} as const;
const FRIENDSHIP_STATUS_ACCEPTED = 'accepted';
const MAX_SELECTED_PHOTOS = 2000;

const RespondMatchSchema = z.object({
  decision: z.enum([DECISION.accept, DECISION.decline]),
  /** Explicit list of photo IDs the user agreed to share from their trip. Never auto-populated server-side. */
  selectedPhotoIds: z.array(z.string().uuid()).max(MAX_SELECTED_PHOTOS).default([]),
});

export const onRequestPost: PagesFunction<AppContext['env']> = async ({
  request,
  env,
  params,
}) => {
  const csrfErr = verifySameOrigin(request, env);
  if (csrfErr) return csrfErr;

  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const matchId = String(params.id ?? '').trim();
  const match = await env.DB.prepare(
    `SELECT id, requester_user_id, target_user_id, requester_trip_id, target_trip_id, trip_group_id, status
     FROM trip_match_requests
     WHERE id = ? AND (requester_user_id = ? OR target_user_id = ?)`,
  )
    .bind(matchId, session.userId, session.userId)
    .first<{
      id: string;
      requester_user_id: string;
      target_user_id: string;
      requester_trip_id: string;
      target_trip_id: string;
      trip_group_id: string | null;
      status: string;
    }>();

  if (!match) return errorResponse('Trip match request not found', 404);
  if (match.status !== MATCH_STATUS.pending) {
    return errorResponse('Trip match request is no longer pending', 409);
  }

  const friendship = await env.DB.prepare(
    `SELECT id FROM friendships
     WHERE status = ?
       AND ((requester_id = ? AND addressee_id = ?)
         OR (requester_id = ? AND addressee_id = ?))
     LIMIT 1`,
  )
    .bind(
      FRIENDSHIP_STATUS_ACCEPTED,
      match.requester_user_id,
      match.target_user_id,
      match.target_user_id,
      match.requester_user_id,
    )
    .first<{ id: string }>();

  if (!friendship) {
    return errorResponse('An accepted friendship is required to respond to a trip match', 403);
  }

  const body = await readJsonBody(request, RespondMatchSchema);
  if (!body.ok) return body.response;

  const now = Date.now();
  if (body.data.decision === DECISION.decline) {
    await env.DB.prepare(
      `UPDATE trip_match_requests SET status = ?, updated_at = ? WHERE id = ? AND status = ?`,
    )
      .bind(MATCH_STATUS.declined, now, matchId, MATCH_STATUS.pending)
      .run();
    return jsonResponse({ matchId, status: MATCH_STATUS.declined, sharedPhotoCount: 0 });
  }

  const myTripId =
    match.requester_user_id === session.userId
      ? match.requester_trip_id
      : match.target_trip_id;
  const friendUserId =
    match.requester_user_id === session.userId
      ? match.target_user_id
      : match.requester_user_id;
  const friendTripId =
    match.requester_user_id === session.userId
      ? match.target_trip_id
      : match.requester_trip_id;

  // Never reuse a group that includes any third user: photos shared in another pair stay private.
  let tripGroupId = match.trip_group_id;
  if (tripGroupId) {
    const thirdMember = await env.DB.prepare(
      `SELECT user_id FROM trip_group_members
       WHERE trip_group_id = ? AND user_id NOT IN (?, ?)
       LIMIT 1`,
    )
      .bind(tripGroupId, session.userId, friendUserId)
      .first<{ user_id: string }>();
    if (thirdMember) tripGroupId = null;
  }

  if (!tripGroupId) {
    const existingPairGroup = await env.DB.prepare(
      `SELECT tgm.trip_group_id
       FROM trip_group_members tgm
       WHERE tgm.trip_id IN (?, ?)
         AND NOT EXISTS (
           SELECT 1 FROM trip_group_members other
           WHERE other.trip_group_id = tgm.trip_group_id
             AND other.user_id NOT IN (?, ?)
         )
       LIMIT 1`,
    )
      .bind(myTripId, friendTripId, session.userId, friendUserId)
      .first<{ trip_group_id: string }>();
    tripGroupId = existingPairGroup?.trip_group_id ?? null;
  }

  if (!tripGroupId) {
    const myTrip = await env.DB.prepare(
      `SELECT title, place_name, lat, lng, start_date, end_date FROM trips WHERE id = ?`,
    )
      .bind(myTripId)
      .first<{
        title: string;
        place_name: string | null;
        lat: number | null;
        lng: number | null;
        start_date: string;
        end_date: string;
      }>();

    tripGroupId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO trip_groups (id, title, place_name, lat, lng, start_date, end_date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        tripGroupId,
        myTrip?.title ?? 'Shared Trip',
        myTrip?.place_name ?? null,
        myTrip?.lat ?? null,
        myTrip?.lng ?? null,
        myTrip?.start_date ?? '',
        myTrip?.end_date ?? '',
        now,
      )
      .run();
  }

  // Add both members to the trip_group (idempotent).
  await env.DB.prepare(
    `INSERT OR IGNORE INTO trip_group_members (trip_group_id, user_id, trip_id, joined_at)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(tripGroupId, session.userId, myTripId, now)
    .run();

  await env.DB.prepare(
    `INSERT OR IGNORE INTO trip_group_members (trip_group_id, user_id, trip_id, joined_at)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(tripGroupId, friendUserId, friendTripId, now)
    .run();

  // Only share photos that belong to THIS user AND THIS trip AND were explicitly selected by the user.
  let sharedCount = 0;
  if (body.data.selectedPhotoIds.length > 0) {
    const ownedPhotos = await env.DB.prepare(
      `SELECT id FROM photos WHERE trip_id = ? AND user_id = ?`,
    )
      .bind(myTripId, session.userId)
      .all<{ id: string }>();
    const ownedSet = new Set(ownedPhotos.results.map((p) => p.id));

    for (const photoId of body.data.selectedPhotoIds) {
      if (!ownedSet.has(photoId)) continue;
      await env.DB.prepare(
        `INSERT OR IGNORE INTO shared_trip_photos (trip_group_id, photo_id, owner_user_id, approved_at)
         VALUES (?, ?, ?, ?)`,
      )
        .bind(tripGroupId, photoId, session.userId, now)
        .run();
      sharedCount += 1;
    }
  }

  await env.DB.prepare(
    `UPDATE trip_match_requests
     SET status = ?, trip_group_id = ?, updated_at = ?
     WHERE id = ? AND status = ?`,
  )
    .bind(MATCH_STATUS.accepted, tripGroupId, now, matchId, MATCH_STATUS.pending)
    .run();

  return jsonResponse({
    matchId,
    tripGroupId,
    status: MATCH_STATUS.accepted,
    sharedPhotoCount: sharedCount,
  });
};
