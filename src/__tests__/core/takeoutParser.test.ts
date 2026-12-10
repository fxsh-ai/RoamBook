import { describe, expect, it } from 'vitest';
import {
  deriveMediaNameFromSidecar,
  matchTakeoutMediaToSidecars,
  parseJpegExif,
  parseTakeoutSidecarJson,
} from '../../core/takeoutParser.ts';

function buildMinimalExifJpeg(opts: {
  dateTimeOriginal: string;
  latDms: [number, number, number];
  latRef: 'N' | 'S';
  lngDms: [number, number, number];
  lngRef: 'E' | 'W';
}): ArrayBuffer {
  // Build a valid little-endian TIFF inside JPEG APP1 (Exif\0\0).
  const tiff = new Uint8Array(512);
  const view = new DataView(tiff.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) tiff[offset + i] = text.charCodeAt(i);
    tiff[offset + text.length] = 0;
  };
  const writeRational = (offset: number, val: number) => {
    const scale = 1000;
    view.setUint32(offset, Math.round(val * scale), true);
    view.setUint32(offset + 4, scale, true);
  };

  // TIFF header
  view.setUint16(0, 0x4949, false); // Little endian 'II'
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true); // IFD0 at offset 8

  // IFD0: 2 entries (ExifIFDPointer 0x8769, GPSInfoIFDPointer 0x8825)
  const ifd0 = 8;
  view.setUint16(ifd0, 2, true);
  // Entry 0: ExifIFD -> offset 60
  view.setUint16(ifd0 + 2, 0x8769, true);
  view.setUint16(ifd0 + 4, 4, true);
  view.setUint32(ifd0 + 6, 1, true);
  view.setUint32(ifd0 + 10, 60, true);
  // Entry 1: GPSIFD -> offset 120
  view.setUint16(ifd0 + 14, 0x8825, true);
  view.setUint16(ifd0 + 16, 4, true);
  view.setUint32(ifd0 + 18, 1, true);
  view.setUint32(ifd0 + 22, 120, true);
  view.setUint32(ifd0 + 26, 0, true);

  // ExifIFD at 60: 1 entry (DateTimeOriginal 0x9003 -> offset 90)
  view.setUint16(60, 1, true);
  view.setUint16(62, 0x9003, true);
  view.setUint16(64, 2, true); // ASCII
  view.setUint32(66, 20, true);
  view.setUint32(70, 90, true);
  writeAscii(90, opts.dateTimeOriginal);

  // GPSIFD at 120: 4 entries (LatRef, Lat, LngRef, Lng)
  view.setUint16(120, 4, true);
  // LatRef (0x0001) inline 2 bytes
  view.setUint16(122, 0x0001, true);
  view.setUint16(124, 2, true);
  view.setUint32(126, 2, true);
  tiff[130] = opts.latRef.charCodeAt(0);
  tiff[131] = 0;

  // Lat (0x0002) -> offset 200
  view.setUint16(134, 0x0002, true);
  view.setUint16(136, 5, true); // RATIONAL
  view.setUint32(138, 3, true);
  view.setUint32(142, 200, true);
  writeRational(200, opts.latDms[0]);
  writeRational(208, opts.latDms[1]);
  writeRational(216, opts.latDms[2]);

  // LngRef (0x0003) inline
  view.setUint16(146, 0x0003, true);
  view.setUint16(148, 2, true);
  view.setUint32(150, 2, true);
  tiff[154] = opts.lngRef.charCodeAt(0);
  tiff[155] = 0;

  // Lng (0x0004) -> offset 240
  view.setUint16(158, 0x0004, true);
  view.setUint16(160, 5, true);
  view.setUint32(162, 3, true);
  view.setUint32(166, 240, true);
  writeRational(240, opts.lngDms[0]);
  writeRational(248, opts.lngDms[1]);
  writeRational(256, opts.lngDms[2]);

  // Wrap in JPEG SOI + APP1 + Exif\0\0 + TIFF + EOI
  const app1PayloadLen = 6 + tiff.length;
  const jpeg = new Uint8Array(2 + 2 + 2 + app1PayloadLen + 2);
  const jView = new DataView(jpeg.buffer);
  jView.setUint16(0, 0xffd8, false); // SOI
  jView.setUint16(2, 0xffe1, false); // APP1
  jView.setUint16(4, app1PayloadLen + 2, false); // length includes 2-byte length field
  jpeg.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // Exif\0\0
  jpeg.set(tiff, 12);
  jView.setUint16(12 + tiff.length, 0xffd9, false); // EOI
  return jpeg.buffer;
}

