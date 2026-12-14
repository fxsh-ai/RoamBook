/**
 * Typed client for Roambook's Cloudflare Pages Functions API.
 * All screens read real user data from these calls; nothing falls back to demo fixtures.
 */
import type { HomeBase } from '../core/geo';
import { compressPhotoForUpload } from '../core/imageCompressor';
import type { DetectedTrip } from '../core/tripClusterer';
import { TRIP_STATUS, type Friend, type Photo, type Trip } from '../domain/trips';
import type { TakeoutScanReport } from '../workbench/takeoutScanner';

const MS_PER_DAY = 86_400_000;
const MS_PER_SECOND = 1000;
const DEFAULT_POLL_MS = 3000;
const MIN_POLL_MS = 2000;
const MAX_POLL_MS = 15_000;
const DEFAULT_PHOTO_DIM = 1200;
const UPLOAD_MAX_DIM = 1600;
const UPLOAD_QUALITY = 0.82;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  homeBases: HomeBase[];
  personAliases: string[];
  hasGooglePickerAccess: boolean;
}

export interface AuthState {
  authenticated: boolean;
  googleOAuthConfigured: boolean;
  user: AuthUser | null;
  apiAvailable: boolean;
}

export interface ApiPhotoRow {
  id: string;
  trip_id?: string;
  file_name: string;
  taken_at_ms: number;
  lat: number | null;
  lng: number | null;
  width: number | null;
  height: number | null;
}

export interface ApiTripRow {
  id: string;
  title: string;
  place_name: string | null;
  country: string | null;
  lat: number | null;
  lng: number | null;
  start_date: string;
  end_date: string;
  status: string;
  source: string;
  photo_count?: number;
  photos?: ApiPhotoRow[];
  friends?: Friend[];
}

export interface PickerSession {
  sessionId: string;
  pickerUri: string;
  pollIntervalMs: number;
  expireTime: string | null;
}

export interface PickerItem {
  id: string;
  createTime: string | null;
  type: string;
  filename: string;
  mimeType: string;
  width: number | null;
  height: number | null;
}

export interface PickerPollResult {
  sessionId: string;
  mediaItemsSet: boolean;
  items: PickerItem[];
}

export interface ImportPickerPayload {
  title: string;
  placeName: string;
  country?: string | null;
  lat?: number | null;
  lng?: number | null;
  existingTripId?: string;
}

export interface ImportPickerResult {
  tripId: string;
  importedCount: number;
  skippedDuplicateCount: number;
  failedCount: number;
}

export interface PlaceSuggestion {
  label: string;
  placeName: string;
  country: string;
  lat: number;
  lng: number;
}

export interface FriendRecord {
  friendshipId: string;
  status: 'pending' | 'accepted' | 'declined';
  direction: 'incoming' | 'outgoing';
  friendUserId: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  aliasInMyPhotos: string | null;
}

export interface PendingMatchRecord {
  matchId: string;
  friendUserId: string;
  friendName: string;
  overlapDays: number;
  distanceKm: number | null;
  matchedBy: string;
  myTrip: {
    id: string;
    title: string;
    placeName: string | null;
    startDate: string;
    endDate: string;
  };
  friendTrip: {
    title: string;
    startDate: string;
    endDate: string;
  };
  shareProposal: {
    totalTripPhotos: number;
    withFriendIds: string[];
    soloIds: string[];
    otherPeopleIds: string[];
  };
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function readApiJson<T>(res: Response): Promise<T> {
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(res.ok ? 'Unexpected non-JSON response' : `Request failed (${res.status})`, res.status);
  }
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  }
  return data;
}

export function parsePollIntervalMs(raw: string | undefined): number {
  if (!raw) return DEFAULT_POLL_MS;
  const match = /^(\d+(?:\.\d+)?)s$/i.exec(raw.trim());
  if (!match?.[1]) return DEFAULT_POLL_MS;
  const ms = Math.round(Number(match[1]) * MS_PER_SECOND);
  if (!Number.isFinite(ms)) return DEFAULT_POLL_MS;
  return Math.max(MIN_POLL_MS, Math.min(MAX_POLL_MS, ms));
}

function dayIndexForPhoto(startDate: string, takenAtMs: number): number {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(takenAtMs)) return 0;
  return Math.max(0, Math.floor((takenAtMs - startMs) / MS_PER_DAY));
}

export function mapApiTripToDomain(row: ApiTripRow): Trip {
  const place = (row.place_name ?? row.title).trim() || row.title;
  const photos: Photo[] = (row.photos ?? []).map((photo) => ({
    id: photo.id,
    src: `/api/photos/${encodeURIComponent(photo.id)}/image`,
    width: photo.width ?? DEFAULT_PHOTO_DIM,
    height: photo.height ?? DEFAULT_PHOTO_DIM,
    color: 'var(--color-surface-sunken)',
    alt: photo.file_name || `${row.title} photo`,
    day: dayIndexForPhoto(row.start_date, photo.taken_at_ms),
  }));

  return {
    id: row.id,
    title: row.title,
    place,
    country: (row.country ?? '').trim(),
    lat: row.lat,
    lng: row.lng,
    start: row.start_date,
    end: row.end_date,
    status: row.status === TRIP_STATUS.maybe ? TRIP_STATUS.maybe : TRIP_STATUS.confirmed,
    photos,
    friends: row.friends ?? [],
  };
}

export async function fetchAuthState(): Promise<AuthState> {
  const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
  const data = await readApiJson<{
    authenticated?: boolean;
    googleOAuthConfigured?: boolean;
    user?: AuthUser | null;
  }>(res);
  return {
    authenticated: Boolean(data.authenticated && data.user),
    googleOAuthConfigured: data.googleOAuthConfigured ?? true,
    user: data.user ?? null,
    apiAvailable: true,
  };
}

