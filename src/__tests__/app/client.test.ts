import { describe, expect, it } from 'vitest';
import { mapApiTripToDomain, parsePollIntervalMs } from '../../api/client';
import {
  formatTripHeroPlace,
  formatTripLocation,
  formatTripPlaceSubtitle,
  hasCoordinates,
  photoUrl,
  tripStats,
} from '../../domain/trips';

describe('API trip mapping and domain helpers', () => {
  it('maps API trip rows with photos into domain Trips using /api/photos/:id/image', () => {
    const trip = mapApiTripToDomain({
      id: 'trip-1',
      title: 'Spring in Kyoto',
      place_name: 'Kyoto',
      country: 'Japan',
      lat: 35.0116,
      lng: 135.7681,
      start_date: '2026-04-01',
      end_date: '2026-04-04',
      status: 'confirmed',
      source: 'picker',
      photos: [
        {
          id: 'p-1',
          file_name: 'temple.jpg',
          taken_at_ms: Date.parse('2026-04-03T12:00:00Z'),
          lat: 35.0116,
          lng: 135.7681,
          width: 1600,
          height: 1200,
        },
      ],
      friends: [{ id: 'f-1', name: 'Alex' }],
    });

    expect(trip.photos[0]?.src).toBe('/api/photos/p-1/image');
    expect(trip.photos[0]?.day).toBe(2);
    expect(photoUrl(trip.photos[0]!, 120)).toBe('/api/photos/p-1/image');
    expect(hasCoordinates(trip)).toBe(true);
    expect(formatTripLocation(trip)).toBe('Kyoto, Japan');
  });

  it('handles trips with missing country or coordinates cleanly', () => {
    const trip = mapApiTripToDomain({
      id: 'trip-2',
      title: 'Road Trip',
      place_name: 'Big Sur',
      country: null,
      lat: null,
      lng: null,
      start_date: '2026-05-10',
      end_date: '2026-05-10',
      status: 'confirmed',
      source: 'picker',
      photos: [],
    });

    expect(hasCoordinates(trip)).toBe(false);
    expect(formatTripLocation(trip)).toBe('Big Sur');
    expect(tripStats([trip])).toEqual({ trips: 1, countries: 0, photos: 0, days: 1 });
  });

  it('clamps Google Photos Picker poll intervals safely', () => {
    expect(parsePollIntervalMs('5s')).toBe(5000);
    expect(parsePollIntervalMs('0.5s')).toBe(2000);
    expect(parsePollIntervalMs('60s')).toBe(15000);
    expect(parsePollIntervalMs(undefined)).toBe(3000);
  });

  it('formats trip subtitles and hero eyebrows without repeating title or country', () => {
    expect(
      formatTripPlaceSubtitle({ title: 'Naples, Florida', place: 'Naples, Florida', country: 'United States' }),
    ).toBe('');
    expect(
      formatTripPlaceSubtitle({ title: 'Paris', place: 'Paris, France', country: 'France' }),
    ).toBe('France');
    expect(
      formatTripPlaceSubtitle({ title: 'Spring Break', place: 'Naples, Florida', country: 'United States' }),
    ).toBe('Naples, Florida');
    expect(
      formatTripPlaceSubtitle({ title: 'Untitled', place: '', country: 'Japan' }),
    ).toBe('Japan');

    expect(
      formatTripHeroPlace({ title: 'Naples, Florida', place: 'Naples, Florida', country: 'United States' }),
    ).toBe('United States');
    expect(
      formatTripHeroPlace({ title: 'Paris', place: 'Paris, France', country: 'France' }),
    ).toBe('Paris, France');
    expect(
      formatTripHeroPlace({ title: 'Road Trip', place: '', country: '' }),
    ).toBe('');
  });
});
