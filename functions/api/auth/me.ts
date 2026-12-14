import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import { jsonResponse } from '../_lib/http.ts';

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const googleOAuthConfigured = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  const session = await getSession(request, env);
  if (!session) {
    return jsonResponse({ authenticated: false, googleOAuthConfigured, user: null });
  }

  return jsonResponse({
    authenticated: true,
    googleOAuthConfigured,
    user: {
      id: session.userId,
      email: session.email,
      name: session.name,
      avatarUrl: session.avatarUrl,
      homeBases: safeJsonParse(session.homeBasesJson, []),
      personAliases: safeJsonParse(session.personAliasesJson, []),
      hasGooglePickerAccess: Boolean(
        session.googleAccessToken || session.googleRefreshToken,
      ),
    },
  });
};
