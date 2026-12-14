import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { haversineKm, type HomeBase } from '../../core/geo.ts';
import {
  makePhotoExternalId,
  scanFolderForTrips,
  scanTakeoutZipsForTrips,
  UnsupportedTakeoutArchiveError,
} from '../../core/takeoutScanner.ts';

function createZipFile(
  fileName: string,
  entries: Array<{ name: string; content: string | Uint8Array; deflate?: boolean }>,
): File {
  const localParts: Uint8Array<ArrayBuffer>[] = [];
  const cdParts: Uint8Array<ArrayBuffer>[] = [];
  const encoder = new TextEncoder();
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const rawBytes =
      typeof entry.content === 'string' ? encoder.encode(entry.content) : entry.content;
    const dataBytes = entry.deflate
      ? Uint8Array.from(deflateRawSync(rawBytes))
      : Uint8Array.from(rawBytes);
    const method = entry.deflate ? 8 : 0;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, rawBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, rawBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    localParts.push(local, dataBytes);
    cdParts.push(cd);
    offset += local.length + dataBytes.length;
  }

  const cdStart = offset;
  const cdSize = cdParts.reduce((acc, part) => acc + part.length, 0);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);

  return new File([...localParts, ...cdParts, eocd], fileName, { type: 'application/zip' });
}

function sidecarJson(opts: {
  title: string;
  isoDate?: string;
  lat?: number;
  lng?: number;
  people?: string[];
}): string {
  const payload: Record<string, unknown> = { title: opts.title };
  if (opts.isoDate) {
    payload.photoTakenTime = { timestamp: String(Math.floor(Date.parse(opts.isoDate) / 1000)) };
  }
  if (opts.lat !== undefined && opts.lng !== undefined) {
    payload.geoDataExif = { latitude: opts.lat, longitude: opts.lng };
  }
  if (opts.people) {
    payload.people = opts.people.map((name) => ({ name }));
  }
  return JSON.stringify(payload);
}

const HOME_NYC: HomeBase = {
  id: 'home-nyc',
  label: 'New York',
  lat: 40.7128,
  lng: -74.006,
  radiusKm: 50,
};

function fileWithRelPath(content: string, name: string, relPath: string): File {
  const file = new File([content], name);
  Object.defineProperty(file, 'webkitRelativePath', { value: relPath });
  return file;
}

