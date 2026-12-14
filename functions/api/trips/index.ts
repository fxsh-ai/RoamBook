import { z } from 'zod';
import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  readJsonBody,
  verifySameOrigin,
} from '../_lib/http.ts';

const CreateTripSchema = z.object({
  title: z.string().trim().min(1).max(120),
  placeName: z.string().trim().max(120).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(['confirmed', 'maybe']).default('confirmed'),
  promotedFromKnownPlace: z.boolean().optional(),
  source: z.enum(['takeout', 'picker', 'manual']).default('takeout'),
});

export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const ownTrips = await env.DB.prepare(
    `SELECT
       t.id, t.title, t.place_name, t.country, t.lat, t.lng,
       t.start_date, t.end_date, t.status, t.promoted_from_known_place, t.source,
       COUNT(p.id) AS photo_count
     FROM trips t
     LEFT JOIN photos p ON p.trip_id = t.id
     WHERE t.user_id = ? AND t.status != 'dismissed'
     GROUP BY t.id
     ORDER BY t.start_date DESC`,
  )
    .bind(session.userId)
    .all<{
      id: string;
      title: string;
      place_name: string | null;
      country: string | null;
      lat: number | null;
      lng: number | null;
      start_date: string;
      end_date: string;
      status: string;
      promoted_from_known_place: number;
      source: string;
      photo_count: number;
    }>();

  const photoRows = await env.DB.prepare(
    `SELECT id, trip_id, file_name, taken_at_ms, lat, lng, width, height
     FROM photos
     WHERE user_id = ?
     ORDER BY taken_at_ms ASC`,
  )
    .bind(session.userId)
    .all<{
      id: string;
      trip_id: string;
      file_name: string;
      taken_at_ms: number;
      lat: number | null;
      lng: number | null;
      width: number | null;
      height: number | null;
    }>();

  const photosByTrip = new Map<string, typeof photoRows.results>();
  for (const photo of photoRows.results) {
    const list = photosByTrip.get(photo.trip_id);
    if (list) list.push(photo);
    else photosByTrip.set(photo.trip_id, [photo]);
  }

  // Photos friends chose to share into a trip group show up only while both users are in that
  // group and remain accepted friends.
  const sharedPhotoRows = await env.DB.prepare(
    `SELECT p.id, m.trip_id, u.name AS owner_name, p.taken_at_ms, p.lat, p.lng, p.width, p.height
     FROM trip_group_members m
     JOIN shared_trip_photos stp
       ON stp.trip_group_id = m.trip_group_id
      AND stp.owner_user_id != m.user_id
     JOIN trip_group_members owner_m
       ON owner_m.trip_group_id = stp.trip_group_id
      AND owner_m.user_id = stp.owner_user_id
     JOIN friendships f
       ON f.status = 'accepted'
      AND ((f.requester_id = m.user_id AND f.addressee_id = stp.owner_user_id)
        OR (f.requester_id = stp.owner_user_id AND f.addressee_id = m.user_id))
     JOIN photos p ON p.id = stp.photo_id AND p.user_id = stp.owner_user_id
     JOIN users u ON u.id = stp.owner_user_id
     WHERE m.user_id = ?`,
  )
    .bind(session.userId)
    .all<{
      id: string;
      trip_id: string;
      owner_name: string;
      taken_at_ms: number;
      lat: number | null;
      lng: number | null;
      width: number | null;
      height: number | null;
    }>();

  for (const { owner_name, ...photo } of sharedPhotoRows.results) {
    const shared = { ...photo, file_name: `Shared by ${owner_name}` };
    const list = photosByTrip.get(photo.trip_id);
    if (!list) photosByTrip.set(photo.trip_id, [shared]);
    else if (!list.some((p) => p.id === photo.id)) list.push(shared);
  }
  for (const list of photosByTrip.values()) list.sort((a, b) => a.taken_at_ms - b.taken_at_ms);

  const memberRows = await env.DB.prepare(
    `SELECT m1.trip_id, u.id AS friend_id, u.name AS friend_name
     FROM trip_group_members m1
     JOIN trip_group_members m2 ON m2.trip_group_id = m1.trip_group_id AND m2.user_id != m1.user_id
     JOIN users u ON u.id = m2.user_id
     WHERE m1.user_id = ?`,
  )
    .bind(session.userId)
    .all<{ trip_id: string; friend_id: string; friend_name: string }>();

  const friendsByTrip = new Map<string, { id: string; name: string }[]>();
  for (const row of memberRows.results) {
    const list = friendsByTrip.get(row.trip_id) ?? [];
    if (!list.some((f) => f.id === row.friend_id)) {
      list.push({ id: row.friend_id, name: row.friend_name });
    }
    friendsByTrip.set(row.trip_id, list);
  }

  const trips = ownTrips.results.map((t) => ({
    ...t,
    photos: photosByTrip.get(t.id) ?? [],
    friends: friendsByTrip.get(t.id) ?? [],
  }));

  const sharedGroups = await env.DB.prepare(
    `SELECT
       tg.id, tg.title, tg.place_name, tg.lat, tg.lng, tg.start_date, tg.end_date,
       (SELECT COUNT(*) FROM shared_trip_photos stp WHERE stp.trip_group_id = tg.id) AS shared_photo_count,
       (SELECT GROUP_CONCAT(u.name, ', ')
        FROM trip_group_members m2
        JOIN users u ON u.id = m2.user_id
        WHERE m2.trip_group_id = tg.id AND m2.user_id != ?) AS friend_names
     FROM trip_groups tg
     JOIN trip_group_members tgm ON tgm.trip_group_id = tg.id
     WHERE tgm.user_id = ?
     ORDER BY tg.start_date DESC`,
  )
    .bind(session.userId, session.userId)
    .all();

  return jsonResponse({
    trips,
    sharedTrips: sharedGroups.results,
  });
};

export const onRequestPost: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const csrfErr = verifySameOrigin(request, env);
  if (csrfErr) return csrfErr;

  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const body = await readJsonBody(request, CreateTripSchema);
  if (!body.ok) return body.response;

  const id = crypto.randomUUID();
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO trips (
      id, user_id, title, place_name, country, lat, lng,
      start_date, end_date, status, promoted_from_known_place, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      session.userId,
      body.data.title,
      body.data.placeName ?? null,
      body.data.country ?? null,
      body.data.lat ?? null,
      body.data.lng ?? null,
      body.data.startDate,
      body.data.endDate,
      body.data.status,
      body.data.promotedFromKnownPlace ? 1 : 0,
      body.data.source,
      now,
      now,
    )
    .run();

  return jsonResponse({ id, status: body.data.status }, 201);
};
