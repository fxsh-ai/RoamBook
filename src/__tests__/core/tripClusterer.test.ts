import { describe, expect, it } from 'vitest';
import type { HomeBase } from '../../core/geo.ts';
import {
  clusterPhotosIntoTrips,
  type PhotoCandidateInput,
} from '../../core/tripClusterer.ts';

const HOME_NYC: HomeBase = {
  id: 'home-1',
  label: 'New York',
  lat: 40.7128,
  lng: -74.006,
  radiusKm: 50,
};

const COORDS = {
  nyc: { lat: 40.73, lng: -73.99 },
  boston: { lat: 42.3601, lng: -71.0589 },
  miami: { lat: 25.7617, lng: -80.1918 },
  tokyo: { lat: 35.6762, lng: 139.6503 },
  kyoto: { lat: 35.0116, lng: 135.7681 },
};

function photo(
  id: string,
  isoDate: string,
  coord: { lat: number; lng: number } | null,
  people: string[] = [],
): PhotoCandidateInput {
  return {
    id,
    fileName: `${id}.jpg`,
    takenAtMs: Date.parse(isoDate),
    lat: coord?.lat ?? null,
    lng: coord?.lng ?? null,
    people,
  };
}

describe('clusterPhotosIntoTrips', () => {
  it('filters out home photos, separates unlocated photos, and confirms multi-day trips', () => {
    const result = clusterPhotosIntoTrips(
      [
        photo('home-1', '2025-05-01T10:00:00Z', COORDS.nyc),
        photo('home-2', '2025-05-02T12:00:00Z', COORDS.nyc),
        photo('no-gps', '2025-05-03T12:00:00Z', null),
        photo('miami-1', '2025-06-10T14:00:00Z', COORDS.miami, ['Jonah', 'Sam']),
        photo('miami-2', '2025-06-12T18:00:00Z', COORDS.miami, ['Sam']),
      ],
      [HOME_NYC],
    );

    expect(result.skippedHomeCount).toBe(2);
    expect(result.unlocatedPhotos).toHaveLength(1);
    expect(result.maybeTrips).toHaveLength(0);
    expect(result.confirmedTrips).toHaveLength(1);

    const trip = result.confirmedTrips[0]!;
    expect(trip.startDate).toBe('2025-06-10');
    expect(trip.endDate).toBe('2025-06-12');
    expect(trip.distinctDays).toBe(2);
    expect(trip.promotedFromKnownPlace).toBe(false);
    expect(trip.peopleSummary).toEqual(['Sam', 'Jonah']);
  });

  it('marks a one-day away visit as maybe when the place has never been a multi-day trip', () => {
    const result = clusterPhotosIntoTrips(
      [
        photo('bos-1', '2025-04-05T11:00:00Z', COORDS.boston),
        photo('bos-2', '2025-04-05T16:00:00Z', COORDS.boston),
      ],
      [HOME_NYC],
    );

    expect(result.confirmedTrips).toHaveLength(0);
    expect(result.maybeTrips).toHaveLength(1);
    expect(result.maybeTrips[0]!.distinctDays).toBe(1);
    expect(result.maybeTrips[0]!.status).toBe('maybe');
  });

  it('auto-promotes a one-day visit to confirmed if that same place had a multi-day trip before or later', () => {
    const result = clusterPhotosIntoTrips(
      [
        // Single-day trip to Miami in March
        photo('miami-short', '2025-03-01T15:00:00Z', COORDS.miami),
        // Multi-day trip to Miami in July
        photo('miami-long-1', '2025-07-10T10:00:00Z', COORDS.miami),
        photo('miami-long-2', '2025-07-13T10:00:00Z', COORDS.miami),
        // Unrelated single-day trip to Boston stays "maybe"
        photo('bos-short', '2025-08-01T12:00:00Z', COORDS.boston),
      ],
      [HOME_NYC],
    );

    expect(result.maybeTrips).toHaveLength(1);
    expect(result.maybeTrips[0]!.photos[0]!.id).toBe('bos-short');

    expect(result.confirmedTrips).toHaveLength(2);
    const marchMiami = result.confirmedTrips.find((t) => t.startDate === '2025-03-01')!;
    expect(marchMiami.status).toBe('confirmed');
    expect(marchMiami.promotedFromKnownPlace).toBe(true);
  });

  it('auto-promotes a one-day visit using knownTripPlaces from earlier imports', () => {
    const result = clusterPhotosIntoTrips(
      [photo('miami-daytrip', '2026-01-15T12:00:00Z', COORDS.miami)],
      [HOME_NYC],
      { knownTripPlaces: [COORDS.miami] },
    );

    expect(result.confirmedTrips).toHaveLength(1);
    expect(result.confirmedTrips[0]!.promotedFromKnownPlace).toBe(true);
    expect(result.maybeTrips).toHaveLength(0);
  });

  it('splits multi-city travel (>120 km jump) into distinct destination pins', () => {
    const result = clusterPhotosIntoTrips(
      [
        photo('tokyo-1', '2025-10-01T10:00:00Z', COORDS.tokyo),
        photo('tokyo-2', '2025-10-03T10:00:00Z', COORDS.tokyo),
        photo('kyoto-1', '2025-10-04T10:00:00Z', COORDS.kyoto),
        photo('kyoto-2', '2025-10-06T10:00:00Z', COORDS.kyoto),
      ],
      [HOME_NYC],
    );

    expect(result.confirmedTrips).toHaveLength(2);
    expect(result.confirmedTrips.map((t) => t.startDate)).toEqual([
      '2025-10-04',
      '2025-10-01',
    ]);
  });
});
