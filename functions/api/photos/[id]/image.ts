import { getSession } from '../../_lib/auth.ts';
import type { AppContext } from '../../_lib/env.ts';
import { errorResponse } from '../../_lib/http.ts';

/**
 * Streams a stored photo from D1 only if the caller owns it OR is a member of a trip_group
 * for which the photo owner explicitly approved sharing this exact photo.
 */
export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
  params,
}) => {
  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const photoId = String(params.id ?? '').trim();
  const photo = await env.DB.prepare(
    `SELECT p.id, p.user_id, COALESCE(pb.mime_type, p.mime_type) AS mime_type, pb.data
     FROM photos p
     LEFT JOIN photo_blobs pb ON pb.photo_id = p.id
     WHERE p.id = ?
       AND (
         p.user_id = ?
         OR EXISTS (
           SELECT 1
           FROM shared_trip_photos stp
           JOIN trip_group_members tgm ON tgm.trip_group_id = stp.trip_group_id
           WHERE stp.photo_id = p.id AND tgm.user_id = ?
         )
       )`,
  )
    .bind(photoId, session.userId, session.userId)
    .first<{
      id: string;
      user_id: string;
      mime_type: string;
      data: ArrayBuffer | number[] | Uint8Array | null;
    }>();

  if (!photo) return errorResponse('Photo not found', 404);
  if (!photo.data) return errorResponse('Photo asset missing', 404);

  const bytes =
    photo.data instanceof Uint8Array
      ? photo.data
      : photo.data instanceof ArrayBuffer
        ? new Uint8Array(photo.data)
        : new Uint8Array(photo.data);

  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': photo.mime_type || 'image/jpeg',
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
