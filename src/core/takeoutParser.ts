import { isValidCoordinate } from './geo.ts';

export interface ParsedTakeoutSidecar {
  title: string;
  takenAtMs: number | null;
  lat: number | null;
  lng: number | null;
  people: string[];
}

interface RawGeoData {
  latitude?: unknown;
  longitude?: unknown;
}

interface RawTakeoutJson {
  title?: unknown;
  photoTakenTime?: { timestamp?: unknown };
  creationTime?: { timestamp?: unknown };
  geoDataExif?: RawGeoData;
  geoData?: RawGeoData;
  people?: unknown;
}

const MS_PER_SECOND = 1000;
const ARCMINUTES_PER_DEGREE = 60;
const ARCSECONDS_PER_DEGREE = 3600;
const RATIONAL_BYTE_SIZE = 8;
const RATIONAL_DENOMINATOR_OFFSET = 4;
const JPEG_SEGMENT_HEADER_SIZE = 4;
const EXIF_TIFF_OFFSET = 8;
const TIFF_HEADER_SIZE = 8;
const TIFF_IFD0_PTR_OFFSET = 4;
const IFD_ENTRY_SIZE = 12;
const IFD_COUNT_OFFSET = 4;
const IFD_VALUE_OFFSET = 8;

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * MS_PER_SECOND;
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const sec = Number(raw.trim());
    if (Number.isFinite(sec) && sec > 0) return sec * MS_PER_SECOND;
  }
  return null;
}

function extractValidGeo(geo: RawGeoData | undefined): { lat: number; lng: number } | null {
  if (!geo) return null;
  const lat = typeof geo.latitude === 'number' ? geo.latitude : Number(geo.latitude);
  const lng = typeof geo.longitude === 'number' ? geo.longitude : Number(geo.longitude);
  if (!isValidCoordinate(lat, lng)) return null;
  return { lat, lng };
}

/**
 * Parses a Google Takeout `.json` or `.supplemental-metadata.json` sidecar file.
 * Extracts capture timestamp, GPS (preferring geoDataExif over geoData), and face-group people labels.
 */
