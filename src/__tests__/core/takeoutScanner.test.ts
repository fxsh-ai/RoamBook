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

function buildExifJpegBytes(dateTimeOriginal: string, latDeg: number, lngDeg: number): Uint8Array {
  const tiff = new Uint8Array(512);
  const view = new DataView(tiff.buffer);
  for (let i = 0; i < dateTimeOriginal.length; i++) tiff[90 + i] = dateTimeOriginal.charCodeAt(i);
  const writeRational = (offset: number, val: number) => {
    view.setUint32(offset, Math.round(Math.abs(val) * 1000), true);
    view.setUint32(offset + 4, 1000, true);
  };
  view.setUint16(0, 0x4949, false);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, 2, true);
  view.setUint16(10, 0x8769, true);
  view.setUint16(12, 4, true);
  view.setUint32(14, 1, true);
  view.setUint32(18, 60, true);
  view.setUint16(22, 0x8825, true);
  view.setUint16(24, 4, true);
  view.setUint32(26, 1, true);
  view.setUint32(30, 120, true);
  view.setUint16(60, 1, true);
  view.setUint16(62, 0x9003, true);
  view.setUint16(64, 2, true);
  view.setUint32(66, 20, true);
  view.setUint32(70, 90, true);
  view.setUint16(120, 4, true);
  view.setUint16(122, 0x0001, true);
  view.setUint16(124, 2, true);
  view.setUint32(126, 2, true);
  tiff[130] = (latDeg < 0 ? 'S' : 'N').charCodeAt(0);
  view.setUint16(134, 0x0002, true);
  view.setUint16(136, 5, true);
  view.setUint32(138, 3, true);
  view.setUint32(142, 200, true);
  writeRational(200, Math.floor(Math.abs(latDeg)));
  writeRational(208, (Math.abs(latDeg) % 1) * 60);
  writeRational(216, 0);
  view.setUint16(146, 0x0003, true);
  view.setUint16(148, 2, true);
  view.setUint32(150, 2, true);
  tiff[154] = (lngDeg < 0 ? 'W' : 'E').charCodeAt(0);
  view.setUint16(158, 0x0004, true);
  view.setUint16(160, 5, true);
  view.setUint32(162, 3, true);
  view.setUint32(166, 240, true);
  writeRational(240, Math.floor(Math.abs(lngDeg)));
  writeRational(248, (Math.abs(lngDeg) % 1) * 60);
  writeRational(256, 0);

  const app1PayloadLen = 6 + tiff.length;
  const jpeg = new Uint8Array(12 + tiff.length + 2);
  const jView = new DataView(jpeg.buffer);
  jView.setUint16(0, 0xffd8, false);
  jView.setUint16(2, 0xffe1, false);
  jView.setUint16(4, app1PayloadLen + 2, false);
  jpeg.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6);
  jpeg.set(tiff, 12);
  jView.setUint16(12 + tiff.length, 0xffd9, false);
  return jpeg;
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

  it('falls back to embedded EXIF in Takeout ZIPs when sidecars are missing or have null-island GPS', async () => {
    const day1 = buildExifJpegBytes('2025:04:09 10:00:00', 26.23, -81.78);
    const day2 = buildExifJpegBytes('2025:04:11 15:00:00', 26.23, -81.78);
    const zip = createZipFile('takeout-001.zip', [
      // Missing sidecar completely
      { name: 'Takeout/Google Photos/Photos from 2025/IMG_5001.JPG', content: day1, deflate: true },
      // Sidecar present but has (0, 0) GPS
      { name: 'Takeout/Google Photos/Photos from 2025/IMG_5002.JPG', content: day2, deflate: true },
      {
        name: 'Takeout/Google Photos/Photos from 2025/IMG_5002.JPG.supplemental-metadata.json',
        content: sidecarJson({ title: 'IMG_5002.JPG', isoDate: '2025-04-11T15:00:00Z', lat: 0, lng: 0 }),
      },
    ]);

    const report = await scanTakeoutZipsForTrips([zip], [HOME_NYC]);
    expect(report.exifFallbackCount).toBe(2);
    expect(report.missingTimestampCount).toBe(0);
    expect(report.clustering.confirmedTrips).toHaveLength(1);
    expect(report.clustering.confirmedTrips[0]!.photos).toHaveLength(2);
    expect(report.clustering.confirmedTrips[0]!.centroid.lat).toBeCloseTo(26.23, 1);
  });
});
