import { clamp } from '../gestures/gestureMath';

/** Screen-space grouping of trip pins: pins closer than the pin size merge into one stack, so photos never overlap. */

export interface ScreenPoint {
  id: string;
  x: number;
  y: number;
  /** On the far side of the globe. Projection still gives it a screen spot, so it must not merge with what faces the camera. */
  farSide?: boolean;
}

export interface PinGroup {
  /** Member ids in input order; the first is the group's lead (cover) pin. */
  ids: string[];
  x: number;
  y: number;
}

/**
 * Greedy merge: each point joins the first group whose center is within `radius` px, else starts one.
 * Input order sets priority, so pass the newest trips first to keep them as the visible covers.
 */
export function groupPins(points: readonly ScreenPoint[], radius: number): PinGroup[] {
  const groups: PinGroup[] = [];
  const merging: PinGroup[] = [];
  for (const point of points) {
    if (point.farSide) {
      groups.push({ ids: [point.id], x: point.x, y: point.y });
      continue;
    }
    const near = merging.find((g) => Math.hypot(g.x - point.x, g.y - point.y) < radius);
    if (near) {
      near.ids.push(point.id);
      continue;
    }
    const group = { ids: [point.id], x: point.x, y: point.y };
    groups.push(group);
    merging.push(group);
  }
  return groups;
}

/** Stable key for a grouping, so React state only changes when membership does. */
export function groupingKey(groups: readonly PinGroup[]): string {
  return groups.map((g) => g.ids.join('+')).join('|');
}

const QUARTER_TURN = Math.PI / 2;
const DEGREES_PER_HALF_TURN = 180;
const toRadians = (degrees: number) => (degrees * Math.PI) / DEGREES_PER_HALF_TURN;

/** True when `point` lies more than a quarter turn of the globe from `center`, so the globe hides it. */
export function isFarSide(center: { lng: number; lat: number }, point: { lng: number; lat: number }): boolean {
  const [lat1, lat2] = [toRadians(center.lat), toRadians(point.lat)];
  const cosAngle = Math.sin(lat1) * Math.sin(lat2) + Math.cos(lat1) * Math.cos(lat2) * Math.cos(toRadians(point.lng - center.lng));
  return Math.acos(clamp(cosAngle, -1, 1)) > QUARTER_TURN;
}
