import { computeCentroid, isValidCoordinate, type HomeBase, type LatLng } from './geo.ts';
import { toUtcDateString } from './tripClusterer.ts';

export interface HomeInferencePhoto {
  takenAtMs: number;
  lat: number | null;
  lng: number | null;
}

export interface HomeInferenceOptions {
  /** Approximate grid cell width/height in km. Default: 25 */
  cellSizeKm?: number;
  /** Radius (km) assigned to the inferred home base. Default: 50 */
  radiusKm?: number;
}

const DEFAULT_CELL_SIZE_KM = 25;
const DEFAULT_HOME_RADIUS_KM = 50;
const KM_PER_LAT_DEG = 111.32;
const HALF_CIRCLE_DEGREES = 180;
const DEG_TO_RAD = Math.PI / HALF_CIRCLE_DEGREES;
const MIN_COS_LAT = 0.01;
const HALF_CELL_OFFSET = 0.5;

interface GridCell {
  key: string;
  distinctDays: Set<string>;
  points: LatLng[];
}

function cellKeyForPoint(lat: number, lng: number, cellSizeKm: number): string {
  const latStep = cellSizeKm / KM_PER_LAT_DEG;
  const latBucket = Math.floor(lat / latStep);
  const bucketCenterLat = (latBucket + HALF_CELL_OFFSET) * latStep;
  const cosLat = Math.max(MIN_COS_LAT, Math.cos(bucketCenterLat * DEG_TO_RAD));
  const lngStep = cellSizeKm / (KM_PER_LAT_DEG * cosLat);
  const lngBucket = Math.floor(lng / lngStep);
  return `${latBucket}:${lngBucket}`;
}

/**
 * Infers a user's home base from scanned photos by finding the ~25 km grid cell
 * with the most distinct calendar days (tie-breaking by photo count, then cell key).
 * Returns null if no photos carry valid coordinates and timestamps.
 */
export function inferHomeBase(
  photos: readonly HomeInferencePhoto[],
  options: HomeInferenceOptions = {},
): HomeBase | null {
  const cellSizeKm = options.cellSizeKm ?? DEFAULT_CELL_SIZE_KM;
  const radiusKm = options.radiusKm ?? DEFAULT_HOME_RADIUS_KM;

  const cells = new Map<string, GridCell>();
  for (const photo of photos) {
    if (
      photo.lat === null ||
      photo.lng === null ||
      !isValidCoordinate(photo.lat, photo.lng) ||
      !Number.isFinite(photo.takenAtMs)
    ) {
      continue;
    }

    const key = cellKeyForPoint(photo.lat, photo.lng, cellSizeKm);
    const dayKey = toUtcDateString(photo.takenAtMs);
    let cell = cells.get(key);
    if (!cell) {
      cell = { key, distinctDays: new Set(), points: [] };
      cells.set(key, cell);
    }
    cell.distinctDays.add(dayKey);
    cell.points.push({ lat: photo.lat, lng: photo.lng });
  }

  let best: GridCell | null = null;
  for (const cell of cells.values()) {
    if (
      !best ||
      cell.distinctDays.size > best.distinctDays.size ||
      (cell.distinctDays.size === best.distinctDays.size &&
        (cell.points.length > best.points.length ||
          (cell.points.length === best.points.length && cell.key < best.key)))
    ) {
      best = cell;
    }
  }

  if (!best) return null;

  const centroid = computeCentroid(best.points);
  return {
    id: 'inferred-home',
    label: 'Home',
    lat: centroid.lat,
    lng: centroid.lng,
    radiusKm,
  };
}