export async function logout(): Promise<void> {
  const res = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  await readApiJson<{ ok: boolean }>(res);
}

export async function fetchTrips(): Promise<Trip[]> {
  const res = await fetch('/api/trips', { credentials: 'same-origin' });
  const data = await readApiJson<{ trips: ApiTripRow[] }>(res);
  return data.trips.map(mapApiTripToDomain);
}

export async function updateTrip(
  tripId: string,
  patch: {
    title?: string;
    placeName?: string | null;
    country?: string | null;
    lat?: number | null;
    lng?: number | null;
    status?: 'confirmed' | 'maybe' | 'dismissed';
  },
): Promise<{ id: string; status: string; promotedSiblingIds: string[] }> {
  const res = await fetch(`/api/trips/${encodeURIComponent(tripId)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return readApiJson(res);
}

export async function createPickerSession(maxItemCount = 2000): Promise<PickerSession> {
  const res = await fetch('/api/picker/sessions', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ maxItemCount }),
  });
  const data = await readApiJson<{
    sessionId: string;
    pickerUri: string;
    pollingConfig?: { pollInterval?: string } | null;
    expireTime?: string | null;
  }>(res);
  return {
    sessionId: data.sessionId,
    pickerUri: data.pickerUri,
    pollIntervalMs: parsePollIntervalMs(data.pollingConfig?.pollInterval),
    expireTime: data.expireTime ?? null,
  };
}

export async function pollPickerSession(sessionId: string): Promise<PickerPollResult> {
  const res = await fetch(`/api/picker/sessions/${encodeURIComponent(sessionId)}`, {
    credentials: 'same-origin',
  });
  const data = await readApiJson<{
    sessionId: string;
    mediaItemsSet: boolean;
    items: PickerItem[];
  }>(res);
  return {
    sessionId: data.sessionId,
    mediaItemsSet: Boolean(data.mediaItemsSet),
    items: data.items ?? [],
  };
}

export async function importPickerSession(
  sessionId: string,
  payload: ImportPickerPayload,
): Promise<ImportPickerResult> {
  const res = await fetch(`/api/picker/sessions/${encodeURIComponent(sessionId)}/import`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readApiJson(res);
}

export async function searchPlaces(query: string, signal?: AbortSignal): Promise<PlaceSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const res = await fetch(`/api/places/search?q=${encodeURIComponent(trimmed)}`, {
    credentials: 'same-origin',
    signal,
  });
  const data = await readApiJson<{ places: PlaceSuggestion[] }>(res);
  return data.places ?? [];
}

export async function fetchFriends(): Promise<FriendRecord[]> {
  const res = await fetch('/api/friends', { credentials: 'same-origin' });
  const data = await readApiJson<{ friends: FriendRecord[] }>(res);
  return data.friends ?? [];
}

export async function addFriend(email: string): Promise<void> {
  const res = await fetch('/api/friends', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  await readApiJson(res);
}

export async function respondToFriendRequest(
  friendshipId: string,
  action: 'accept' | 'decline',
): Promise<void> {
  const res = await fetch(`/api/friends/${encodeURIComponent(friendshipId)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
  });
  await readApiJson(res);
}

export async function fetchMatches(): Promise<PendingMatchRecord[]> {
  const res = await fetch('/api/matches', { credentials: 'same-origin' });
  const data = await readApiJson<{ matches: PendingMatchRecord[] }>(res);
  return data.matches ?? [];
}

export async function respondToMatch(
  matchId: string,
  decision: 'accept' | 'decline',
  selectedPhotoIds: string[] = [],
): Promise<void> {
  const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/respond`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision, selectedPhotoIds }),
  });
  await readApiJson(res);
}

export async function saveHomeBases(homeBases: HomeBase[]): Promise<void> {
  const res = await fetch('/api/profile/home', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ homeBases }),
  });
  await readApiJson(res);
}

export async function saveDetectedTakeoutTrip(
  trip: DetectedTrip,
  report: TakeoutScanReport,
  meta: { title: string; placeName: string; country?: string },
  onProgress?: (done: number, total: number) => void,
): Promise<{ tripId: string; uploaded: number }> {
  const createRes = await fetch('/api/trips', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: meta.title,
      placeName: meta.placeName,
      country: meta.country ?? null,
      lat: trip.centroid.lat,
      lng: trip.centroid.lng,
      startDate: trip.startDate,
      endDate: trip.endDate,
      status: trip.status,
      promotedFromKnownPlace: trip.promotedFromKnownPlace,
      source: 'takeout',
    }),
  });
  const { id: tripId } = await readApiJson<{ id: string }>(createRes);

  let uploaded = 0;
  for (let i = 0; i < trip.photos.length; i += 1) {
    const p = trip.photos[i];
    if (!p) continue;
    const source = report.sourcesById.get(p.id);
    if (!source) continue;
    const rawBlob = await source.readBlob();
    const compressed = await compressPhotoForUpload(rawBlob, UPLOAD_MAX_DIM, UPLOAD_QUALITY);
    const form = new FormData();
    form.append('file', compressed.blob, `${p.fileName}.webp`);
    form.append(
      'metadata',
      JSON.stringify({
        externalId: p.id,
        fileName: p.fileName,
        source: 'takeout',
        takenAtMs: p.takenAtMs,
        lat: p.lat,
        lng: p.lng,
        people: p.people,
        width: compressed.width,
        height: compressed.height,
      }),
    );
    const upRes = await fetch(`/api/trips/${encodeURIComponent(tripId)}/photos`, {
      method: 'POST',
      credentials: 'same-origin',
      body: form,
    });
    if (upRes.ok) uploaded += 1;
    onProgress?.(i + 1, trip.photos.length);
  }

  return { tripId, uploaded };
}
