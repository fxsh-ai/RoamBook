import type { Env } from './env.ts';
import { getAppOrigin } from './http.ts';

export const SESSION_COOKIE_NAME = 'roambook_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

export interface AuthenticatedSession {
  tokenHash: string;
  userId: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  homeBasesJson: string;
  personAliasesJson: string;
  googleAccessToken: string | null;
  googleRefreshToken: string | null;
  googleTokenExpiresAt: number | null;
}

export function randomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Base64Url(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toBase64Url(new Uint8Array(digest));
}

export function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookie(
  rawToken: string,
  request: Request,
  env: Env,
  maxAgeSeconds = SESSION_TTL_SECONDS,
): string {
  const isSecure = getAppOrigin(request, env).startsWith('https://');
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(request: Request, env: Env): string {
  return buildSessionCookie('', request, env, 0);
}

export async function createSession(
  env: Env,
  params: {
    userId: string;
    googleAccessToken: string | null;
    googleRefreshToken: string | null;
    googleTokenExpiresAt: number | null;
  },
): Promise<{ rawToken: string; tokenHash: string }> {
  const rawToken = randomBase64Url(32);
  const tokenHash = await sha256Base64Url(rawToken);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_SECONDS * 1000;

  await env.DB.prepare(
    `INSERT INTO sessions (
      token_hash, user_id, google_access_token, google_refresh_token,
      google_token_expires_at, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      tokenHash,
      params.userId,
      params.googleAccessToken,
      params.googleRefreshToken,
      params.googleTokenExpiresAt,
      expiresAt,
      now,
    )
    .run();

  return { rawToken, tokenHash };
}

export async function getSession(
  request: Request,
  env: Env,
): Promise<AuthenticatedSession | null> {
  const rawToken = parseCookie(request.headers.get('Cookie'), SESSION_COOKIE_NAME);
  if (!rawToken) return null;

  const tokenHash = await sha256Base64Url(rawToken);
  const now = Date.now();

  const row = await env.DB.prepare(
    `SELECT
      s.token_hash, s.user_id, s.google_access_token, s.google_refresh_token,
      s.google_token_expires_at,
      u.email, u.name, u.avatar_url, u.home_bases_json, u.person_aliases_json
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(tokenHash, now)
    .first<{
      token_hash: string;
      user_id: string;
      google_access_token: string | null;
      google_refresh_token: string | null;
      google_token_expires_at: number | null;
      email: string;
      name: string;
      avatar_url: string | null;
      home_bases_json: string;
      person_aliases_json: string;
    }>();

  if (!row) return null;

  return {
    tokenHash: row.token_hash,
    userId: row.user_id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    homeBasesJson: row.home_bases_json,
    personAliasesJson: row.person_aliases_json,
    googleAccessToken: row.google_access_token,
    googleRefreshToken: row.google_refresh_token,
    googleTokenExpiresAt: row.google_token_expires_at,
  };
}

/**
 * Returns a fresh Google OAuth access token for Photos Picker API calls,
 * refreshing via refresh_token if the stored token is expired or within 60 seconds of expiry.
 */
export async function getValidGoogleAccessToken(
  env: Env,
  session: AuthenticatedSession,
): Promise<string | null> {
  const now = Date.now();
  if (
    session.googleAccessToken &&
    session.googleTokenExpiresAt &&
    session.googleTokenExpiresAt > now + 60_000
  ) {
    return session.googleAccessToken;
  }

  if (!session.googleRefreshToken) {
    return session.googleAccessToken;
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: session.googleRefreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!res.ok) return null;
  const payload = (await res.json()) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!payload.access_token) return null;

  const expiresAt = now + (payload.expires_in ?? 3600) * 1000;
  await env.DB.prepare(
    `UPDATE sessions
     SET google_access_token = ?, google_token_expires_at = ?
     WHERE token_hash = ?`,
  )
    .bind(payload.access_token, expiresAt, session.tokenHash)
    .run();

  return payload.access_token;
}
