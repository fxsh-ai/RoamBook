import { buildClearSessionCookie, getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import { jsonResponse, verifySameOrigin } from '../_lib/http.ts';

export const onRequestPost: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const csrfErr = verifySameOrigin(request, env);
  if (csrfErr) return csrfErr;

  const session = await getSession(request, env);
  if (session) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
      .bind(session.tokenHash)
      .run();
  }

  return jsonResponse(
    { ok: true },
    200,
    { 'Set-Cookie': buildClearSessionCookie(request, env) },
  );
};
