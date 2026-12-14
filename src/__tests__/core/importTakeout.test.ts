import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  importTakeout,
  TAKEOUT_IMPORT_PHASE,
  uploadLocalPhotosToTrip,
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

  it('saves confirmed and maybe trips, keeps un-geocodable trips with a date fallback, skips known photos before reading blobs, and surfaces real trip/photo errors', async () => {
    const readCalls: string[] = [];
    const savedTripsPayload: Array<{ title: string; status: string }> = [];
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
      startDate: '2025-06-10',
      endDate: '2025-06-12',
      centroid: { lat: -10, lng: -150 },
      photos: [
        {
          id: 'ocean.jpg::1749550000000',
          fileName: 'ocean.jpg',
          takenAtMs: 1749550000000,
          lat: -10,
          lng: -150,
          people: [],
        },
      ],
    });

    const serverFailTrip = makeTrip({
      tempId: 'trip-server-fail',
      status: 'confirmed',
      startDate: '2025-07-01',
      endDate: '2025-07-03',
      centroid: { lat: 48.8566, lng: 2.3522 },
      photos: [
        {
          id: 'paris.jpg::1751370000000',
          fileName: 'paris.jpg',
          takenAtMs: 1751370000000,
          lat: 48.8566,
          lng: 2.3522,
          people: [],
        },
      ],
    });

    const sourcesById = new Map(
      [
        ...confirmedTrip.photos,
        ...maybeTrip.photos,
        ...unnameableTrip.photos,
        ...serverFailTrip.photos,
      ].map((p) => [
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
      totalImageFiles: 9,
      sidecarsMatched: 9,
      exifFallbackCount: 0,
      duplicatePhotosSkipped: 0,
      missingTimestampCount: 0,
      inferredHome: null,
      scanDurationMs: 10,
      clustering: {
        confirmedTrips: [confirmedTrip, unnameableTrip, serverFailTrip],
        maybeTrips: [maybeTrip],
        skippedHomeCount: 0,
        unlocatedPhotos: [],
      },
      sourcesById,
    };

    const knownId = confirmedTrip.photos[0]!.id;
    const failingPhotoId = confirmedTrip.photos[1]!.id;
    let kyotoReverseAttempts = 0;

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
          if (url.includes('lat=48.8566')) {
            return new Response(
              JSON.stringify({ title: 'Paris', placeName: 'Paris, France', country: 'France', lat: 48.8566, lng: 2.3522 }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (url.includes('lat=35.0116')) {
            kyotoReverseAttempts += 1;
            if (kyotoReverseAttempts === 1) {
              return new Response(JSON.stringify({ error: 'Rate limited' }), {
                status: 503,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return new Response(
              JSON.stringify({ title: 'Kyoto', placeName: 'Kyoto, Japan', country: 'Japan', lat: 35.0116, lng: 135.7681 }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({ title: 'Boston, Massachusetts', placeName: 'Boston, Massachusetts', country: 'United States', lat: 42.3601, lng: -71.0589 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url === '/api/trips') {
          const payload = JSON.parse(String(init?.body)) as { title: string; status: string };
          if (payload.title === 'Paris') {
            return new Response(JSON.stringify({ error: 'Database write failed' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          savedTripsPayload.push({ title: payload.title, status: payload.status });
          const merged = payload.title.startsWith('Boston');
          return new Response(
            JSON.stringify({ id: `saved-${payload.title.toLowerCase()}`, merged }),
            { status: merged ? 200 : 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/photos')) {
          activeUploads += 1;
          peakUploads = Math.max(peakUploads, activeUploads);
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

    expect(kyotoReverseAttempts).toBe(2);
    expect(result.tripsCreated).toBe(2);
    expect(result.tripsMerged).toBe(1);
    expect(result.failedTrips).toBe(1);
    expect(result.photosSkipped).toBe(1);
    expect(result.photosUploaded).toBe(6);
    expect(result.failedPhotos).toBe(1);
    expect(result.errors).toHaveLength(2);
    expect(savedTripsPayload).toEqual([
      { title: 'Kyoto', status: 'confirmed' },
      { title: 'Trip in Jun 2025', status: 'confirmed' },
      { title: 'Boston, Massachusetts', status: 'maybe' },
    ]);
    // Known photo and photo from the failed POST /api/trips must never be read,
    // while the un-geocodable ocean trip's photo IS saved.
    expect(readCalls).not.toContain(knownId);
    expect(readCalls).not.toContain(serverFailTrip.photos[0]!.id);
    expect(readCalls).toContain(unnameableTrip.photos[0]!.id);
    expect(peakUploads).toBeLessThanOrEqual(4);
    expect(peakUploads).toBeGreaterThan(1);
    expect(progressEvents.some((e) => e.phase === TAKEOUT_IMPORT_PHASE.uploadingPhotos)).toBe(true);
  });

  it('uploads local photos with EXIF/lastModified timestamps, reports progress, and counts duplicates and failures', async () => {
    const uploadedMeta: Array<{ fileName: string; takenAtMs: number; source: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const form = init?.body as FormData;
        const meta = JSON.parse(String(form.get('metadata'))) as {
          fileName: string;
          takenAtMs: number;
          source: string;
        };
        uploadedMeta.push(meta);
        if (meta.fileName === 'dup.jpg') {
          return new Response(JSON.stringify({ id: 'p-dup', duplicate: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (meta.fileName === 'fail.jpg') {
          return new Response(JSON.stringify({ error: 'Too large' }), {
            status: 413,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ id: 'p-ok', duplicate: false }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const okFile = new File(['a'], 'ok.jpg', { type: 'image/jpeg', lastModified: 1744000000000 });
    const dupFile = new File(['b'], 'dup.jpg', { type: 'image/jpeg', lastModified: 1744000001000 });
    const failFile = new File(['c'], 'fail.jpg', { type: 'image/jpeg', lastModified: 1744000002000 });
    const ticks: number[] = [];

    const result = await uploadLocalPhotosToTrip('trip-1', [okFile, dupFile, failFile], ({ done }) =>
      ticks.push(done),
    );

    expect(result).toEqual({ uploaded: 1, skipped: 1, failed: 1, errors: ['Too large'] });
    expect(ticks).toEqual([1, 2, 3]);
    expect(uploadedMeta).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fileName: 'ok.jpg', takenAtMs: 1744000000000, source: 'upload' }),
        expect.objectContaining({ fileName: 'dup.jpg', takenAtMs: 1744000001000, source: 'upload' }),
      ]),
    );
  });
});
