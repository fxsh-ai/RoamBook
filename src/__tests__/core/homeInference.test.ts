import { describe, expect, it } from 'vitest';
import { haversineKm } from '../../core/geo.ts';
import { inferHomeBase, type HomeInferencePhoto } from '../../core/homeInference.ts';

const NYC = { lat: 40.7128, lng: -74.006 };
const PARIS = { lat: 48.8566, lng: 2.3522 };

function photo(isoDate: string, coord: { lat: number; lng: number } | null): HomeInferencePhoto {
  return {
    takenAtMs: Date.parse(isoDate),
    lat: coord?.lat ?? null,
    lng: coord?.lng ?? null,
  };
}

describe('inferHomeBase', () => {
  it('picks the ~25 km cell with the most distinct days rather than the highest single-day photo burst', () => {
    const photos: HomeInferencePhoto[] = [
      // 4 distinct days in NYC with 1 photo each
      photo('2025-01-05T10:00:00Z', { lat: 40.72, lng: -74.0 }),
      photo('2025-02-10T10:00:00Z', { lat: 40.73, lng: -73.99 }),
      photo('2025-03-14T10:00:00Z', { lat: 40.71, lng: -74.01 }),
      photo('2025-04-20T10:00:00Z', { lat: 40.74, lng: -73.98 }),
      // 12 photos in Paris across only 2 days
      ...Array.from({ length: 6 }, (_, i) =>
        photo(`2025-06-01T1${i}:00:00Z`, PARIS),
      ),
      ...Array.from({ length: 6 }, (_, i) =>
        photo(`2025-06-02T1${i}:00:00Z`, PARIS),
      ),
    ];

    const home = inferHomeBase(photos);
    expect(home).not.toBeNull();
    expect(home!.radiusKm).toBe(50);
    expect(haversineKm({ lat: home!.lat, lng: home!.lng }, NYC)).toBeLessThan(15);
  });

  it('ignores unlocated and (0, 0) sentinel photos and returns null when none are valid', () => {
    expect(
      inferHomeBase([
        photo('2025-01-01T10:00:00Z', null),
        photo('2025-01-02T10:00:00Z', { lat: 0, lng: 0 }),
        photo('2025-01-03T10:00:00Z', { lat: 999, lng: 999 }),
      ]),
    ).toBeNull();
  });

  it('breaks distinct-day ties by higher photo count', () => {
    const home = inferHomeBase([
      photo('2025-01-01T10:00:00Z', NYC),
      photo('2025-01-02T10:00:00Z', NYC),
      photo('2025-02-01T10:00:00Z', PARIS),
      photo('2025-02-01T11:00:00Z', PARIS),
      photo('2025-02-02T10:00:00Z', PARIS),
    ]);

    expect(home).not.toBeNull();
    expect(haversineKm({ lat: home!.lat, lng: home!.lng }, PARIS)).toBeLessThan(5);
  });
});
