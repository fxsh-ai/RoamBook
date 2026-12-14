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

  // Strip `.supplemental-metadata` or any truncated prefix of `.supplemental-metadata`
  // (including a bare trailing `.` when Takeout truncates right at the dot).
  const supplemental = '.supplemental-metadata';
  const lastDot = base.lastIndexOf('.');
  if (lastDot > 0) {
    const tail = base.slice(lastDot);
    if (tail.length >= 1 && supplemental.startsWith(tail.toLowerCase())) {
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

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|heic)$/i;

function stripImageExtension(nameLower: string): string {
  return nameLower.replace(IMAGE_EXT_RE, '');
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
  const byDirAndStem = new Map<string, string | null>();

  for (const sidecarPath of sidecarPaths) {
    const { dir, name } = splitDirAndName(sidecarPath);
    const derived = deriveMediaNameFromSidecar(name);
    if (!derived) continue;
    const dirLower = dir.toLowerCase();
    const derivedLower = derived.toLowerCase();
    const key = `${dirLower}/${derivedLower}`;
    byDirAndTarget.set(key, sidecarPath);

    // Track unambiguous same-folder stems (without image extension) so cross-extension edits
    // like IMG_1234-edited.jpg still match IMG_1234.HEIC.supplemental-metadata.json.
    const stem = stripImageExtension(derivedLower);
    if (stem && stem !== derivedLower) {
      const stemKey = `${dirLower}/${stem}`;
      if (!byDirAndStem.has(stemKey)) {
        byDirAndStem.set(stemKey, sidecarPath);
      } else if (byDirAndStem.get(stemKey) !== sidecarPath) {
        byDirAndStem.set(stemKey, null);
      }
    }

    // Takeout truncates long filenames at 46 chars before appending `.json` / `.supplemental-metadata.json`.
    if (derivedLower.length >= 40) {
      const truncKey = `${dirLower}/${derivedLower.slice(0, 40)}`;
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

    // Handle `-edited` copies (e.g., IMG_1234-edited.JPG -> IMG_1234.JPG or IMG_1234.HEIC).
    const unedited = nameLower.replace(/-edited(\.[^.]+)$/, '$1');
    if (unedited !== nameLower) {
      const editedMatch = byDirAndTarget.get(`${dirLower}/${unedited}`);
      if (editedMatch) {
        matched.set(mediaPath, editedMatch);
        continue;
      }
      const uneditedStem = stripImageExtension(unedited);
      const editedStemMatch = byDirAndStem.get(`${dirLower}/${uneditedStem}`);
      if (editedStemMatch) {
        matched.set(mediaPath, editedStemMatch);
        continue;
      }
    }

    // Fallback: match without extension (some Takeout exports drop extension on truncated names,
    // or convert HEIC edits to JPG while keeping the HEIC sidecar).
    const dotIdx = nameLower.lastIndexOf('.');
    if (dotIdx > 0) {
      const noExt = nameLower.slice(0, dotIdx);
      const noExtMatch = byDirAndTarget.get(`${dirLower}/${noExt}`) ?? byDirAndStem.get(`${dirLower}/${noExt}`);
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

const EMPTY_EXIF: ParsedExifMetadata = { takenAtMs: null, lat: null, lng: null };
const ISO_BOX_HEADER_SIZE = 8;
const ISO_BOX_TYPE_OFFSET = 4;
const ISO_BOX_EXTENDED_HEADER_SIZE = 16;
const ISO_FULLBOX_EXTRA_SIZE = 4;
const INFE_V2_MIN_SIZE = 12;
const INFE_V2_TYPE_OFFSET = 8;
const INFE_V3_MIN_SIZE = 14;
const INFE_V3_TYPE_OFFSET = 10;
const ILOC_MIN_HEADER_SIZE = 8;
const ILOC_SIZE_BYTE_OFFSET = 4;
const ILOC_BASE_SIZE_BYTE_OFFSET = 5;
const ILOC_ITEMS_OFFSET = 6;
const HEIC_EXIF_OFFSET_SIZE = 4;

function parseTiffExif(view: DataView, tiffStart: number, limit = view.byteLength): ParsedExifMetadata {
  const byteLimit = Math.min(view.byteLength, limit);
  if (tiffStart < 0 || tiffStart + TIFF_HEADER_SIZE > byteLimit) return EMPTY_EXIF;

  const byteOrder = view.getUint16(tiffStart, false);
  const littleEndian = byteOrder === 0x4949;
  if (!littleEndian && byteOrder !== 0x4d4d) return EMPTY_EXIF;
  if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) return EMPTY_EXIF;

  const ifd0Offset = tiffStart + view.getUint32(tiffStart + TIFF_IFD0_PTR_OFFSET, littleEndian);
  let exifIfdOffset = -1;
  let gpsIfdOffset = -1;
  let dateTimeStr: string | null = null;
  let dateTimeOriginalStr: string | null = null;
  let dateTimeDigitizedStr: string | null = null;

  const walkIfd = (
    ifdOffset: number,
    onTag: (tag: number, type: number, count: number, entryOffset: number) => void,
  ) => {
    if (ifdOffset < tiffStart || ifdOffset + 2 > byteLimit) return;
    const count = view.getUint16(ifdOffset, littleEndian);
    for (let i = 0; i < count; i++) {
      const entryOffset = ifdOffset + 2 + i * IFD_ENTRY_SIZE;
      if (entryOffset + IFD_ENTRY_SIZE > byteLimit) break;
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
      } else if (tag === 0x9004) {
        const valOffset = readIfdValueOffset(view, entryOffset, tiffStart, count, littleEndian);
        dateTimeDigitizedStr = readAscii(view, valOffset, count);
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
    (dateTimeDigitizedStr ? parseExifDateString(dateTimeDigitizedStr) : null) ??
    (dateTimeStr ? parseExifDateString(dateTimeStr) : null);

  return { takenAtMs, lat, lng };
}

/**
 * Minimal zero-dependency JPEG APP1 EXIF parser for DateTimeOriginal and GPS coordinates.
 */
export function parseJpegExif(buffer: ArrayBuffer): ParsedExifMetadata {
  if (buffer.byteLength < 12) return EMPTY_EXIF;
  const view = new DataView(buffer);

  // Must start with JPEG SOI (0xFFD8)
  if (view.getUint16(0, false) !== 0xffd8) return EMPTY_EXIF;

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

  return parseTiffExif(view, tiffStart);
}

interface IsoBox {
  type: string;
  dataStart: number;
  end: number;
}

function readIsoBoxes(view: DataView, start: number, end: number): IsoBox[] {
  const boxes: IsoBox[] = [];
  let offset = start;
  while (offset + ISO_BOX_HEADER_SIZE <= end) {
    const rawSize = view.getUint32(offset, false);
    const type = readAscii(view, offset + ISO_BOX_TYPE_OFFSET, ISO_BOX_TYPE_OFFSET);
    let headerSize = ISO_BOX_HEADER_SIZE;
    let size = rawSize;
    if (rawSize === 1) {
      if (offset + ISO_BOX_EXTENDED_HEADER_SIZE > end) break;
      size = Number(view.getBigUint64(offset + ISO_BOX_HEADER_SIZE, false));
      headerSize = ISO_BOX_EXTENDED_HEADER_SIZE;
    } else if (rawSize === 0) {
      size = end - offset;
    }
    if (!Number.isFinite(size) || size < headerSize) break;
    const boxEnd = Math.min(end, offset + size);
    boxes.push({ type, dataStart: offset + headerSize, end: boxEnd });
    offset = boxEnd;
  }
  return boxes;
}

function readSizedUint(view: DataView, pos: number, size: number, limit: number): number | null {
  if (size === 0) return 0;
  if (pos + size > limit) return null;
  if (size === 4) return view.getUint32(pos, false);
  if (size === 8) return Number(view.getBigUint64(pos, false));
  return null;
}

function findHeicExifItemId(view: DataView, iinfBox: IsoBox): number | null {
  if (iinfBox.dataStart + ISO_FULLBOX_EXTRA_SIZE + 2 > iinfBox.end) return null;
  const version = view.getUint8(iinfBox.dataStart);
  const countSize = version === 0 ? 2 : ISO_FULLBOX_EXTRA_SIZE;
  const childrenStart = iinfBox.dataStart + ISO_FULLBOX_EXTRA_SIZE + countSize;
  for (const infe of readIsoBoxes(view, childrenStart, iinfBox.end)) {
    if (infe.type !== 'infe' || infe.dataStart + ISO_FULLBOX_EXTRA_SIZE > infe.end) continue;
    const infeVersion = view.getUint8(infe.dataStart);
    if (infeVersion === 2 && infe.dataStart + INFE_V2_MIN_SIZE <= infe.end) {
      const itemId = view.getUint16(infe.dataStart + ISO_FULLBOX_EXTRA_SIZE, false);
      if (readAscii(view, infe.dataStart + INFE_V2_TYPE_OFFSET, ISO_BOX_TYPE_OFFSET) === 'Exif') return itemId;
    } else if (infeVersion === 3 && infe.dataStart + INFE_V3_MIN_SIZE <= infe.end) {
      const itemId = view.getUint32(infe.dataStart + ISO_FULLBOX_EXTRA_SIZE, false);
      if (readAscii(view, infe.dataStart + INFE_V3_TYPE_OFFSET, ISO_BOX_TYPE_OFFSET) === 'Exif') return itemId;
    }
  }
  return null;
}

function findHeicExifRange(
  view: DataView,
  ilocBox: IsoBox,
  exifItemId: number,
): { offset: number; length: number } | null {
  if (ilocBox.dataStart + ILOC_MIN_HEADER_SIZE > ilocBox.end) return null;
  const version = view.getUint8(ilocBox.dataStart);
  const byte4 = view.getUint8(ilocBox.dataStart + ILOC_SIZE_BYTE_OFFSET);
  const byte5 = view.getUint8(ilocBox.dataStart + ILOC_BASE_SIZE_BYTE_OFFSET);
  const offsetSize = byte4 >> 4;
  const lengthSize = byte4 & 0x0f;
  const baseOffsetSize = byte5 >> 4;
  const indexSize = version === 1 || version === 2 ? byte5 & 0x0f : 0;

  let pos = ilocBox.dataStart + ILOC_ITEMS_OFFSET;
  const idSize = version < 2 ? 2 : ISO_FULLBOX_EXTRA_SIZE;
  if (pos + idSize > ilocBox.end) return null;
  const itemCount = version < 2 ? view.getUint16(pos, false) : view.getUint32(pos, false);
  pos += idSize;

  for (let i = 0; i < itemCount; i++) {
    if (pos + idSize > ilocBox.end) break;
    const itemId = version < 2 ? view.getUint16(pos, false) : view.getUint32(pos, false);
    pos += idSize;

    let constructionMethod = 0;
    if (version === 1 || version === 2) {
      if (pos + 2 > ilocBox.end) break;
      constructionMethod = view.getUint16(pos, false) & 0x0f;
      pos += 2;
    }
    if (pos + 2 > ilocBox.end) break;
    pos += 2; // data_reference_index

    const baseOffset = readSizedUint(view, pos, baseOffsetSize, ilocBox.end);
    if (baseOffset === null) break;
    pos += baseOffsetSize;

    if (pos + 2 > ilocBox.end) break;
    const extentCount = view.getUint16(pos, false);
    pos += 2;

    for (let e = 0; e < extentCount; e++) {
      if ((version === 1 || version === 2) && indexSize > 0) pos += indexSize;
      const extentOffset = readSizedUint(view, pos, offsetSize, ilocBox.end);
      if (extentOffset === null) return null;
      pos += offsetSize;
      const extentLength = readSizedUint(view, pos, lengthSize, ilocBox.end);
      if (extentLength === null) return null;
      pos += lengthSize;

      if (itemId === exifItemId && constructionMethod === 0 && e === 0 && extentLength > HEIC_EXIF_OFFSET_SIZE) {
        return { offset: baseOffset + extentOffset, length: extentLength };
      }
    }
  }
  return null;
}

/**
 * Minimal zero-dependency HEIC/HEIF ISO BMFF EXIF parser for DateTimeOriginal and GPS coordinates.
 */
export function parseHeicExif(buffer: ArrayBuffer): ParsedExifMetadata {
  if (buffer.byteLength < ISO_BOX_HEADER_SIZE) return EMPTY_EXIF;
  const view = new DataView(buffer);
  const topBoxes = readIsoBoxes(view, 0, view.byteLength);
  if (topBoxes[0]?.type !== 'ftyp') return EMPTY_EXIF;

  const metaBox = topBoxes.find((box) => box.type === 'meta');
  if (!metaBox || metaBox.dataStart + ISO_FULLBOX_EXTRA_SIZE > metaBox.end) return EMPTY_EXIF;

  const metaChildren = readIsoBoxes(view, metaBox.dataStart + ISO_FULLBOX_EXTRA_SIZE, metaBox.end);
  const iinfBox = metaChildren.find((box) => box.type === 'iinf');
  const ilocBox = metaChildren.find((box) => box.type === 'iloc');
  if (!iinfBox || !ilocBox) return EMPTY_EXIF;

  const exifItemId = findHeicExifItemId(view, iinfBox);
  if (exifItemId === null) return EMPTY_EXIF;

  const range = findHeicExifRange(view, ilocBox, exifItemId);
  if (!range || range.offset + HEIC_EXIF_OFFSET_SIZE > view.byteLength) return EMPTY_EXIF;

  // ISO 23008-12 Exif item begins with a 4-byte offset from after that field to the TIFF header.
  const tiffRelOffset = view.getUint32(range.offset, false);
  const tiffStart = range.offset + HEIC_EXIF_OFFSET_SIZE + tiffRelOffset;
  const exifEnd = Math.min(view.byteLength, range.offset + range.length);
  return parseTiffExif(view, tiffStart, exifEnd);
}

/** Parses EXIF timestamp and GPS from JPEG or HEIC/HEIF image bytes. */
export function parseImageExif(fileName: string, buffer: ArrayBuffer): ParsedExifMetadata {
  if (/\.jpe?g$/i.test(fileName)) return parseJpegExif(buffer);
  if (/\.heic$/i.test(fileName)) return parseHeicExif(buffer);
  return EMPTY_EXIF;
}
