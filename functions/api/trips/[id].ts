import { z } from 'zod';
import { haversineKm, isValidCoordinate } from '../../../src/core/geo.ts';
import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  readJsonBody,
  verifySameOrigin,
} from '../_lib/http.ts';

const PatchTripSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  placeName: z.string().trim().min(1).max(120).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  status: z.enum(['confirmed', 'maybe', 'dismissed']).optional(),
});

export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
  params,
}) => {
  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const tripId = String(params.id ?? '').trim();
  const trip = await env.DB.prepare(
    `SELECT id, user_id, title, place_name, country, lat, lng,
            start_date, end_date, status, promoted_from_known_place, source
     FROM trips WHERE id = ? AND user_id = ?`,
  )
    .bind(tripId, session.userId)
    .first();

  if (!trip) return errorResponse('Trip not found', 404);

  const photos = await env.DB.prepare(
    `SELECT id, file_name, taken_at_ms, lat, lng, people_json, mime_type, width, height, size_bytes, source
     FROM photos
     WHERE trip_id = ? AND user_id = ?
     ORDER BY taken_at_ms ASC`,
  )
    .bind(tripId, session.userId)
    .all();

  return jsonResponse({ trip, photos: photos.results });
};

export const onRequestPatch: PagesFunction<AppContext['env']> = async ({
  request,
  env,
  params,
}) => {
  const csrfErr = verifySameOrigin(request, env);
  if (csrfErr) return csrfErr;

  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const tripId = String(params.id ?? '').trim();
  const existing = await env.DB.prepare(
    `SELECT id, title, place_name, country, lat, lng, status
     FROM trips WHERE id = ? AND user_id = ?`,
  )
    .bind(tripId, session.userId)
    .first<{
      id: string;
      title: string;
      place_name: string | null;
      country: string | null;
      lat: number | null;
      lng: number | null;
      status: string;
    }>();

  if (!existing) return errorResponse('Trip not found', 404);

  const body = await readJsonBody(request, PatchTripSchema);
  if (!body.ok) return body.response;

  const nextTitle = body.data.title ?? existing.title;
  const nextPlace =
    body.data.placeName !== undefined ? body.data.placeName : existing.place_name;
  const nextCountry =
    body.data.country !== undefined ? body.data.country : existing.country;
  const nextLat = body.data.lat !== undefined ? body.data.lat : existing.lat;
  const nextLng = body.data.lng !== undefined ? body.data.lng : existing.lng;
  const nextStatus = body.data.status ?? existing.status;
  const now = Date.now();

  await env.DB.prepare(
    `UPDATE trips
     SET title = ?, place_name = ?, country = ?, lat = ?, lng = ?, status = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  )
    .bind(
      nextTitle,
      nextPlace,
      nextCountry,
      nextLat,
      nextLng,
      nextStatus,
      now,
      tripId,
      session.userId,
    )
    .run();

  // If the user just confirmed a trip with coordinates, auto-promote any other 1-day "maybe"
  // trips within 50 km so all visits to that destination become confirmed trips.
  const promotedSiblingIds: string[] = [];
  if (
    nextStatus === 'confirmed' &&
    nextLat !== null &&
    nextLng !== null &&
    isValidCoordinate(nextLat, nextLng)
  ) {
    const maybeRows = await env.DB.prepare(
      `SELECT id, lat, lng FROM trips
       WHERE user_id = ? AND status = 'maybe' AND id != ? AND lat IS NOT NULL AND lng IS NOT NULL`,
    )
      .bind(session.userId, tripId)
      .all<{ id: string; lat: number; lng: number }>();

    for (const row of maybeRows.results) {
      if (
        isValidCoordinate(row.lat, row.lng) &&
        haversineKm({ lat: nextLat, lng: nextLng }, { lat: row.lat, lng: row.lng }) <= 50
      ) {
        await env.DB.prepare(
          `UPDATE trips
           SET status = 'confirmed', promoted_from_known_place = 1, updated_at = ?
           WHERE id = ? AND user_id = ?`,
        )
          .bind(now, row.id, session.userId)
          .run();
        promotedSiblingIds.push(row.id);
      }
    }
  }

  return jsonResponse({
    id: tripId,
    status: nextStatus,
    promotedSiblingIds,
  });
};
