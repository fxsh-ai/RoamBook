import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  importTakeout,
  TAKEOUT_IMPORT_PHASE,
  type TakeoutImportProgress,
} from '../../api/client.ts';
import type { TakeoutScanReport } from '../../core/takeoutScanner.ts';
import type { DetectedTrip } from '../../core/tripClusterer.ts';

vi.mock('../../core/imageCompressor', () => ({
  compressPhotoForUpload: vi.fn(async (blob: Blob) => ({
    blob,
    width: 1200,
    height: 900,
    mimeType: 'image/webp',
  })),
}));

function makeTrip(overrides: Partial<DetectedTrip> & { tempId: string }): DetectedTrip {
  return {
    status: 'confirmed',
    promotedFromKnownPlace: false,
    startDate: '2025-04-01',
    endDate: '2025-04-03',
    distinctDays: 2,
    centroid: { lat: 35.0116, lng: 135.7681 },
    photos: [],
    peopleSummary: [],
    ...overrides,
  };
}

describe('importTakeout', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('saves confirmed and maybe trips, fails un-geocodable trips without inventing names, skips known photos before reading blobs, and surfaces failed uploads', async () => {
    const readCalls: string[] = [];
    const savedStatuses: string[] = [];
    let activeUploads = 0;
    let peakUploads = 0;

    const confirmedTrip = makeTrip({
      tempId: 'trip-kyoto',
      status: 'confirmed',
      centroid: { lat: 35.0116, lng: 135.7681 },
      photos: Array.from({ length: 6 }, (_, i) => ({
        id: `p${i}.jpg::${1743500000000 + i}`,
        fileName: `p${i}.jpg`,
        takenAtMs: 1743500000000 + i,
        lat: 35.0116,
        lng: 135.7681,
        people: [],
      })),
    });

    const maybeTrip = makeTrip({
      tempId: 'trip-boston',
      status: 'maybe',
      startDate: '2025-05-01',
      endDate: '2025-05-01',
      distinctDays: 1,
      centroid: { lat: 42.3601, lng: -71.0589 },
      photos: [
        {
          id: 'bos.jpg::1746100000000',
          fileName: 'bos.jpg',
          takenAtMs: 1746100000000,
          lat: 42.3601,
          lng: -71.0589,
          people: [],
        },
      ],
    });

    const unnameableTrip = makeTrip({
      tempId: 'trip-ocean',
      status: 'confirmed',
      centroid: { lat: -10, lng: -150 },
      photos: [
        {
          id: 'ocean.jpg::1747100000000',
          fileName: 'ocean.jpg',
          takenAtMs: 1747100000000,
          lat: -10,
          lng: -150,
          people: [],
        },
      ],
    });

    const sourcesById = new Map(
      [...confirmedTrip.photos, ...maybeTrip.photos, ...unnameableTrip.photos].map((p) => [
        p.id,
        {
          id: p.id,
          fileName: p.fileName,
          readBlob: async () => {
            readCalls.push(p.id);
            return new Blob(['img'], { type: 'image/jpeg' });
          },
        },
      ]),
    );

    const report: TakeoutScanReport = {
      mode: 'zip',
      totalImageFiles: 8,
      sidecarsMatched: 8,
      exifFallbackCount: 0,
      duplicatePhotosSkipped: 0,
      missingTimestampCount: 0,
      inferredHome: null,
      scanDurationMs: 10,
      clustering: {
        confirmedTrips: [confirmedTrip, unnameableTrip],
        maybeTrips: [maybeTrip],
        skippedHomeCount: 0,
        unlocatedPhotos: [],
      },
      sourcesById,
    };

    const knownId = confirmedTrip.photos[0]!.id;
    const failingPhotoId = confirmedTrip.photos[1]!.id;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/photos/known') {
          return new Response(JSON.stringify({ knownIds: [knownId] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.startsWith('/api/places/reverse')) {
          if (url.includes('lat=-10')) {
            return new Response(JSON.stringify({ error: 'No place found for coordinates' }), {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          const isKyoto = url.includes('lat=35.0116');
          return new Response(
            JSON.stringify(
              isKyoto
                ? { title: 'Kyoto', placeName: 'Kyoto, Japan', country: 'Japan', lat: 35.0116, lng: 135.7681 }
                : { title: 'Boston', placeName: 'Boston, United States', country: 'United States', lat: 42.3601, lng: -71.0589 },
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url === '/api/trips') {
          const payload = JSON.parse(String(init?.body)) as { title: string; status: string };
          savedStatuses.push(payload.status);
          const merged = payload.title === 'Boston';
          return new Response(
            JSON.stringify({ id: `saved-${payload.title.toLowerCase()}`, merged }),
            { status: merged ? 200 : 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/photos')) {
          activeUploads += 1;
          peakUploads = Math.max(peakUploads, activeUploads);
          // Yield a microtask so all 4 workers start in parallel before any upload resolves.
          await Promise.resolve();
          await Promise.resolve();
          activeUploads -= 1;
          const form = init?.body as FormData;
          const meta = JSON.parse(String(form.get('metadata'))) as { externalId: string };
          if (meta.externalId === failingPhotoId) {
            return new Response(JSON.stringify({ error: 'Storage error' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ id: `photo-${meta.externalId}`, duplicate: false }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const progressEvents: TakeoutImportProgress[] = [];
    const result = await importTakeout(report, (ev) => progressEvents.push(ev));

    expect(result.tripsCreated).toBe(1);
    expect(result.tripsMerged).toBe(1);
    expect(result.failedTrips).toBe(1);
    expect(result.photosSkipped).toBe(1);
    expect(result.photosUploaded).toBe(5);
    expect(result.failedPhotos).toBe(1);
    expect(result.errors).toHaveLength(2);
    expect(savedStatuses).toEqual(['confirmed', 'maybe']);
    // Known photo and photo from the failed trip must never be decompressed/read
    expect(readCalls).not.toContain(knownId);
    expect(readCalls).not.toContain(unnameableTrip.photos[0]!.id);
    expect(peakUploads).toBeLessThanOrEqual(4);
    expect(peakUploads).toBeGreaterThan(1);
    expect(progressEvents.some((e) => e.phase === TAKEOUT_IMPORT_PHASE.uploadingPhotos)).toBe(true);
  });
});
