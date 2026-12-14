/**
 * Typed client for Roambook's Cloudflare Pages Functions API.
 * All screens read real user data from these calls; nothing falls back to demo fixtures.
 */
import type { HomeBase } from '../core/geo';
import { compressPhotoForUpload } from '../core/imageCompressor';
import type { TakeoutScanReport } from '../core/takeoutScanner';
import type { DetectedTrip, PhotoCandidateInput } from '../core/tripClusterer';
import { TRIP_STATUS, type Friend, type Photo, type Trip } from '../domain/trips';

const MS_PER_DAY = 86_400_000;
const MS_PER_SECOND = 1000;
const DEFAULT_POLL_MS = 3000;
const MIN_POLL_MS = 2000;
const MAX_POLL_MS = 15_000;
const DEFAULT_PHOTO_DIM = 1200;
const UPLOAD_MAX_DIM = 1600;
const UPLOAD_QUALITY = 0.82;
const UPLOAD_CONCURRENCY = 4;
const KNOWN_IDS_BATCH_SIZE = 500;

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
  existingTripId?: string;
}

export interface ImportPickerResult {
  tripIds: string[];
  importedCount: number;
  skippedDuplicateCount: number;
  unmatchedCount: number;
  failedCount: number;
}

export interface ReversePlace {
  title: string;
  placeName: string;
  country: string;
  lat: number;
  lng: number;
}

export const TAKEOUT_IMPORT_PHASE = {
  checkingKnown: 'checkingKnown',
  namingTrips: 'namingTrips',
  savingTrips: 'savingTrips',
  uploadingPhotos: 'uploadingPhotos',
} as const;

export type TakeoutImportPhase =
  (typeof TAKEOUT_IMPORT_PHASE)[keyof typeof TAKEOUT_IMPORT_PHASE];

export interface TakeoutImportProgress {
  phase: TakeoutImportPhase;
  done: number;
  total: number;
}

export interface TakeoutImportFailure {
  scope: 'trip' | 'photo';
  id: string;
  reason: string;
}