describe('takeoutScanner', () => {
  it('matches sidecars across multiple Takeout ZIP parts and extracts image bytes from the media part', async () => {
    const part1 = createZipFile('takeout-001.zip', [
      {
        name: 'Takeout/Google Photos/Photos from 2025/IMG_1001.JPG',
        content: 'kyoto-day-1-bytes',
        deflate: true,
      },
      {
        name: 'Takeout/Google Photos/Photos from 2025/IMG_1002.JPG.supplemental-metadata.json',
        content: sidecarJson({
          title: 'IMG_1002.JPG',
          isoDate: '2025-04-02T15:00:00Z',
          lat: 35.0116,
          lng: 135.7681,
        }),
        deflate: true,
      },
    ]);

    const part2 = createZipFile('takeout-002.zip', [
      {
        name: 'Takeout/Google Photos/Photos from 2025/IMG_1001.JPG.supplemental-metadata.json',
        content: sidecarJson({
          title: 'IMG_1001.JPG',
          isoDate: '2025-04-01T10:00:00Z',
          lat: 35.0116,
          lng: 135.7681,
        }),
      },
      {
        name: 'Takeout/Google Photos/Photos from 2025/IMG_1002.JPG',
        content: 'kyoto-day-2-bytes',
      },
    ]);

    const report = await scanTakeoutZipsForTrips([part1, part2], [HOME_NYC]);

    expect(report.mode).toBe('zip');
    expect(report.totalImageFiles).toBe(2);
    expect(report.sidecarsMatched).toBe(2);
    expect(report.missingTimestampCount).toBe(0);
    expect(report.clustering.confirmedTrips).toHaveLength(1);

    const trip = report.clustering.confirmedTrips[0]!;
    expect(trip.startDate).toBe('2025-04-01');
    expect(trip.endDate).toBe('2025-04-02');
    expect(trip.photos).toHaveLength(2);

    const firstId = makePhotoExternalId('IMG_1001.JPG', Date.parse('2025-04-01T10:00:00Z'));
    const blob = await report.sourcesById.get(firstId)!.readBlob();
    expect(await blob.text()).toBe('kyoto-day-1-bytes');
  });

  it('deduplicates album and year-folder copies using a path-independent externalId and merges metadata', async () => {
    const takenIso = '2025-06-10T14:30:00Z';
    const zip = createZipFile('takeout-001.zip', [
      // Album copy lacks GPS, has person Alex
      {
        name: 'Takeout/Google Photos/Lisbon Album/IMG_500.JPG',
        content: 'photo-bytes',
      },
      {
        name: 'Takeout/Google Photos/Lisbon Album/IMG_500.JPG.json',
        content: sidecarJson({ title: 'IMG_500.JPG', isoDate: takenIso, people: ['Alex'] }),
      },
      // Year folder copy has GPS and person Maya
      {
        name: 'Takeout/Google Photos/Photos from 2025/img_500.jpg',
        content: 'photo-bytes',
      },
      {
        name: 'Takeout/Google Photos/Photos from 2025/img_500.jpg.json',
        content: sidecarJson({
          title: 'img_500.jpg',
          isoDate: takenIso,
          lat: 38.7223,
          lng: -9.1393,
          people: ['Maya'],
        }),
      },
    ]);

    const report = await scanTakeoutZipsForTrips([zip], [HOME_NYC]);

    expect(report.duplicatePhotosSkipped).toBe(1);
    expect(report.clustering.maybeTrips).toHaveLength(1);
    const photo = report.clustering.maybeTrips[0]!.photos[0]!;
    expect(photo.id).toBe(`img_500.jpg::${Date.parse(takenIso)}`);
    expect(photo.lat).toBeCloseTo(38.7223, 3);
    expect(photo.people).toEqual(['Alex', 'Maya']);
  });

  it('excludes photos with no sidecar or EXIF timestamp instead of defaulting to Date.now()', async () => {
    const zip = createZipFile('takeout-001.zip', [
      {
        name: 'Takeout/Google Photos/Photos from 2025/NO_SIDECAR.JPG',
        content: 'not-a-jpeg',
      },
      {
        name: 'Takeout/Google Photos/Photos from 2025/NO_TIME.JPG',
        content: 'not-a-jpeg',
      },
      {
        name: 'Takeout/Google Photos/Photos from 2025/NO_TIME.JPG.json',
        content: sidecarJson({ title: 'NO_TIME.JPG', lat: 35.6762, lng: 139.6503 }),
      },
    ]);

    const zipReport = await scanTakeoutZipsForTrips([zip], [HOME_NYC]);
    expect(zipReport.missingTimestampCount).toBe(2);
    expect(zipReport.clustering.confirmedTrips).toHaveLength(0);
    expect(zipReport.clustering.maybeTrips).toHaveLength(0);
    expect(zipReport.sourcesById.size).toBe(0);

    const folderReport = await scanFolderForTrips(
      [
        fileWithRelPath('not-exif', 'MISSING.JPG', 'Takeout/MISSING.JPG'),
        fileWithRelPath(
          sidecarJson({ title: 'MISSING.JPG', lat: 35.6762, lng: 139.6503 }),
          'MISSING.JPG.json',
          'Takeout/MISSING.JPG.json',
        ),
      ],
      [HOME_NYC],
    );
    expect(folderReport.missingTimestampCount).toBe(1);
    expect(folderReport.clustering.confirmedTrips).toHaveLength(0);
    expect(folderReport.clustering.maybeTrips).toHaveLength(0);
  });

  it('throws UnsupportedTakeoutArchiveError for .tgz and .tar files', async () => {
    const tgz = new File(['dummy'], 'takeout-2025.tgz');
    const tar = new File(['dummy'], 'takeout-2025.tar');
    const tarGz = new File(['dummy'], 'takeout-2025.tar.gz');

    for (const bad of [tgz, tar, tarGz]) {
      await expect(scanTakeoutZipsForTrips([bad], [])).rejects.toBeInstanceOf(
        UnsupportedTakeoutArchiveError,
      );
      await expect(scanTakeoutZipsForTrips([bad], [])).rejects.toThrow(
        'Choose .zip when exporting from Takeout',
      );
    }
  });

  it('infers a home base when none is configured, exposes it, and clusters away trips against it', async () => {
    const zip = createZipFile('takeout-001.zip', [
      // 4 distinct days in NYC (should be inferred as home)
      ...['2025-01-02', '2025-01-10', '2025-02-04', '2025-02-18'].flatMap((day, idx) => [
        { name: `Takeout/home_${idx}.jpg`, content: 'h' },
        {
          name: `Takeout/home_${idx}.jpg.json`,
          content: sidecarJson({
            title: `home_${idx}.jpg`,
            isoDate: `${day}T12:00:00Z`,
            lat: 40.7128,
            lng: -74.006,
          }),
        },
      ]),
      // 2-day trip to Kyoto
      ...['2025-04-01', '2025-04-02'].flatMap((day, idx) => [
        { name: `Takeout/kyoto_${idx}.jpg`, content: 'k' },
        {
          name: `Takeout/kyoto_${idx}.jpg.json`,
          content: sidecarJson({
            title: `kyoto_${idx}.jpg`,
            isoDate: `${day}T12:00:00Z`,
            lat: 35.0116,
            lng: 135.7681,
          }),
        },
      ]),
    ]);

    const report = await scanTakeoutZipsForTrips([zip], []);

    expect(report.inferredHome).not.toBeNull();
    expect(report.inferredHome!.radiusKm).toBe(50);
    expect(
      haversineKm(
        { lat: report.inferredHome!.lat, lng: report.inferredHome!.lng },
        HOME_NYC,
      ),
    ).toBeLessThan(5);
    expect(report.clustering.skippedHomeCount).toBe(4);
    expect(report.clustering.confirmedTrips).toHaveLength(1);
    expect(report.clustering.confirmedTrips[0]!.startDate).toBe('2025-04-01');
  });
});
