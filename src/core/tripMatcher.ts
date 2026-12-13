import { haversineKm, isValidCoordinate } from './geo.ts';

export interface MatchableTrip {
  id: string;
  userId: string;
  placeName: string | null;
  lat: number | null;
  lng: number | null;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
}

export interface TripOverlapCandidate {
  myTripId: string;
  friendTripId: string;
  friendUserId: string;
  overlapDays: number;
  distanceKm: number | null;
  matchedBy: 'gps_and_date' | 'place_and_date';
}

export interface TripOverlapOptions {
  /** Allowed date padding in days (e.g., 2 means trips within 2 days of each other still match). Default: 2 */
  dateBufferDays?: number;
  /** Max distance in km between two trip pins to count as the same trip. Default: 60 */
  maxDistanceKm?: number;
}

const MS_PER_DAY = 86_400_000;
const DISTANCE_ROUNDING_SCALE = 10;

function parseDateDayMs(dateStr: string): number {
  return Date.parse(`${dateStr}T00:00:00Z`);
}

function normalizePlaceName(name: string | null): string {
  if (!name) return '';
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Finds trips between a user and a friend that overlap in time (within `dateBufferDays`)
 * and location (GPS distance <= `maxDistanceKm`, or matching place name when GPS is absent).
 */
export function findOverlappingFriendTrips(
  myTrips: readonly MatchableTrip[],
  friendTrips: readonly MatchableTrip[],
  options: TripOverlapOptions = {},
): TripOverlapCandidate[] {
  const dateBufferDays = options.dateBufferDays ?? 2;
  const maxDistanceKm = options.maxDistanceKm ?? 60;
  const bufferMs = dateBufferDays * MS_PER_DAY;
  const matches: TripOverlapCandidate[] = [];

  for (const mine of myTrips) {
    const myStart = parseDateDayMs(mine.startDate);
    const myEnd = parseDateDayMs(mine.endDate);
    if (!Number.isFinite(myStart) || !Number.isFinite(myEnd)) continue;

    for (const theirs of friendTrips) {
      if (mine.userId === theirs.userId) continue;

      const theirStart = parseDateDayMs(theirs.startDate);
      const theirEnd = parseDateDayMs(theirs.endDate);
      if (!Number.isFinite(theirStart) || !Number.isFinite(theirEnd)) continue;

      // Check date overlap with buffer.
      if (myStart > theirEnd + bufferMs || theirStart > myEnd + bufferMs) continue;

      const rawOverlapStart = Math.max(myStart, theirStart);
      const rawOverlapEnd = Math.min(myEnd, theirEnd);
      const overlapDays =
        rawOverlapEnd >= rawOverlapStart
          ? Math.floor((rawOverlapEnd - rawOverlapStart) / MS_PER_DAY) + 1
          : 0;

      if (
        mine.lat !== null &&
        mine.lng !== null &&
        theirs.lat !== null &&
        theirs.lng !== null &&
        isValidCoordinate(mine.lat, mine.lng) &&
        isValidCoordinate(theirs.lat, theirs.lng)
      ) {
        const dist = haversineKm(
          { lat: mine.lat, lng: mine.lng },
          { lat: theirs.lat, lng: theirs.lng },
        );
        if (dist <= maxDistanceKm) {
          matches.push({
            myTripId: mine.id,
            friendTripId: theirs.id,
            friendUserId: theirs.userId,
            overlapDays,
            distanceKm: Math.round(dist * DISTANCE_ROUNDING_SCALE) / DISTANCE_ROUNDING_SCALE,
            matchedBy: 'gps_and_date',
          });
        }
        continue;
      }

      // Fallback when one or both trips came from Google Photos Picker (no GPS): compare place names.
      const myPlace = normalizePlaceName(mine.placeName);
      const theirPlace = normalizePlaceName(theirs.placeName);
      if (myPlace.length > 0 && theirPlace.length > 0 && (myPlace === theirPlace || myPlace.includes(theirPlace) || theirPlace.includes(myPlace))) {
        matches.push({
          myTripId: mine.id,
          friendTripId: theirs.id,
          friendUserId: theirs.userId,
          overlapDays,
          distanceKm: null,
          matchedBy: 'place_and_date',
        });
      }
    }
  }

  return matches;
}

export interface ShareablePhoto {
  id: string;
  tripId: string;
  takenAtMs: number;
  people: string[];
}

export interface ShareProposalItem {
  photoId: string;
  tripId: string;
  takenAtMs: number;
  preselected: boolean;
  reason: 'person_detected' | 'manual_pick';
  matchedPeople: string[];
}

export interface TripShareProposal {
  tripId: string;
  friendUserId: string;
  items: ShareProposalItem[];
  preselectedCount: number;
  totalCount: number;
}

function normalizeAliases(aliases: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const a of aliases) {
    const clean = a.trim().toLowerCase();
    if (clean.length > 0) out.add(clean);
  }
  return out;
}