export interface TakeoutImportResult {
  tripsCreated: number;
  tripsMerged: number;
  photosUploaded: number;
  photosSkipped: number;
  failedTrips: number;
  failedPhotos: number;
  errors: TakeoutImportFailure[];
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
  payload: ImportPickerPayload = {},
): Promise<ImportPickerResult> {
  const res = await fetch(`/api/picker/sessions/${encodeURIComponent(sessionId)}/import`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readApiJson(res);
}

export async function reverseGeocode(
  lat: number,
  lng: number,
  signal?: AbortSignal,
): Promise<ReversePlace> {
  const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
  const res = await fetch(`/api/places/reverse?${params.toString()}`, {
    credentials: 'same-origin',
    signal,
  });
  return readApiJson<ReversePlace>(res);
}

export async function fetchKnownPhotoIds(
  source: 'takeout' | 'picker' | 'upload',
  externalIds: readonly string[],
): Promise<Set<string>> {
  const uniqueIds = [...new Set(externalIds)];
  const known = new Set<string>();
  for (let i = 0; i < uniqueIds.length; i += KNOWN_IDS_BATCH_SIZE) {
    const batch = uniqueIds.slice(i, i + KNOWN_IDS_BATCH_SIZE);
    const res = await fetch('/api/photos/known', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, externalIds: batch }),
    });
    const data = await readApiJson<{ knownIds: string[] }>(res);
    for (const id of data.knownIds) {
      known.add(id);
    }
  }
  return known;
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

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function importTakeout(
  report: TakeoutScanReport,
  onProgress?: (progress: TakeoutImportProgress) => void,
): Promise<TakeoutImportResult> {
  const allTrips: DetectedTrip[] = [
    ...report.clustering.confirmedTrips,
    ...report.clustering.maybeTrips,
  ];
  const errors: TakeoutImportFailure[] = [];

  if (allTrips.length === 0) {
    return {
      tripsCreated: 0,
      tripsMerged: 0,
      photosUploaded: 0,
      photosSkipped: 0,
      failedTrips: 0,
      failedPhotos: 0,
      errors,
    };
  }

  const allPhotoIds = [...new Set(allTrips.flatMap((trip) => trip.photos.map((p) => p.id)))];
  onProgress?.({
    phase: TAKEOUT_IMPORT_PHASE.checkingKnown,
    done: 0,
    total: allPhotoIds.length,
  });
  const knownIds = await fetchKnownPhotoIds('takeout', allPhotoIds);
  onProgress?.({
    phase: TAKEOUT_IMPORT_PHASE.checkingKnown,
    done: allPhotoIds.length,
    total: allPhotoIds.length,
  });

  let tripsCreated = 0;
  let tripsMerged = 0;
  let failedTrips = 0;
  const savedTrips: Array<{ tripId: string; trip: DetectedTrip }> = [];

  for (let i = 0; i < allTrips.length; i += 1) {
    const trip = allTrips[i];
    if (!trip) continue;
    onProgress?.({
      phase: TAKEOUT_IMPORT_PHASE.namingTrips,
      done: i,
      total: allTrips.length,
    });

    let place: ReversePlace;
    try {
      place = await reverseGeocode(trip.centroid.lat, trip.centroid.lng);
    } catch (err: unknown) {
      failedTrips += 1;
      errors.push({ scope: 'trip', id: trip.tempId, reason: describeError(err) });
      onProgress?.({
        phase: TAKEOUT_IMPORT_PHASE.savingTrips,
        done: i + 1,
        total: allTrips.length,
      });
      continue;
    }

    try {
      const createRes = await fetch('/api/trips', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: place.title,
          placeName: place.placeName,
          country: place.country || null,
          lat: trip.centroid.lat,
          lng: trip.centroid.lng,
          startDate: trip.startDate,
          endDate: trip.endDate,
          status: trip.status,
          promotedFromKnownPlace: trip.promotedFromKnownPlace,
          source: 'takeout',
        }),
      });
      const saved = await readApiJson<{ id: string; merged?: boolean }>(createRes);
      if (saved.merged) {
        tripsMerged += 1;
      } else {
        tripsCreated += 1;
      }
      savedTrips.push({ tripId: saved.id, trip });
    } catch (err: unknown) {
      failedTrips += 1;
      errors.push({ scope: 'trip', id: trip.tempId, reason: describeError(err) });
    }

    onProgress?.({
      phase: TAKEOUT_IMPORT_PHASE.savingTrips,
      done: i + 1,
      total: allTrips.length,
    });
  }

  let photosUploaded = 0;
  let photosSkipped = 0;
  let failedPhotos = 0;
  const uploadQueue: Array<{ tripId: string; photo: PhotoCandidateInput }> = [];

  for (const { tripId, trip } of savedTrips) {
    for (const photo of trip.photos) {
      if (knownIds.has(photo.id)) {
        photosSkipped += 1;
        continue;
      }
      uploadQueue.push({ tripId, photo });
    }
  }

  onProgress?.({
    phase: TAKEOUT_IMPORT_PHASE.uploadingPhotos,
    done: 0,
    total: uploadQueue.length,
  });

  let nextIndex = 0;
  let completed = 0;
  const workerCount = Math.min(UPLOAD_CONCURRENCY, uploadQueue.length);

  const runWorker = async () => {
    while (nextIndex < uploadQueue.length) {
      const task = uploadQueue[nextIndex];
      nextIndex += 1;
      if (!task) break;
      try {
        const source = report.sourcesById.get(task.photo.id);
        if (!source) {
          throw new Error(`Missing photo source for ${task.photo.fileName}`);
        }
        const rawBlob = await source.readBlob();
        const compressed = await compressPhotoForUpload(rawBlob, UPLOAD_MAX_DIM, UPLOAD_QUALITY);
        const ext = compressed.mimeType === 'image/webp' ? 'webp' : 'jpg';
        const form = new FormData();
        form.append('file', compressed.blob, `${task.photo.fileName}.${ext}`);
        form.append(
          'metadata',
          JSON.stringify({
            externalId: task.photo.id,
            fileName: task.photo.fileName,
            source: 'takeout',
            takenAtMs: task.photo.takenAtMs,
            lat: task.photo.lat,
            lng: task.photo.lng,
            people: task.photo.people,
            width: compressed.width,
            height: compressed.height,
          }),
        );
        const upRes = await fetch(`/api/trips/${encodeURIComponent(task.tripId)}/photos`, {
          method: 'POST',
          credentials: 'same-origin',
          body: form,
        });
        const uploaded = await readApiJson<{ id: string; duplicate?: boolean }>(upRes);
        if (uploaded.duplicate) {
          photosSkipped += 1;
        } else {
          photosUploaded += 1;
        }
      } catch (err: unknown) {
        failedPhotos += 1;
        errors.push({ scope: 'photo', id: task.photo.id, reason: describeError(err) });
      } finally {
        completed += 1;
        onProgress?.({
          phase: TAKEOUT_IMPORT_PHASE.uploadingPhotos,
          done: completed,
          total: uploadQueue.length,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return {
    tripsCreated,
    tripsMerged,
    photosUploaded,
    photosSkipped,
    failedTrips,
    failedPhotos,
    errors,
  };
}
