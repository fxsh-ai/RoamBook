import { z } from 'zod';
import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  readJsonBody,
  verifySameOrigin,
} from '../_lib/http.ts';

const MAX_EXTERNAL_IDS = 500;
// Keep bound parameters well below SQLite / Cloudflare D1's 100-variable limit per query.
const SQL_IN_CHUNK_SIZE = 80;

const KnownPhotosSchema = z.object({
  source: z.enum(['takeout', 'picker', 'upload']).default('takeout'),
  externalIds: z.array(z.string().min(1).max(200)).max(MAX_EXTERNAL_IDS),
});

export const onRequestPost: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const csrfErr = verifySameOrigin(request, env);
  if (csrfErr) return csrfErr;

  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const body = await readJsonBody(request, KnownPhotosSchema);
  if (!body.ok) return body.response;

  const uniqueIds = [...new Set(body.data.externalIds)];
  if (uniqueIds.length === 0) {
    return jsonResponse({ knownIds: [] });
  }

  const knownIds: string[] = [];
  for (let i = 0; i < uniqueIds.length; i += SQL_IN_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + SQL_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = await env.DB.prepare(
      `SELECT external_id
       FROM photos
       WHERE user_id = ? AND source = ? AND external_id IN (${placeholders})`,
    )
      .bind(session.userId, body.data.source, ...chunk)
      .all<{ external_id: string }>();
    for (const row of rows.results) {
      knownIds.push(row.external_id);
    }
  }

  return jsonResponse({ knownIds });
};
