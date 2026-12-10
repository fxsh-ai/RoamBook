import { z } from 'zod';
import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  readJsonBody,
  verifySameOrigin,
} from '../_lib/http.ts';

const PatchFriendSchema = z.object({
  action: z.enum(['accept', 'decline']).optional(),
  aliasInMyPhotos: z.string().trim().max(80).nullable().optional(),
});

export const onRequestPatch: PagesFunction<AppContext['env']> = async ({
  request,
  env,
  params,
}) => {
  const csrfErr = verifySameOrigin(request, env);
  if (csrfErr) return csrfErr;

  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const friendshipId = String(params.id ?? '').trim();
  const row = await env.DB.prepare(
    `SELECT id, requester_id, addressee_id, status, requester_friend_alias, addressee_friend_alias
     FROM friendships
     WHERE id = ? AND (requester_id = ? OR addressee_id = ?)`,
  )
    .bind(friendshipId, session.userId, session.userId)
    .first<{
      id: string;
      requester_id: string;
      addressee_id: string;
      status: string;
      requester_friend_alias: string | null;
      addressee_friend_alias: string | null;
    }>();

  if (!row) return errorResponse('Friend request not found', 404);

  const body = await readJsonBody(request, PatchFriendSchema);
  if (!body.ok) return body.response;

  let nextStatus = row.status;
  if (body.data.action) {
    if (row.addressee_id !== session.userId) {
      return errorResponse('Only the recipient can accept or decline a friend request', 403);
    }
    nextStatus = body.data.action === 'accept' ? 'accepted' : 'declined';
  }

  const isRequester = row.requester_id === session.userId;
  const nextRequesterAlias =
    isRequester && body.data.aliasInMyPhotos !== undefined
      ? body.data.aliasInMyPhotos
      : row.requester_friend_alias;
  const nextAddresseeAlias =
    !isRequester && body.data.aliasInMyPhotos !== undefined
      ? body.data.aliasInMyPhotos
      : row.addressee_friend_alias;

  await env.DB.prepare(
    `UPDATE friendships
     SET status = ?, requester_friend_alias = ?, addressee_friend_alias = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(nextStatus, nextRequesterAlias, nextAddresseeAlias, Date.now(), friendshipId)
    .run();

  return jsonResponse({ friendshipId, status: nextStatus });
};
