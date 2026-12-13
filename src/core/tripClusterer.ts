import {
  computeCentroid,
  haversineKm,
  isValidCoordinate,
  isWithinAnyHomeBase,
  type HomeBase,
  type LatLng,
} from './geo.ts';

export interface PhotoCandidateInput {
  id: string;
  fileName: string;
  takenAtMs: number;
  lat: number | null;
  lng: number | null;
  people: string[];
}

export type DetectedTripStatus = 'confirmed' | 'maybe';

export const DETECTED_TRIP_STATUS = {
  confirmed: 'confirmed',
  maybe: 'maybe',
} as const satisfies Record<DetectedTripStatus, DetectedTripStatus>;

export interface DetectedTrip {
  tempId: string;
  status: DetectedTripStatus;
  promotedFromKnownPlace: boolean;
  startDate: string; // YYYY-MM-DD (UTC)
  endDate: string; // YYYY-MM-DD (UTC)
  distinctDays: number;
  centroid: LatLng;
  photos: PhotoCandidateInput[];
  peopleSummary: string[];
}

export interface TripClusteringOptions {
  /** Max calendar-day gap between consecutive photos in the same trip. Default: 3 */
  maxGapDays?: number;
  /** Max distance (km) from current trip centroid before splitting into a new trip pin. Default: 120 */
  maxJumpKm?: number;
  /** Distance (km) within which two visits count as the same destination for 1-day auto-promotion. Default: 50 */
  samePlaceRadiusKm?: number;
  /** Places already confirmed as multi-day trips from previous imports. */
  knownTripPlaces?: readonly LatLng[];
}

export interface TripClusteringResult {
  confirmedTrips: DetectedTrip[];
  maybeTrips: DetectedTrip[];
  skippedHomeCount: number;
  unlocatedPhotos: PhotoCandidateInput[];
}

const MS_PER_DAY = 86_400_000;

export function toUtcDateString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

interface WorkingCluster {
  photos: PhotoCandidateInput[];
  points: LatLng[];
  centroid: LatLng;
  distinctDayKeys: Set<string>;
  lastTakenAtMs: number;
}

function summarizePeople(photos: readonly PhotoCandidateInput[]): string[] {
  const counts = new Map<string, { display: string; count: number }>();
  for (const photo of photos) {
    for (const person of photo.people) {
      const clean = person.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { display: clean, count: 1 });
      }
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
    .map((entry) => entry.display);
}

/**
 * Filters out photos inside any home base, clusters away-from-home photos into trips,
 * and enforces the duration + repeat-destination rules:
 * - Spans >1 distinct day => confirmed trip.
 * - Spans 1 day => "maybe" trip for quick user review, UNLESS the user has ever spent >1 day
 *   (or already has a confirmed trip) within `samePlaceRadiusKm`, in which case it auto-promotes
 *   to a confirmed trip.
 */
export function clusterPhotosIntoTrips(
  photos: readonly PhotoCandidateInput[],
  homeBases: readonly HomeBase[],
  options: TripClusteringOptions = {},
): TripClusteringResult {
  const maxGapDays = options.maxGapDays ?? 3;
  const maxJumpKm = options.maxJumpKm ?? 120;
  const samePlaceRadiusKm = options.samePlaceRadiusKm ?? 50;
  const knownTripPlaces = options.knownTripPlaces ?? [];

  let skippedHomeCount = 0;
  const unlocatedPhotos: PhotoCandidateInput[] = [];
  const awayLocated: Array<PhotoCandidateInput & { lat: number; lng: number }> = [];

  for (const photo of photos) {
    if (
      photo.lat === null ||
      photo.lng === null ||
      !isValidCoordinate(photo.lat, photo.lng)
    ) {
      unlocatedPhotos.push(photo);
      continue;
    }

    const coord: LatLng = { lat: photo.lat, lng: photo.lng };
    if (isWithinAnyHomeBase(coord, homeBases)) {
      skippedHomeCount += 1;
      continue;
    }

    awayLocated.push({ ...photo, lat: photo.lat, lng: photo.lng });
  }

  awayLocated.sort((a, b) => a.takenAtMs - b.takenAtMs);

  const clusters: WorkingCluster[] = [];
  const maxGapMs = maxGapDays * MS_PER_DAY;

  for (const photo of awayLocated) {
    const point: LatLng = { lat: photo.lat, lng: photo.lng };
    const dayKey = toUtcDateString(photo.takenAtMs);
    const current = clusters[clusters.length - 1];

    if (
      current &&
      photo.takenAtMs - current.lastTakenAtMs <= maxGapMs &&
      haversineKm(point, current.centroid) <= maxJumpKm
    ) {
      current.photos.push(photo);
      current.points.push(point);
      current.centroid = computeCentroid(current.points);
      current.distinctDayKeys.add(dayKey);
      current.lastTakenAtMs = photo.takenAtMs;
    } else {
      clusters.push({
        photos: [photo],
        points: [point],
        centroid: point,
        distinctDayKeys: new Set([dayKey]),
        lastTakenAtMs: photo.takenAtMs,
      });
    }
  }

  // Pass 1: collect all places where the user spent more than one day (plus previously confirmed places).
  const multiDayPlaces: LatLng[] = [...knownTripPlaces];
  for (const cluster of clusters) {
    if (cluster.distinctDayKeys.size > 1) {
      multiDayPlaces.push(cluster.centroid);
    }
  }

  // Pass 2: classify each cluster and auto-promote 1-day revisits to known/multi-day destinations.
  const confirmedTrips: DetectedTrip[] = [];
  const maybeTrips: DetectedTrip[] = [];

  clusters.forEach((cluster, index) => {
    const sortedDays = [...cluster.distinctDayKeys].sort();
    const startDate = sortedDays[0];
    const endDate = sortedDays[sortedDays.length - 1];
    if (startDate === undefined || endDate === undefined) {
      throw new Error('Cluster unexpectedly has no distinct days');
    }
    const distinctDays = sortedDays.length;

    const isMultiDay = distinctDays > 1;
    const promotedFromKnownPlace =
      !isMultiDay &&
      multiDayPlaces.some((place) => haversineKm(cluster.centroid, place) <= samePlaceRadiusKm);

    const status: DetectedTripStatus =
      isMultiDay || promotedFromKnownPlace
        ? DETECTED_TRIP_STATUS.confirmed
        : DETECTED_TRIP_STATUS.maybe;

    const trip: DetectedTrip = {
      tempId: `trip-${index + 1}-${startDate}`,
      status,
      promotedFromKnownPlace,
      startDate,
      endDate,
      distinctDays,
      centroid: cluster.centroid,
      photos: cluster.photos,
      peopleSummary: summarizePeople(cluster.photos),
    };

    if (status === DETECTED_TRIP_STATUS.confirmed) {
      confirmedTrips.push(trip);
    } else {
      maybeTrips.push(trip);
    }
  });

  // Sort newest first so recent trips appear at the top.
  const newestFirst = (a: DetectedTrip, b: DetectedTrip) =>
    b.startDate.localeCompare(a.startDate);
  confirmedTrips.sort(newestFirst);
  maybeTrips.sort(newestFirst);

  return {
    confirmedTrips,
    maybeTrips,
    skippedHomeCount,
    unlocatedPhotos,
  };
}
