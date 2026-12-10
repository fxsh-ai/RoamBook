import { z } from 'zod';
import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  readJsonBody,
  verifySameOrigin,
} from '../_lib/http.ts';

const AddFriendSchema = z.object({
  email: z.string().trim().email().max(254),
  friendAliasInMyPhotos: z.string().trim().max(80).nullable().optional(),
});

export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const rows = await env.DB.prepare(
    `SELECT
       f.id, f.status, f.requester_id, f.addressee_id,
       f.requester_friend_alias, f.addressee_friend_alias,
       u.id AS friend_user_id, u.name AS friend_name, u.email AS friend_email, u.avatar_url AS friend_avatar_url
     FROM friendships f
     JOIN users u ON u.id = CASE
       WHEN f.requester_id = ? THEN f.addressee_id
       ELSE f.requester_id
     END
     WHERE (f.requester_id = ? OR f.addressee_id = ?) AND f.status != 'declined'
     ORDER BY f.updated_at DESC`,
  )
    .bind(session.userId, session.userId, session.userId)
    .all<{
      id: string;
      status: string;
      requester_id: string;
      addressee_id: string;
      requester_friend_alias: string | null;
      addressee_friend_alias: string | null;
      friend_user_id: string;
      friend_name: string;
      friend_email: string;
      friend_avatar_url: string | null;
    }>();

  const friends = rows.results.map((r) => ({
    friendshipId: r.id,
    status: r.status,
    direction: r.requester_id === session.userId ? 'outgoing' : 'incoming',
    friendUserId: r.friend_user_id,
    name: r.friend_name,
    email: r.friend_email,
    avatarUrl: r.friend_avatar_url,
    aliasInMyPhotos:
      r.requester_id === session.userId
        ? r.requester_friend_alias
        : r.addressee_friend_alias,
  }));

  return jsonResponse({ friends });
};

export const onRequestPost: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const csrfErr = verifySameOrigin(request, env);
  if (csrfErr) return csrfErr;

  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const body = await readJsonBody(request, AddFriendSchema);
  if (!body.ok) return body.response;

  const targetEmail = body.data.email.toLowerCase();
  if (targetEmail === session.email.toLowerCase()) {
    return errorResponse('You cannot add yourself as a friend', 400);
  }

  const target = await env.DB.prepare('SELECT id, name FROM users WHERE email = ?')
    .bind(targetEmail)
    .first<{ id: string; name: string }>();

  if (!target) {
    return errorResponse('No account found with that Google email yet', 404);
  }

  const existing = await env.DB.prepare(
    `SELECT id, status FROM friendships
     WHERE (requester_id = ? AND addressee_id = ?)
        OR (requester_id = ? AND addressee_id = ?)`,
  )
    .bind(session.userId, target.id, target.id, session.userId)
    .first<{ id: string; status: string }>();

  if (existing) {
    return errorResponse(`Friend relationship already exists (${existing.status})`, 409);
  }

  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO friendships (
      id, requester_id, addressee_id, status, requester_friend_alias, created_at, updated_at
    ) VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
  )
    .bind(
      id,
      session.userId,
      target.id,
      body.data.friendAliasInMyPhotos ?? target.name,
      now,
      now,
    )
    .run();

  return jsonResponse({ friendshipId: id, status: 'pending' }, 201);
};
