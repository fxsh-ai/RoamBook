import { describe, expect, it } from 'vitest';
import {
  deriveMediaNameFromSidecar,
  matchTakeoutMediaToSidecars,
  parseHeicExif,
  parseImageExif,
  parseJpegExif,
  parseTakeoutSidecarJson,
} from '../../core/takeoutParser.ts';

function buildMinimalTiff(opts: {
  dateTimeOriginal: string;
  latDms: [number, number, number];
  latRef: 'N' | 'S';
  lngDms: [number, number, number];
  lngRef: 'E' | 'W';
}): Uint8Array {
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

  view.setUint16(0, 0x4949, false); // Little endian 'II'
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true); // IFD0 at offset 8

  const ifd0 = 8;
  view.setUint16(ifd0, 2, true);
  view.setUint16(ifd0 + 2, 0x8769, true);
  view.setUint16(ifd0 + 4, 4, true);
  view.setUint32(ifd0 + 6, 1, true);
  view.setUint32(ifd0 + 10, 60, true);
  view.setUint16(ifd0 + 14, 0x8825, true);
  view.setUint16(ifd0 + 16, 4, true);
  view.setUint32(ifd0 + 18, 1, true);
  view.setUint32(ifd0 + 22, 120, true);
  view.setUint32(ifd0 + 26, 0, true);

  view.setUint16(60, 1, true);
  view.setUint16(62, 0x9003, true);
  view.setUint16(64, 2, true);
  view.setUint32(66, 20, true);
  view.setUint32(70, 90, true);
  writeAscii(90, opts.dateTimeOriginal);

  view.setUint16(120, 4, true);
  view.setUint16(122, 0x0001, true);
  view.setUint16(124, 2, true);
  view.setUint32(126, 2, true);
  tiff[130] = opts.latRef.charCodeAt(0);
  tiff[131] = 0;

  view.setUint16(134, 0x0002, true);
  view.setUint16(136, 5, true);
  view.setUint32(138, 3, true);
  view.setUint32(142, 200, true);
  writeRational(200, opts.latDms[0]);
  writeRational(208, opts.latDms[1]);
  writeRational(216, opts.latDms[2]);

  view.setUint16(146, 0x0003, true);
  view.setUint16(148, 2, true);
  view.setUint32(150, 2, true);
  tiff[154] = opts.lngRef.charCodeAt(0);
  tiff[155] = 0;

  view.setUint16(158, 0x0004, true);
  view.setUint16(160, 5, true);
  view.setUint32(162, 3, true);
  view.setUint32(166, 240, true);
  writeRational(240, opts.lngDms[0]);
  writeRational(248, opts.lngDms[1]);
  writeRational(256, opts.lngDms[2]);

  return tiff;
}

function buildMinimalExifJpeg(opts: Parameters<typeof buildMinimalTiff>[0]): ArrayBuffer {
  const tiff = buildMinimalTiff(opts);
  const app1PayloadLen = 6 + tiff.length;
  const jpeg = new Uint8Array(2 + 2 + 2 + app1PayloadLen + 2);
  const jView = new DataView(jpeg.buffer);
  jView.setUint16(0, 0xffd8, false);
  jView.setUint16(2, 0xffe1, false);
  jView.setUint16(4, app1PayloadLen + 2, false);
  jpeg.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6);
  jpeg.set(tiff, 12);
  jView.setUint16(12 + tiff.length, 0xffd9, false);
  return jpeg.buffer;
}

function makeIsoBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function buildMinimalExifHeic(opts: Parameters<typeof buildMinimalTiff>[0]): ArrayBuffer {
  const tiff = buildMinimalTiff(opts);
  const ftyp = makeIsoBox('ftyp', new TextEncoder().encode('heic\0\0\0\0mif1heic'));

  // infe v2 for itemId=2, type='Exif'
  const infePayload = new Uint8Array(12);
  const infeView = new DataView(infePayload.buffer);
  infePayload[0] = 2; // version 2
  infeView.setUint16(4, 2, false); // item_ID = 2
  infePayload.set([0x45, 0x78, 0x69, 0x66], 8); // 'Exif'
  const infe = makeIsoBox('infe', infePayload);

  // iinf v0 with 1 entry
  const iinfHeader = new Uint8Array(6);
  new DataView(iinfHeader.buffer).setUint16(4, 1, false);
  const iinf = makeIsoBox('iinf', concatBytes([iinfHeader, infe]));

  // Exif item payload: 4-byte offset (=6) + 'Exif\0\0' + tiff
  const exifItem = new Uint8Array(4 + 6 + tiff.length);
  new DataView(exifItem.buffer).setUint32(0, 6, false);
  exifItem.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
  exifItem.set(tiff, 10);

  // Build iloc v0 (offset_size=4, length_size=4, base_offset_size=0) with placeholder offset.
  const ilocPayload = new Uint8Array(4 + 2 + 2 + 2 + 2 + 2 + 4 + 4);
  const ilocView = new DataView(ilocPayload.buffer);
  ilocPayload[4] = 0x44; // offset_size=4, length_size=4
  ilocPayload[5] = 0x00;
  ilocView.setUint16(6, 1, false); // item_count=1
  ilocView.setUint16(8, 2, false); // item_ID=2
  ilocView.setUint16(10, 0, false); // data_reference_index=0
  ilocView.setUint16(12, 1, false); // extent_count=1
  ilocView.setUint32(18, exifItem.length, false);
  const ilocSize = 8 + ilocPayload.length;

  const metaSize = 8 + 4 + iinf.length + ilocSize;
  const exifFileOffset = ftyp.length + metaSize + 8; // inside mdat after 8-byte mdat header
  ilocView.setUint32(14, exifFileOffset, false);

  const iloc = makeIsoBox('iloc', ilocPayload);
  const meta = makeIsoBox('meta', concatBytes([new Uint8Array(4), iinf, iloc]));
  const mdat = makeIsoBox('mdat', exifItem);
  return concatBytes([ftyp, meta, mdat]).buffer as ArrayBuffer;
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
    expect(deriveMediaNameFromSidecar('LONG_NAME.HEIC..json')).toBe('LONG_NAME.HEIC');
  });

  it('matches edited copies, cross-extension HEIC edits, and long truncated Takeout names inside the same folder', () => {
    const longBase = 'PXL_20250714_194512345_PORTRAIT_ORIGINAL_BURST_00012';
    const media = [
      'Takeout/Photos from 2025/IMG_100.JPG',
      'Takeout/Photos from 2025/IMG_100-edited.JPG',
      'Takeout/Photos from 2025/IMG_100(1).JPG',
      `Takeout/Photos from 2025/${longBase}.jpg`,
      'Takeout/Photos from 2025/IMG_200-edited.jpg',
    ];
    const sidecars = [
      'Takeout/Photos from 2025/IMG_100.JPG.supplemental-metadata.json',
      'Takeout/Photos from 2025/IMG_100.JPG.supplemental-metadata(1).json',
      `Takeout/Photos from 2025/${longBase.slice(0, 46)}.json`,
      'Takeout/Photos from 2025/IMG_200.HEIC.supplemental-metadata.json',
    ];

    const matches = matchTakeoutMediaToSidecars(media, sidecars);
    expect(matches.get(media[0]!)).toBe(sidecars[0]);
    expect(matches.get(media[1]!)).toBe(sidecars[0]);
    expect(matches.get(media[2]!)).toBe(sidecars[1]);
    expect(matches.get(media[3]!)).toBe(sidecars[2]);
    expect(matches.get(media[4]!)).toBe(sidecars[3]);
  });
});

describe('parseJpegExif and parseHeicExif', () => {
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

  it('reads DateTimeOriginal and signed GPS coordinates from HEIC ISO BMFF EXIF', () => {
    const buf = buildMinimalExifHeic({
      dateTimeOriginal: '2025:04:10 11:15:00',
      latDms: [26, 13, 48.6],
      latRef: 'N',
      lngDms: [81, 46, 40.2],
      lngRef: 'W',
    });

    const parsed = parseHeicExif(buf);
    expect(parsed.takenAtMs).toBe(Date.parse('2025-04-10T11:15:00Z'));
    expect(parsed.lat).toBeCloseTo(26.23017, 3);
    expect(parsed.lng).toBeCloseTo(-81.77783, 3);
    expect(parseImageExif('IMG_4001.HEIC', buf)).toEqual(parsed);
  });

  it('returns empty metadata for non-JPEG/non-HEIC buffers', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]).buffer;
    expect(parseJpegExif(png)).toEqual({ takenAtMs: null, lat: null, lng: null });
    expect(parseHeicExif(png)).toEqual({ takenAtMs: null, lat: null, lng: null });
  });
});
