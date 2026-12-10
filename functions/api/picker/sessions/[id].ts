import { getSession, getValidGoogleAccessToken } from '../../_lib/auth.ts';
import type { AppContext } from '../../_lib/env.ts';
import { errorResponse, jsonResponse } from '../../_lib/http.ts';

export interface PickerMediaItem {
  id: string;
  createTime?: string;
  type?: string;
  mediaFile?: {
    baseUrl?: string;
    mimeType?: string;
    filename?: string;
    mediaFileMetadata?: {
      width?: number;
      height?: number;
      cameraMake?: string;
      cameraModel?: string;
      photoMetadata?: Record<string, unknown>;
    };
  };
}

export async function listAllPickedItems(
  sessionId: string,
  accessToken: string,
): Promise<PickerMediaItem[]> {
  const items: PickerMediaItem[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 25; page++) {
    const url = new URL('https://photospicker.googleapis.com/v1/mediaItems');
    url.searchParams.set('sessionId', sessionId);
    url.searchParams.set('pageSize', '100');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      throw new Error(`Failed to list picked items (${res.status})`);
    }
    const payload = (await res.json()) as {
      mediaItems?: PickerMediaItem[];
      nextPageToken?: string;
    };
    if (payload.mediaItems) items.push(...payload.mediaItems);
    if (!payload.nextPageToken) break;
    pageToken = payload.nextPageToken;
  }

  return items;
}

export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
  params,
}) => {
  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const sessionId = String(params.id ?? '').trim();
  if (!sessionId || !/^[a-zA-Z0-9._-]+$/.test(sessionId)) {
    return errorResponse('Invalid picker session ID', 400);
  }

  const accessToken = await getValidGoogleAccessToken(env, session);
  if (!accessToken) {
    return errorResponse('Google Photos session expired; please sign in again', 401);
  }

  const statusRes = await fetch(
    `https://photospicker.googleapis.com/v1/sessions/${encodeURIComponent(sessionId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  if (!statusRes.ok) {
    return errorResponse(`Could not read picker session (${statusRes.status})`, 502);
  }

  const statusData = (await statusRes.json()) as {
    id: string;
    mediaItemsSet?: boolean;
    expireTime?: string;
    pollingConfig?: { pollInterval?: string; timeoutIn?: string };
  };

  if (!statusData.mediaItemsSet) {
    return jsonResponse({
      sessionId: statusData.id,
      mediaItemsSet: false,
      expireTime: statusData.expireTime ?? null,
      pollingConfig: statusData.pollingConfig ?? null,
      items: [],
    });
  }

  const rawItems = await listAllPickedItems(sessionId, accessToken);
  const sanitized = rawItems.map((item) => ({
    id: item.id,
    createTime: item.createTime ?? null,
    type: item.type ?? 'PHOTO',
    filename: item.mediaFile?.filename ?? `${item.id}.jpg`,
    mimeType: item.mediaFile?.mimeType ?? 'image/jpeg',
    width: item.mediaFile?.mediaFileMetadata?.width ?? null,
    height: item.mediaFile?.mediaFileMetadata?.height ?? null,
    cameraMake: item.mediaFile?.mediaFileMetadata?.cameraMake ?? null,
    cameraModel: item.mediaFile?.mediaFileMetadata?.cameraModel ?? null,
    hasBaseUrl: Boolean(item.mediaFile?.baseUrl),
  }));

  return jsonResponse({
    sessionId: statusData.id,
    mediaItemsSet: true,
    expireTime: statusData.expireTime ?? null,
    count: sanitized.length,
    items: sanitized,
  });
};
