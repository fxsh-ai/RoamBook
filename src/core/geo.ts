export interface LatLng {
  lat: number;
  lng: number;
}

export interface HomeBase extends LatLng {
  id: string;
  label: string;
  radiusKm: number;
}

const EARTH_RADIUS_KM = 6371;
const HALF_CIRCLE_DEGREES = 180;
const DEG_TO_RAD = Math.PI / HALF_CIRCLE_DEGREES;

/**
 * Rejects NaN, out-of-bounds values, and the (0, 0) sentinel that Google Takeout
 * writes when a photo has no recorded GPS coordinates.
 */
export function isValidCoordinate(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  return !(Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6);
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLng = (b.lng - a.lng) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;

  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);
  const h =
    sinHalfLat * sinHalfLat +
    Math.cos(lat1) * Math.cos(lat2) * sinHalfLng * sinHalfLng;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function computeCentroid(points: readonly LatLng[]): LatLng {
  if (points.length === 0) {
    throw new Error('Cannot compute centroid of an empty point list');
  }
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    const latRad = p.lat * DEG_TO_RAD;
    const lngRad = p.lng * DEG_TO_RAD;
    const cosLat = Math.cos(latRad);
    x += cosLat * Math.cos(lngRad);
    y += cosLat * Math.sin(lngRad);
    z += Math.sin(latRad);
  }
  const n = points.length;
  x /= n;
  y /= n;
  z /= n;
  const lng = Math.atan2(y, x) / DEG_TO_RAD;
  const hyp = Math.sqrt(x * x + y * y);
  const lat = Math.atan2(z, hyp) / DEG_TO_RAD;
  return { lat, lng };
}

export function isWithinAnyHomeBase(
  point: LatLng,
  homeBases: readonly HomeBase[],
): boolean {
  return homeBases.some((home) => haversineKm(point, home) <= home.radiusKm);
}