export function parseTakeoutSidecarJson(rawText: string): ParsedTakeoutSidecar | null {
  let parsed: RawTakeoutJson;
  try {
    parsed = JSON.parse(rawText) as RawTakeoutJson;
  } catch (error) {
    // A malformed sidecar means the photo has no usable metadata; anything else is a bug.
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
  const takenAtMs =
    parseTimestampMs(parsed.photoTakenTime?.timestamp) ??
    parseTimestampMs(parsed.creationTime?.timestamp);

  const geo = extractValidGeo(parsed.geoDataExif) ?? extractValidGeo(parsed.geoData);

  const people: string[] = [];
  if (Array.isArray(parsed.people)) {
    const seen = new Set<string>();
    for (const entry of parsed.people) {
      if (entry && typeof entry === 'object' && 'name' in entry) {
        const rawName = (entry as { name?: unknown }).name;
        if (typeof rawName === 'string') {
          const clean = rawName.trim();
          const key = clean.toLowerCase();
          if (clean.length > 0 && !seen.has(key)) {
            seen.add(key);
            people.push(clean);
          }
        }
      }
    }
  }

  return {
    title,
    takenAtMs,
    lat: geo?.lat ?? null,
    lng: geo?.lng ?? null,
    people,
  };
}

function splitDirAndName(path: string): { dir: string; name: string } {
  const normalized = path.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  if (slash === -1) return { dir: '', name: normalized };
  return { dir: normalized.slice(0, slash), name: normalized.slice(slash + 1) };
}

/**
 * Normalizes a Google Takeout sidecar filename back to the media filename stem it describes.
 * Handles:
 * - IMG_1234.JPG.json
 * - IMG_1234.JPG.supplemental-metadata.json (and truncated variants like .suppl.json)
 * - IMG_1234.JPG(1).json / IMG_1234.JPG.supplemental-metadata(1).json -> IMG_1234(1).JPG
 */
export function deriveMediaNameFromSidecar(sidecarFileName: string): string | null {
  if (!sidecarFileName.toLowerCase().endsWith('.json')) return null;
  let base = sidecarFileName.slice(0, -'.json'.length);

  // Pull off a trailing duplicate suffix like `(1)` that Takeout places at the end of the JSON stem.
  let dupSuffix = '';
  const dupMatch = base.match(/(\(\d+\))$/);
  if (dupMatch?.[1]) {
    dupSuffix = dupMatch[1];
    base = base.slice(0, -dupSuffix.length);
  }

  // Strip `.supplemental-metadata` or any truncated prefix of `.supplemental-metadata` (e.g. `.suppl`, `.supplemental-m`).
  const supplemental = '.supplemental-metadata';
  const lastDot = base.lastIndexOf('.');
  if (lastDot > 0) {
    const tail = base.slice(lastDot);
    if (tail.length >= 2 && supplemental.startsWith(tail.toLowerCase())) {
      base = base.slice(0, lastDot);
    }
  }

  if (dupSuffix) {
    const extDot = base.lastIndexOf('.');
    if (extDot > 0) {
      return `${base.slice(0, extDot)}${dupSuffix}${base.slice(extDot)}`;
    }
    return `${base}${dupSuffix}`;
  }

  return base;
}

/**
 * Matches media file paths to their corresponding Google Takeout JSON sidecar paths within the same folder.
 */
export function matchTakeoutMediaToSidecars(
  mediaPaths: readonly string[],
  sidecarPaths: readonly string[],
): Map<string, string> {
  const byDirAndTarget = new Map<string, string>();
  const byDirAndTruncated = new Map<string, string>();

  for (const sidecarPath of sidecarPaths) {
    const { dir, name } = splitDirAndName(sidecarPath);
    const derived = deriveMediaNameFromSidecar(name);
    if (!derived) continue;
    const key = `${dir.toLowerCase()}/${derived.toLowerCase()}`;
    byDirAndTarget.set(key, sidecarPath);

    // Takeout truncates long filenames at 46 chars before appending `.json` / `.supplemental-metadata.json`.
    if (derived.length >= 40) {
      const truncKey = `${dir.toLowerCase()}/${derived.slice(0, 40).toLowerCase()}`;
      if (!byDirAndTruncated.has(truncKey)) {
        byDirAndTruncated.set(truncKey, sidecarPath);
      }
    }
  }

  const matched = new Map<string, string>();
  for (const mediaPath of mediaPaths) {
    const { dir, name } = splitDirAndName(mediaPath);
    const dirLower = dir.toLowerCase();
    const nameLower = name.toLowerCase();

    const direct = byDirAndTarget.get(`${dirLower}/${nameLower}`);
    if (direct) {
      matched.set(mediaPath, direct);
      continue;
    }

    // Handle `-edited` copies (e.g., IMG_1234-edited.JPG -> IMG_1234.JPG).
    const unedited = nameLower.replace(/-edited(\.[^.]+)$/, '$1');
    if (unedited !== nameLower) {
      const editedMatch = byDirAndTarget.get(`${dirLower}/${unedited}`);
      if (editedMatch) {
        matched.set(mediaPath, editedMatch);
        continue;
      }
    }

    // Fallback: match without extension (some Takeout exports drop extension on truncated names).
    const dotIdx = nameLower.lastIndexOf('.');
    if (dotIdx > 0) {
      const noExt = nameLower.slice(0, dotIdx);
      const noExtMatch = byDirAndTarget.get(`${dirLower}/${noExt}`);
      if (noExtMatch) {
        matched.set(mediaPath, noExtMatch);
        continue;
      }
    }

    if (nameLower.length >= 40) {
      const truncMatch = byDirAndTruncated.get(`${dirLower}/${nameLower.slice(0, 40)}`);
      if (truncMatch) {
        matched.set(mediaPath, truncMatch);
      }
    }
  }

  return matched;
}

export interface ParsedExifMetadata {
  takenAtMs: number | null;
  lat: number | null;
  lng: number | null;
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  const end = Math.min(view.byteLength, offset + length);
  for (let i = offset; i < end; i++) {
    const byte = view.getUint8(i);
    if (byte === 0) break;
    out += String.fromCharCode(byte);
  }
  return out;
}

function readRational(view: DataView, offset: number, littleEndian: boolean): number {
  if (offset + RATIONAL_BYTE_SIZE > view.byteLength) return NaN;
  const num = view.getUint32(offset, littleEndian);
  const den = view.getUint32(offset + RATIONAL_DENOMINATOR_OFFSET, littleEndian);
  return den === 0 ? NaN : num / den;
}

function parseExifDateString(raw: string): number | null {
  // Format: "YYYY:MM:DD HH:MM:SS"
  const m = raw.trim().match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function readIfdValueOffset(
  view: DataView,
  entryOffset: number,
  tiffStart: number,
  byteCount: number,
  littleEndian: boolean,
): number {
  if (byteCount <= 4) return entryOffset + IFD_VALUE_OFFSET;
  return tiffStart + view.getUint32(entryOffset + IFD_VALUE_OFFSET, littleEndian);
}

/**
 * Minimal zero-dependency JPEG APP1 EXIF parser for DateTimeOriginal and GPS coordinates.
 */
export function parseJpegExif(buffer: ArrayBuffer): ParsedExifMetadata {
  const empty: ParsedExifMetadata = { takenAtMs: null, lat: null, lng: null };
  if (buffer.byteLength < 12) return empty;
  const view = new DataView(buffer);

  // Must start with JPEG SOI (0xFFD8)
  if (view.getUint16(0, false) !== 0xffd8) return empty;

  let offset = 2;
  let tiffStart = -1;
  while (offset + JPEG_SEGMENT_HEADER_SIZE <= view.byteLength) {
    const marker = view.getUint16(offset, false);
    offset += 2;
    if (marker === 0xffda || marker === 0xffd9) break; // SOS or EOI
    if ((marker & 0xff00) !== 0xff00) break;

    const segLength = view.getUint16(offset, false);
    if (segLength < 2 || offset + segLength > view.byteLength) break;

    if (marker === 0xffe1 && segLength >= 8) {
      const header = readAscii(view, offset + 2, 6);
      if (header === 'Exif') {
        tiffStart = offset + EXIF_TIFF_OFFSET;
        break;
      }
    }
    offset += segLength;
  }

  if (tiffStart < 0 || tiffStart + TIFF_HEADER_SIZE > view.byteLength) return empty;

  const byteOrder = view.getUint16(tiffStart, false);
  const littleEndian = byteOrder === 0x4949;
  if (!littleEndian && byteOrder !== 0x4d4d) return empty;
  if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) return empty;

  const ifd0Offset = tiffStart + view.getUint32(tiffStart + TIFF_IFD0_PTR_OFFSET, littleEndian);
  let exifIfdOffset = -1;
  let gpsIfdOffset = -1;
  let dateTimeStr: string | null = null;
  let dateTimeOriginalStr: string | null = null;

  const walkIfd = (
    ifdOffset: number,
    onTag: (tag: number, type: number, count: number, entryOffset: number) => void,
  ) => {
    if (ifdOffset < tiffStart || ifdOffset + 2 > view.byteLength) return;
    const count = view.getUint16(ifdOffset, littleEndian);
    for (let i = 0; i < count; i++) {
      const entryOffset = ifdOffset + 2 + i * IFD_ENTRY_SIZE;
      if (entryOffset + IFD_ENTRY_SIZE > view.byteLength) break;
      const tag = view.getUint16(entryOffset, littleEndian);
      const type = view.getUint16(entryOffset + 2, littleEndian);
      const valCount = view.getUint32(entryOffset + IFD_COUNT_OFFSET, littleEndian);
      onTag(tag, type, valCount, entryOffset);
    }
  };

  walkIfd(ifd0Offset, (tag, _type, count, entryOffset) => {
    if (tag === 0x8769) {
      exifIfdOffset = tiffStart + view.getUint32(entryOffset + IFD_VALUE_OFFSET, littleEndian);
    } else if (tag === 0x8825) {
      gpsIfdOffset = tiffStart + view.getUint32(entryOffset + IFD_VALUE_OFFSET, littleEndian);
    } else if (tag === 0x0132) {
      const valOffset = readIfdValueOffset(view, entryOffset, tiffStart, count, littleEndian);
      dateTimeStr = readAscii(view, valOffset, count);
    }
  });

  if (exifIfdOffset > 0) {
    walkIfd(exifIfdOffset, (tag, _type, count, entryOffset) => {
      if (tag === 0x9003) {
        const valOffset = readIfdValueOffset(view, entryOffset, tiffStart, count, littleEndian);
        dateTimeOriginalStr = readAscii(view, valOffset, count);
      }
    });
  }

  let latRef = '';
  let lngRef = '';
  let latDms: [number, number, number] | null = null;
  let lngDms: [number, number, number] | null = null;

  if (gpsIfdOffset > 0) {
    walkIfd(gpsIfdOffset, (tag, _type, count, entryOffset) => {
      if (tag === 0x0001) {
        const valOffset = readIfdValueOffset(view, entryOffset, tiffStart, count, littleEndian);
        latRef = readAscii(view, valOffset, count).toUpperCase();
      } else if (tag === 0x0003) {
        const valOffset = readIfdValueOffset(view, entryOffset, tiffStart, count, littleEndian);
        lngRef = readAscii(view, valOffset, count).toUpperCase();
      } else if (tag === 0x0002 && count >= 3) {
        const valOffset = tiffStart + view.getUint32(entryOffset + IFD_VALUE_OFFSET, littleEndian);
        latDms = [
          readRational(view, valOffset, littleEndian),
          readRational(view, valOffset + RATIONAL_BYTE_SIZE, littleEndian),
          readRational(view, valOffset + RATIONAL_BYTE_SIZE * 2, littleEndian),
        ];
      } else if (tag === 0x0004 && count >= 3) {
        const valOffset = tiffStart + view.getUint32(entryOffset + IFD_VALUE_OFFSET, littleEndian);
        lngDms = [
          readRational(view, valOffset, littleEndian),
          readRational(view, valOffset + RATIONAL_BYTE_SIZE, littleEndian),
          readRational(view, valOffset + RATIONAL_BYTE_SIZE * 2, littleEndian),
        ];
      }
    });
  }

  let lat: number | null = null;
  let lng: number | null = null;
  if (latDms && lngDms) {
    const [dLat, mLat, sLat] = latDms as [number, number, number];
    const [dLng, mLng, sLng] = lngDms as [number, number, number];
    const calcLat =
      (dLat + mLat / ARCMINUTES_PER_DEGREE + sLat / ARCSECONDS_PER_DEGREE) *
      (latRef === 'S' ? -1 : 1);
    const calcLng =
      (dLng + mLng / ARCMINUTES_PER_DEGREE + sLng / ARCSECONDS_PER_DEGREE) *
      (lngRef === 'W' ? -1 : 1);
    if (isValidCoordinate(calcLat, calcLng)) {
      lat = calcLat;
      lng = calcLng;
    }
  }

  const takenAtMs =
    (dateTimeOriginalStr ? parseExifDateString(dateTimeOriginalStr) : null) ??
    (dateTimeStr ? parseExifDateString(dateTimeStr) : null);

  return { takenAtMs, lat, lng };
}
