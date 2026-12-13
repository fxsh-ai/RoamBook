import { z } from 'zod';
import { getSession } from '../../_lib/auth.ts';
import type { AppContext } from '../../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  verifySameOrigin,
} from '../../_lib/http.ts';
import {
  detectVerifiedImageMime,
  MAX_COMPRESSED_PHOTO_BYTES,
} from '../../_lib/uploadValidation.ts';

const PhotoMetadataSchema = z.object({
  externalId: z.string().min(1).max(200),
  fileName: z.string().min(1).max(255),
  source: z.enum(['takeout', 'upload']).default('takeout'),
  takenAtMs: z.number().int().positive(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  people: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
  width: z.number().int().positive().max(20000).nullable().optional(),
  height: z.number().int().positive().max(20000).nullable().optional(),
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

  const tripId = String(params.id ?? '').trim();
  const owned = await env.DB.prepare('SELECT id FROM trips WHERE id = ? AND user_id = ?')
    .bind(tripId, session.userId)
    .first<{ id: string }>();
  if (!owned) return errorResponse('Trip not found', 404);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return errorResponse('Expected multipart/form-data upload', 400);
  }

  const file = form.get('file');
  const metaRaw = form.get('metadata');
  if (!(file instanceof File) || typeof metaRaw !== 'string') {
    return errorResponse('Missing file or metadata field', 422);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(metaRaw);
  } catch {
    return errorResponse('Invalid metadata JSON', 422);
  }

  const metaResult = PhotoMetadataSchema.safeParse(parsedJson);
  if (!metaResult.success) {
    return errorResponse('Photo metadata validation failed', 422);
  }
  const meta = metaResult.data;

  // Deduplicate by (user_id, source, external_id) before writing.
  const existing = await env.DB.prepare(
    `SELECT id FROM photos WHERE user_id = ? AND source = ? AND external_id = ?`,
  )
    .bind(session.userId, meta.source, meta.externalId)
    .first<{ id: string }>();
  if (existing) {
    return jsonResponse({ id: existing.id, duplicate: true }, 200);
  }

  if (file.size === 0 || file.size > MAX_COMPRESSED_PHOTO_BYTES) {
    return errorResponse('Photo must be between 1 byte and 5 MB', 413);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const verifiedMime = detectVerifiedImageMime(bytes);
  if (!verifiedMime) {
    return errorResponse('Only JPEG, PNG, and WebP images are allowed', 415);
  }

  const photoId = crypto.randomUUID();
  const ext =
    verifiedMime === 'image/webp' ? 'webp' : verifiedMime === 'image/png' ? 'png' : 'jpg';
  const storageKey = `d1/users/${session.userId}/trips/${tripId}/${photoId}.${ext}`;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO photos (
        id, user_id, trip_id, r2_key, source, external_id, file_name,
        taken_at_ms, lat, lng, people_json, mime_type, width, height, size_bytes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      photoId,
      session.userId,
      tripId,
      storageKey,
      meta.source,
      meta.externalId,
      meta.fileName,
      meta.takenAtMs,
      meta.lat ?? null,
      meta.lng ?? null,
      JSON.stringify(meta.people),
      verifiedMime,
      meta.width ?? null,
      meta.height ?? null,
      bytes.byteLength,
      Date.now(),
    ),
    env.DB.prepare(
      `INSERT INTO photo_blobs (photo_id, mime_type, data) VALUES (?, ?, ?)`,
    ).bind(photoId, verifiedMime, bytes),
  ]);

  return jsonResponse({ id: photoId, duplicate: false, sizeBytes: bytes.byteLength }, 201);
};