describe('parseTakeoutSidecarJson', () => {
  it('extracts timestamp, geoDataExif, and deduplicated people names', () => {
    const raw = JSON.stringify({
      title: 'IMG_2025.JPG',
      photoTakenTime: { timestamp: '1720000000' },
      geoData: { latitude: 0.0, longitude: 0.0 },
      geoDataExif: { latitude: 35.6762, longitude: 139.6503 },
      people: [{ name: 'Jonah' }, { name: 'Alex Smith' }, { name: 'alex smith' }, { name: '' }],
    });

    const parsed = parseTakeoutSidecarJson(raw);
    expect(parsed).toEqual({
      title: 'IMG_2025.JPG',
      takenAtMs: 1720000000 * 1000,
      lat: 35.6762,
      lng: 139.6503,
      people: ['Jonah', 'Alex Smith'],
    });
  });

  it('ignores (0, 0) null-island GPS coordinates and malformed JSON', () => {
    const raw = JSON.stringify({
      title: 'NO_GPS.JPG',
      creationTime: { timestamp: '1700000000' },
      geoDataExif: { latitude: 0, longitude: 0 },
      geoData: { latitude: 0, longitude: 0 },
    });
    expect(parseTakeoutSidecarJson(raw)).toEqual({
      title: 'NO_GPS.JPG',
      takenAtMs: 1700000000 * 1000,
      lat: null,
      lng: null,
      people: [],
    });
    expect(parseTakeoutSidecarJson('{not-json')).toBeNull();
  });
});

describe('Takeout sidecar matching', () => {
  it('derives media filenames across standard, supplemental-metadata, truncated, and numbered formats', () => {
    expect(deriveMediaNameFromSidecar('IMG_1234.JPG.json')).toBe('IMG_1234.JPG');
    expect(deriveMediaNameFromSidecar('IMG_1234.JPG.supplemental-metadata.json')).toBe(
      'IMG_1234.JPG',
    );
    expect(deriveMediaNameFromSidecar('IMG_1234.JPG.suppl.json')).toBe('IMG_1234.JPG');
    expect(deriveMediaNameFromSidecar('IMG_1234.JPG(1).json')).toBe('IMG_1234(1).JPG');
    expect(deriveMediaNameFromSidecar('IMG_1234.JPG.supplemental-metadata(2).json')).toBe(
      'IMG_1234(2).JPG',
    );
  });

  it('matches edited copies and long truncated Takeout names inside the same folder', () => {
    const longBase = 'PXL_20250714_194512345_PORTRAIT_ORIGINAL_BURST_00012';
    const media = [
      'Takeout/Photos from 2025/IMG_100.JPG',
      'Takeout/Photos from 2025/IMG_100-edited.JPG',
      'Takeout/Photos from 2025/IMG_100(1).JPG',
      `Takeout/Photos from 2025/${longBase}.jpg`,
    ];
    const sidecars = [
      'Takeout/Photos from 2025/IMG_100.JPG.supplemental-metadata.json',
      'Takeout/Photos from 2025/IMG_100.JPG.supplemental-metadata(1).json',
      `Takeout/Photos from 2025/${longBase.slice(0, 46)}.json`,
    ];

    const matches = matchTakeoutMediaToSidecars(media, sidecars);
    expect(matches.get(media[0]!)).toBe(sidecars[0]);
    expect(matches.get(media[1]!)).toBe(sidecars[0]);
    expect(matches.get(media[2]!)).toBe(sidecars[1]);
    expect(matches.get(media[3]!)).toBe(sidecars[2]);
  });
});

describe('parseJpegExif', () => {
  it('reads DateTimeOriginal and signed GPS coordinates from JPEG APP1 EXIF', () => {
    const buf = buildMinimalExifJpeg({
      dateTimeOriginal: '2025:08:12 14:30:00',
      latDms: [33, 52, 7.68],
      latRef: 'S',
      lngDms: [151, 12, 33.48],
      lngRef: 'E',
    });

    const parsed = parseJpegExif(buf);
    expect(parsed.takenAtMs).toBe(Date.parse('2025-08-12T14:30:00Z'));
    expect(parsed.lat).toBeCloseTo(-33.8688, 3);
    expect(parsed.lng).toBeCloseTo(151.2093, 3);
  });

  it('returns empty metadata for non-JPEG buffers', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]).buffer;
    expect(parseJpegExif(png)).toEqual({ takenAtMs: null, lat: null, lng: null });
  });
});
