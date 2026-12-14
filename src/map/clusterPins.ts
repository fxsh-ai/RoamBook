/** Screen-space grouping of trip pins: pins closer than the pin size merge into one stack, so photos never overlap. */

export interface ScreenPoint {
  id: string;
  x: number;
  y: number;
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
  for (const point of points) {
    const near = groups.find((g) => Math.hypot(g.x - point.x, g.y - point.y) < radius);
    if (near) {
      near.ids.push(point.id);
      continue;
    }
    groups.push({ ids: [point.id], x: point.x, y: point.y });
  }
  return groups;
}

/** Stable key for a grouping, so React state only changes when membership does. */
export function groupingKey(groups: readonly PinGroup[]): string {
  return groups.map((g) => g.ids.join('+')).join('|');
}
