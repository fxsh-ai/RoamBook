import {
  randomBase64Url,
  sha256Base64Url,
} from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import { errorResponse, getAppOrigin } from '../_lib/http.ts';

const GOOGLE_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/photospicker.mediaitems.readonly',
].join(' ');

export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return errorResponse(
      'Google OAuth is not configured yet (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .dev.vars)',
      503,
    );
  }

  const origin = getAppOrigin(request, env);
  const redirectUri = `${origin}/api/auth/google/callback`;

  const state = randomBase64Url(24);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const expiresAt = Date.now() + 10 * 60 * 1000;

  await env.DB.prepare(
    `INSERT INTO oauth_states (state, code_verifier, redirect_after, expires_at)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(state, codeVerifier, '/', expiresAt)
    .run();

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', GOOGLE_SCOPES);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');

  return Response.redirect(authUrl.toString(), 302);
};
