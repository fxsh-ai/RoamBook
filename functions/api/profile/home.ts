import { z } from 'zod';
import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  readJsonBody,
  verifySameOrigin,
} from '../_lib/http.ts';

const HomeBaseSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(100),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusKm: z.number().min(1).max(500),
});

const UpdateHomeSchema = z.object({
  homeBases: z.array(HomeBaseSchema).max(10),
  personAliases: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
});

export const onRequestPut: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const csrfErr = verifySameOrigin(request, env);
  if (csrfErr) return csrfErr;

  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const body = await readJsonBody(request, UpdateHomeSchema);
  if (!body.ok) return body.response;

  const now = Date.now();
  if (body.data.personAliases !== undefined) {
    await env.DB.prepare(
      `UPDATE users
       SET home_bases_json = ?, person_aliases_json = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(
        JSON.stringify(body.data.homeBases),
        JSON.stringify(body.data.personAliases),
        now,
        session.userId,
      )
      .run();
  } else {
    await env.DB.prepare(
      `UPDATE users SET home_bases_json = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(JSON.stringify(body.data.homeBases), now, session.userId)
      .run();
  }

  return jsonResponse({
    homeBases: body.data.homeBases,
    personAliases: body.data.personAliases ?? JSON.parse(session.personAliasesJson),
  });
};
