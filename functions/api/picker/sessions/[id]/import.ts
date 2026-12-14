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

const MS_PER_DAY = 86_400_000;
const DAY_END_OFFSET_MS = MS_PER_DAY - 1;
const DATE_SLACK_DAYS = 1;

const ImportPickerSchema = z.object({
  existingTripId: z.string().trim().min(1).max(128).optional(),
});

export interface PickerTripCandidate {
  id: string;
  start_date: string;
  end_date: string;
}

/**
 * Finds the user's trip whose date range covers `takenAtMs` (allowing 1 calendar day of slack
 * on either end). When several trips match, prefers the trip containing the timestamp, then the
 * smallest distance to the trip's date range, then the closest trip midpoint.
 */
export function findMatchingTripForTimestamp(
  takenAtMs: number,
  trips: readonly PickerTripCandidate[],
): PickerTripCandidate | null {
  if (!Number.isFinite(takenAtMs)) return null;
  const photoDayMs = Date.parse(`${new Date(takenAtMs).toISOString().slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(photoDayMs)) return null;

  const slackMs = DATE_SLACK_DAYS * MS_PER_DAY;
  let best: PickerTripCandidate | null = null;
  let bestRangeDist = Infinity;
  let bestMidpointDist = Infinity;

  for (const trip of trips) {
    const startMs = Date.parse(`${trip.start_date}T00:00:00Z`);
    const endDayMs = Date.parse(`${trip.end_date}T00:00:00Z`);
    if (!Number.isFinite(startMs) || !Number.isFinite(endDayMs)) continue;
    if (photoDayMs < startMs - slackMs || photoDayMs > endDayMs + slackMs) continue;

    const endInclusiveMs = endDayMs + DAY_END_OFFSET_MS;
    const rangeDist =
      takenAtMs < startMs
        ? startMs - takenAtMs
        : takenAtMs > endInclusiveMs
          ? takenAtMs - endInclusiveMs
          : 0;
    const midpointMs = (startMs + endInclusiveMs) / 2;
    const midpointDist = Math.abs(takenAtMs - midpointMs);

    if (
      !best ||
      rangeDist < bestRangeDist ||
      (rangeDist === bestRangeDist &&
        (midpointDist < bestMidpointDist ||
          (midpointDist === bestMidpointDist && trip.id < best.id)))
    ) {
      best = trip;
      bestRangeDist = rangeDist;
      bestMidpointDist = midpointDist;
    }
  }

  return best;
}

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

  let forcedTripId: string | null = null;
  let userTrips: PickerTripCandidate[] = [];

  if (body.data.existingTripId) {
    const owned = await env.DB.prepare(
      `SELECT id FROM trips WHERE id = ? AND user_id = ? AND status != 'dismissed'`,
    )
      .bind(body.data.existingTripId, session.userId)
      .first<{ id: string }>();
    if (!owned) return errorResponse('Trip not found', 404);
    forcedTripId = owned.id;
  } else {
    const rows = await env.DB.prepare(
      `SELECT id, start_date, end_date
       FROM trips
       WHERE user_id = ? AND status != 'dismissed'`,
    )
      .bind(session.userId)
      .all<PickerTripCandidate>();
    userTrips = rows.results;
  }

  const now = Date.now();
  const affectedTripIds = new Set<string>();
  let importedCount = 0;
  let skippedDuplicateCount = 0;
  let unmatchedCount = 0;
  let failedCount = 0;

  for (const item of photoItems) {
    const parsedCreateMs =
      item.createTime !== undefined ? Date.parse(item.createTime) : NaN;
    const hasValidTime = Number.isFinite(parsedCreateMs);

    let targetTripId = forcedTripId;
    if (!targetTripId) {
      if (!hasValidTime) {
        unmatchedCount += 1;
        continue;
      }
      const matchedTrip = findMatchingTripForTimestamp(parsedCreateMs, userTrips);
      if (!matchedTrip) {
        unmatchedCount += 1;
        continue;
      }
      targetTripId = matchedTrip.id;
    }

    const existing = await env.DB.prepare(
      `SELECT id FROM photos WHERE user_id = ? AND source = 'picker' AND external_id = ?`,
    )
      .bind(session.userId, item.id)
      .first<{ id: string }>();

    if (existing) {
      skippedDuplicateCount += 1;
      continue;
    }

    const baseUrl = item.mediaFile?.baseUrl;
    if (!baseUrl) {
      failedCount += 1;
      continue;
    }

    try {
      const { bytes, mimeType } = await fetchGooglePhotosMediaBytes(
        baseUrl,
        accessToken,
        1600,
      );
      const photoId = crypto.randomUUID();
      const ext = mimeType === 'image/webp' ? 'webp' : mimeType === 'image/png' ? 'png' : 'jpg';
      const storageKey = `d1/users/${session.userId}/trips/${targetTripId}/${photoId}.${ext}`;
      const takenAtMs = hasValidTime ? parsedCreateMs : now;

      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO photos (
            id, user_id, trip_id, r2_key, source, external_id, file_name,
            taken_at_ms, lat, lng, people_json, mime_type, width, height, size_bytes, created_at
          ) VALUES (?, ?, ?, ?, 'picker', ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`,
        ).bind(
          photoId,
          session.userId,
          targetTripId,
          storageKey,
          item.id,
          item.mediaFile?.filename ?? `${item.id}.${ext}`,
          takenAtMs,
          null,
          null,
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

      affectedTripIds.add(targetTripId);
      importedCount += 1;
    } catch (err) {
      console.error('Picker item import failed:', item.id, err);
      failedCount += 1;
    }
  }

  return jsonResponse({
    tripIds: [...affectedTripIds],
    importedCount,
    skippedDuplicateCount,
    unmatchedCount,
    failedCount,
  });
};