/**
 * Builds a consent-first sharing proposal for a trip.
 * Nothing is shared until the user confirms.
 * Photos containing either the user or the friend in face/people metadata are pre-selected;
 * all other photos start unselected so the user can pick individually or click Select All.
 */
export function buildTripShareProposal(
  tripId: string,
  friendUserId: string,
  photos: readonly ShareablePhoto[],
  myAliases: readonly string[],
  friendAliases: readonly string[],
): TripShareProposal {
  const targetNames = new Set([
    ...normalizeAliases(myAliases),
    ...normalizeAliases(friendAliases),
  ]);

  const sorted = [...photos].sort((a, b) => a.takenAtMs - b.takenAtMs);
  let preselectedCount = 0;

  const items: ShareProposalItem[] = sorted.map((photo) => {
    const matchedPeople = photo.people.filter((person) =>
      targetNames.has(person.trim().toLowerCase()),
    );
    const preselected = matchedPeople.length > 0;
    if (preselected) preselectedCount += 1;

    return {
      photoId: photo.id,
      tripId: photo.tripId,
      takenAtMs: photo.takenAtMs,
      preselected,
      reason: preselected ? 'person_detected' : 'manual_pick',
      matchedPeople,
    };
  });

  return {
    tripId,
    friendUserId,
    items,
    preselectedCount,
    totalCount: items.length,
  };
}

export const SHARE_SELECTION_ACTION_TYPES = {
  select_all: 'select_all',
  deselect_all: 'deselect_all',
  use_suggested: 'use_suggested',
  toggle_photo: 'toggle_photo',
  explicit: 'explicit',
} as const;

export type ShareSelectionAction =
  | { type: 'select_all' }
  | { type: 'deselect_all' }
  | { type: 'use_suggested' }
  | { type: 'toggle_photo'; photoId: string; currentSelectedIds: readonly string[] }
  | { type: 'explicit'; photoIds: readonly string[] };

/**
 * Resolves the user's explicit selection before committing shared photos.
 * Only photo IDs belonging to the proposal are ever allowed through.
 */
export function resolveShareSelection(
  proposal: TripShareProposal,
  action: ShareSelectionAction,
): string[] {
  const allowedIds = new Set(proposal.items.map((item) => item.photoId));

  switch (action.type) {
    case SHARE_SELECTION_ACTION_TYPES.select_all:
      return proposal.items.map((item) => item.photoId);
    case SHARE_SELECTION_ACTION_TYPES.deselect_all:
      return [];
    case SHARE_SELECTION_ACTION_TYPES.use_suggested:
      return proposal.items.filter((item) => item.preselected).map((item) => item.photoId);
    case SHARE_SELECTION_ACTION_TYPES.toggle_photo: {
      const next = new Set(action.currentSelectedIds.filter((id) => allowedIds.has(id)));
      if (allowedIds.has(action.photoId)) {
        if (next.has(action.photoId)) {
          next.delete(action.photoId);
        } else {
          next.add(action.photoId);
        }
      }
      return proposal.items
        .map((item) => item.photoId)
        .filter((id) => next.has(id));
    }
    case SHARE_SELECTION_ACTION_TYPES.explicit: {
      const wanted = new Set(action.photoIds);
      return proposal.items
        .map((item) => item.photoId)
        .filter((id) => wanted.has(id));
    }
  }
}
