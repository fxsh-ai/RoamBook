import { buildSessionCookie, createSession } from '../../_lib/auth.ts';
import type { AppContext } from '../../_lib/env.ts';
import { errorResponse, getAppOrigin } from '../../_lib/http.ts';

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

interface GoogleUserInfo {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const oauthError = url.searchParams.get('error');

  const origin = getAppOrigin(request, env);
  const redirectWithError = (codeName: 'cancelled' | 'expired' | 'failed') =>
    new Response(null, {
      status: 302,
      headers: {
        Location: `${origin}/?auth_error=${codeName}`,
        'Cache-Control': 'no-store',
      },
    });

  if (oauthError) {
    return redirectWithError(oauthError === 'access_denied' ? 'cancelled' : 'failed');
  }
  if (!code || !state) {
    return errorResponse('Missing OAuth code or state', 400);
  }

  const now = Date.now();
  const stateRow = await env.DB.prepare(
    `SELECT state, code_verifier, redirect_after, expires_at
     FROM oauth_states
     WHERE state = ?`,
  )
    .bind(state)
    .first<{
      state: string;
      code_verifier: string;
      redirect_after: string;
      expires_at: number;
    }>();

  // Single-use state: delete immediately regardless of expiry.
  await env.DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();

  if (!stateRow || stateRow.expires_at < now) {
    return redirectWithError('expired');
  }

  const redirectUri = `${origin}/api/auth/google/callback`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      code,
      code_verifier: stateRow.code_verifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    return errorResponse('Failed to exchange Google OAuth code', 502);
  }

  const tokens = (await tokenRes.json()) as GoogleTokenResponse;
  if (!tokens.access_token) {
    return errorResponse('Google did not return an access token', 502);
  }

  const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!profileRes.ok) {
    return errorResponse('Failed to read Google user profile', 502);
  }

  const profile = (await profileRes.json()) as GoogleUserInfo;
  if (!profile.sub || !profile.email) {
    return errorResponse('Incomplete Google profile response', 502);
  }
  if (profile.email_verified === false) {
    return errorResponse('Google account email must be verified', 403);
  }

  const displayName = (profile.name ?? profile.email.split('@')[0] ?? 'Traveler').trim();
  const existing = await env.DB.prepare('SELECT id FROM users WHERE google_sub = ?')
    .bind(profile.sub)
    .first<{ id: string }>();

  let userId: string;
  if (existing) {
    userId = existing.id;
    await env.DB.prepare(
      `UPDATE users SET email = ?, name = ?, avatar_url = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(profile.email.toLowerCase(), displayName, profile.picture ?? null, now, userId)
      .run();
  } else {
    userId = crypto.randomUUID();
    const defaultAliases = JSON.stringify([displayName, displayName.split(' ')[0]].filter(Boolean));
    await env.DB.prepare(
      `INSERT INTO users (
        id, google_sub, email, name, avatar_url, home_bases_json, person_aliases_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?)`,
    )
      .bind(
        userId,
        profile.sub,
        profile.email.toLowerCase(),
        displayName,
        profile.picture ?? null,
        defaultAliases,
        now,
        now,
      )
      .run();
  }

  const { rawToken } = await createSession(env, {
    userId,
    googleAccessToken: tokens.access_token,
    googleRefreshToken: tokens.refresh_token ?? null,
    googleTokenExpiresAt: now + (tokens.expires_in ?? 3600) * 1000,
  });

  const redirectPath = stateRow.redirect_after.startsWith('/')
    ? stateRow.redirect_after
    : '/';

  return new Response(null, {
    status: 302,
    headers: {
      Location: `${origin}${redirectPath}`,
      'Set-Cookie': buildSessionCookie(rawToken, request, env),
      'Cache-Control': 'no-store',
    },
  });
};
