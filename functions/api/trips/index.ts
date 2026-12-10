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
    .all();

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
    trips: ownTrips.results,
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
