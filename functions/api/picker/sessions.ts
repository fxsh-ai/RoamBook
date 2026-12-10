import { z } from 'zod';
import { getSession, getValidGoogleAccessToken } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import {
  errorResponse,
  jsonResponse,
  verifySameOrigin,
} from '../_lib/http.ts';

const CreateSessionSchema = z
  .object({
    maxItemCount: z.number().int().min(1).max(2000).optional(),
  })
  .optional();

export const onRequestPost: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const csrfErr = verifySameOrigin(request, env);
  if (csrfErr) return csrfErr;

  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const accessToken = await getValidGoogleAccessToken(env, session);
  if (!accessToken) {
    return errorResponse('Google Photos session expired; please sign in again', 401);
  }

  let maxItemCount = 2000;
  try {
    const raw = await request.text();
    if (raw.trim().length > 0) {
      const parsed = CreateSessionSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        return errorResponse('maxItemCount must be an integer between 1 and 2000', 422);
      }
      if (parsed.data?.maxItemCount) maxItemCount = parsed.data.maxItemCount;
    }
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }

  const googleRes = await fetch('https://photospicker.googleapis.com/v1/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      pickingConfig: { maxItemCount: String(maxItemCount) },
    }),
  });

  if (!googleRes.ok) {
    const detail = await googleRes.text();
    console.error('Google Photos Picker session create failed:', googleRes.status, detail);
    return errorResponse(
      `Google Photos Picker error (${googleRes.status}). Make sure Photos Picker API is enabled in Google Cloud.`,
      502,
    );
  }

  const data = (await googleRes.json()) as {
    id: string;
    pickerUri: string;
    pollingConfig?: { pollInterval?: string; timeoutIn?: string };
    expireTime?: string;
    mediaItemsSet?: boolean;
  };

  return jsonResponse({
    sessionId: data.id,
    pickerUri: data.pickerUri,
    pollingConfig: data.pollingConfig ?? null,
    expireTime: data.expireTime ?? null,
    mediaItemsSet: Boolean(data.mediaItemsSet),
  });
};
