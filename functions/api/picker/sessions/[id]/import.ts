import { z } from 'zod';
import { getSession, getValidGoogleAccessToken } from '../../../_lib/auth.ts';
import type { AppContext } from '../../../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  readJsonBody,
  verifySameOrigin,
} from '../../../_lib/http.ts';
import { fetchGooglePhotosMediaBytes } from '../../../_lib/uploadValidation.ts';
import { listAllPickedItems } from '../[id].ts';

const ImportPickerSchema = z.object({
  title: z.string().trim().min(1).max(120),
  placeName: z.string().trim().min(1).max(120),
  country: z.string().trim().max(80).nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  existingTripId: z.string().uuid().optional(),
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

  const sessionId = String(params.id ?? '').trim();
  if (!sessionId || !/^[a-zA-Z0-9._-]+$/.test(sessionId)) {
    return errorResponse('Invalid picker session ID', 400);
  }

  const body = await readJsonBody(request, ImportPickerSchema);
  if (!body.ok) return body.response;

  const accessToken = await getValidGoogleAccessToken(env, session);
  if (!accessToken) {
    return errorResponse('Google Photos session expired; please sign in again', 401);
  }

  const items = await listAllPickedItems(sessionId, accessToken);
  const photoItems = items.filter((item) => item.type !== 'VIDEO' && item.mediaFile?.baseUrl);
  if (photoItems.length === 0) {
    return errorResponse('No importable photos found in this picker session', 400);
  }

  const timestamps = photoItems
    .map((i) => (i.createTime ? Date.parse(i.createTime) : Date.now()))
    .filter((ms) => Number.isFinite(ms))
    .sort((a, b) => a - b);

  const startDate = new Date(timestamps[0] ?? Date.now()).toISOString().slice(0, 10);
  const endDate = new Date(timestamps[timestamps.length - 1] ?? Date.now())
    .toISOString()
    .slice(0, 10);

  const now = Date.now();
  let tripId = body.data.existingTripId;

  if (tripId) {
    const owned = await env.DB.prepare('SELECT id FROM trips WHERE id = ? AND user_id = ?')
      .bind(tripId, session.userId)
      .first<{ id: string }>();
    if (!owned) return errorResponse('Trip not found', 404);
  } else {
    tripId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO trips (
        id, user_id, title, place_name, country, lat, lng,
        start_date, end_date, status, promoted_from_known_place, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', 0, 'picker', ?, ?)`,
    )
      .bind(
        tripId,
        session.userId,
        body.data.title,
        body.data.placeName,
        body.data.country ?? null,
        body.data.lat ?? null,
        body.data.lng ?? null,
        startDate,
        endDate,
        now,
        now,
      )
      .run();
  }

  let importedCount = 0;
  let skippedDuplicateCount = 0;
  let failedCount = 0;

  for (const item of photoItems) {
    const existing = await env.DB.prepare(
      `SELECT id FROM photos WHERE user_id = ? AND source = 'picker' AND external_id = ?`,
    )
      .bind(session.userId, item.id)
      .first<{ id: string }>();

    if (existing) {
      skippedDuplicateCount += 1;
      continue;
    }

    try {
      const { bytes, mimeType } = await fetchGooglePhotosMediaBytes(
        item.mediaFile!.baseUrl!,
        accessToken,
        1600,
      );
      const photoId = crypto.randomUUID();
      const ext = mimeType === 'image/webp' ? 'webp' : mimeType === 'image/png' ? 'png' : 'jpg';
      const storageKey = `d1/users/${session.userId}/trips/${tripId}/${photoId}.${ext}`;

      const takenAtMs = item.createTime && Number.isFinite(Date.parse(item.createTime))
        ? Date.parse(item.createTime)
        : now;

      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO photos (
            id, user_id, trip_id, r2_key, source, external_id, file_name,
            taken_at_ms, lat, lng, people_json, mime_type, width, height, size_bytes, created_at
          ) VALUES (?, ?, ?, ?, 'picker', ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`,
        ).bind(
          photoId,
          session.userId,
          tripId,
          storageKey,
          item.id,
          item.mediaFile?.filename ?? `${item.id}.${ext}`,
          takenAtMs,
          body.data.lat ?? null,
          body.data.lng ?? null,
          mimeType,
          item.mediaFile?.mediaFileMetadata?.width ?? null,
          item.mediaFile?.mediaFileMetadata?.height ?? null,
          bytes.byteLength,
          now,
        ),
        env.DB.prepare(
          `INSERT INTO photo_blobs (photo_id, mime_type, data) VALUES (?, ?, ?)`,
        ).bind(photoId, mimeType, bytes),
      ]);

      importedCount += 1;
    } catch (err) {
      console.error('Picker item import failed:', item.id, err);
      failedCount += 1;
    }
  }

  return jsonResponse({
    tripId,
    importedCount,
    skippedDuplicateCount,
    failedCount,
  });
};
