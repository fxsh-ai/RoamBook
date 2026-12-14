import type { HomeBase, LatLng } from './geo.ts';
import { inferHomeBase } from './homeInference.ts';
import {
  matchTakeoutMediaToSidecars,
  parseImageExif,
  parseTakeoutSidecarJson,
} from './takeoutParser.ts';
import {
  clusterPhotosIntoTrips,
  type PhotoCandidateInput,
  type TripClusteringResult,
} from './tripClusterer.ts';
import {
  extractZipEntryBytes,
  readZipDirectory,
  type ZipEntryInfo,
} from './zipReader.ts';

const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|heic)$/i;
const UNSUPPORTED_ARCHIVE_EXTENSIONS = /\.(tgz|tar(\.gz)?)$/i;
const EXIF_HEADER_BYTES = 131_072;
const MAX_EXTERNAL_ID_NAME_LEN = 180;
const PROGRESS_REPORT_INTERVAL = 25;
const EXIF_FALLBACK_EXTENSIONS = /\.(jpe?g|heic)$/i;
const MAX_ZIP_EXIF_BYTES = 25_000_000;

export class UnsupportedTakeoutArchiveError extends Error {
  readonly fileName: string;

  constructor(fileName: string) {
    super('Choose .zip when exporting from Takeout');
    this.name = 'UnsupportedTakeoutArchiveError';
    this.fileName = fileName;
  }
}

export interface ScannedPhotoSource {
  id: string;
  fileName: string;
  readBlob: () => Promise<Blob>;
}

export interface TakeoutScanReport {
  mode: 'folder' | 'zip';
  totalImageFiles: number;
  sidecarsMatched: number;
  exifFallbackCount: number;
  duplicatePhotosSkipped: number;
  missingTimestampCount: number;
  inferredHome: HomeBase | null;
  scanDurationMs: number;
  clustering: TripClusteringResult;
  sourcesById: Map<string, ScannedPhotoSource>;
}

export interface ScanProgress {
  phase: string;
  done: number;
  total: number;
}

/**
 * Builds a path-independent external photo ID so identical copies across Takeout album
 * folders, year folders, and future exports deduplicate cleanly.
 */
export function makePhotoExternalId(fileName: string, takenAtMs: number): string {
  const base = (fileName.replace(/\\/g, '/').split('/').pop() ?? fileName).trim().toLowerCase();
  const safeName =
    base.length > MAX_EXTERNAL_ID_NAME_LEN ? base.slice(0, MAX_EXTERNAL_ID_NAME_LEN) : base;
  return `${safeName}::${takenAtMs}`;
}

interface CandidateCollector {
  candidatesById: Map<string, PhotoCandidateInput>;
  sourcesById: Map<string, ScannedPhotoSource>;
  duplicatePhotosSkipped: number;
  missingTimestampCount: number;
}

function createCollector(): CandidateCollector {
  return {
    candidatesById: new Map(),
    sourcesById: new Map(),
    duplicatePhotosSkipped: 0,
    missingTimestampCount: 0,
  };
}

function mergePeople(existing: string[], incoming: readonly string[]): void {
  if (incoming.length === 0) return;
  const seen = new Set(existing.map((name) => name.toLowerCase()));
  for (const name of incoming) {
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      existing.push(name);
    }
  }
}

function recordPhotoCandidate(
  collector: CandidateCollector,
  input: {
    fileName: string;
    takenAtMs: number | null;
    lat: number | null;
    lng: number | null;
    people: string[];
    readBlob: () => Promise<Blob>;
  },
): void {
  if (input.takenAtMs === null || !Number.isFinite(input.takenAtMs)) {
    collector.missingTimestampCount += 1;
    return;
  }

  const id = makePhotoExternalId(input.fileName, input.takenAtMs);
  const existing = collector.candidatesById.get(id);
  if (existing) {
    collector.duplicatePhotosSkipped += 1;
    if (existing.lat === null && input.lat !== null && input.lng !== null) {
      existing.lat = input.lat;
      existing.lng = input.lng;
    }
    mergePeople(existing.people, input.people);
    return;
  }

  collector.candidatesById.set(id, {
    id,
    fileName: input.fileName,
    takenAtMs: input.takenAtMs,
    lat: input.lat,
    lng: input.lng,
    people: [...input.people],
  });
  collector.sourcesById.set(id, {
    id,
    fileName: input.fileName,
    readBlob: input.readBlob,
  });
}

function buildScanReport(params: {
  mode: 'folder' | 'zip';
  totalImageFiles: number;
  sidecarsMatched: number;
  exifFallbackCount: number;
  startedAt: number;
  collector: CandidateCollector;
  homeBases: readonly HomeBase[];
  knownTripPlaces: readonly LatLng[];
}): TakeoutScanReport {
  const candidates = [...params.collector.candidatesById.values()];
  const inferredHome = params.homeBases.length === 0 ? inferHomeBase(candidates) : null;
  const effectiveHomeBases =
    params.homeBases.length > 0 ? params.homeBases : inferredHome ? [inferredHome] : [];
  const clustering = clusterPhotosIntoTrips(candidates, effectiveHomeBases, {
    knownTripPlaces: params.knownTripPlaces,
  });

  return {
    mode: params.mode,
    totalImageFiles: params.totalImageFiles,
    sidecarsMatched: params.sidecarsMatched,
    exifFallbackCount: params.exifFallbackCount,
    duplicatePhotosSkipped: params.collector.duplicatePhotosSkipped,
    missingTimestampCount: params.collector.missingTimestampCount,
    inferredHome,
    scanDurationMs: Math.round(performance.now() - params.startedAt),
    clustering,
    sourcesById: params.collector.sourcesById,
  };
}

/**
 * Scans a selected folder (e.g. extracted Google Takeout or local photos folder) entirely in the browser.
 * Reads `.json` sidecars first, falls back to JPEG EXIF headers (first 128 KB only) if no sidecar exists,
 * excludes photos with no timestamp, deduplicates album/year copies, and clusters trips locally.
 */
export async function scanFolderForTrips(
  files: FileList | readonly File[],
  homeBases: readonly HomeBase[],
  knownTripPlaces: readonly LatLng[] = [],
  onProgress?: (progress: ScanProgress) => void,
): Promise<TakeoutScanReport> {
  const startedAt = performance.now();
  const fileArray = Array.from(files);

  const mediaByPath = new Map<string, File>();
  const sidecarByPath = new Map<string, File>();

  for (const file of fileArray) {
    const relPath =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (relPath.toLowerCase().endsWith('.json')) {
      sidecarByPath.set(relPath, file);
    } else if (IMAGE_EXTENSIONS.test(relPath)) {
      mediaByPath.set(relPath, file);
    }
  }

  const mediaEntries = [...mediaByPath.entries()];
  const sidecarMatches = matchTakeoutMediaToSidecars(
    mediaEntries.map(([path]) => path),
    [...sidecarByPath.keys()],
  );

  const collector = createCollector();
  let exifFallbackCount = 0;

  for (const [index, [mediaPath, mediaFile]] of mediaEntries.entries()) {
    const sidecarPath = sidecarMatches.get(mediaPath);

    let takenAtMs: number | null = null;
    let lat: number | null = null;
    let lng: number | null = null;
    let people: string[] = [];

    if (sidecarPath) {
      const sidecarFile = sidecarByPath.get(sidecarPath);
      if (sidecarFile) {
        const parsed = parseTakeoutSidecarJson(await sidecarFile.text());
        if (parsed) {
          takenAtMs = parsed.takenAtMs;
          lat = parsed.lat;
          lng = parsed.lng;
          people = parsed.people;
        }
      }
    }

    if (
      (lat === null || takenAtMs === null) &&
      EXIF_FALLBACK_EXTENSIONS.test(mediaFile.name) &&
      mediaFile.size <= MAX_ZIP_EXIF_BYTES
    ) {
      const exifBuf = /\.heic$/i.test(mediaFile.name)
        ? await mediaFile.arrayBuffer()
        : await mediaFile.slice(0, EXIF_HEADER_BYTES).arrayBuffer();
      const exif = parseImageExif(mediaFile.name, exifBuf);
      if (exif.lat !== null && exif.lng !== null && lat === null) {
        lat = exif.lat;
        lng = exif.lng;
        exifFallbackCount += 1;
      }
      if (exif.takenAtMs !== null && takenAtMs === null) {
        takenAtMs = exif.takenAtMs;
      }
    }

    recordPhotoCandidate(collector, {
      fileName: mediaFile.name,
      takenAtMs,
      lat,
      lng,
      people,
      readBlob: async () => mediaFile,
    });

    if (
      onProgress &&
      (index % PROGRESS_REPORT_INTERVAL === 0 || index === mediaEntries.length - 1)
    ) {
      onProgress({ phase: 'Scanning metadata', done: index + 1, total: mediaEntries.length });
    }
  }

  return buildScanReport({
    mode: 'folder',
    totalImageFiles: mediaEntries.length,
    sidecarsMatched: sidecarMatches.size,
    exifFallbackCount,
    startedAt,
    collector,
    homeBases,
    knownTripPlaces,
  });
}

interface ZipEntryRef {
  zipFile: File;
  entry: ZipEntryInfo;
}

async function readZipEntryExif(fileName: string, mediaRef: ZipEntryRef) {
  try {
    const bytes = await extractZipEntryBytes(mediaRef.zipFile, mediaRef.entry);
    const exifBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return parseImageExif(fileName, exifBuf as ArrayBuffer);
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err;
    return null;
  }
}

function normalizeZipFiles(input: File | FileList | readonly File[]): File[] {
  if (input instanceof File) return [input];
  return Array.from(input);
}

/**
 * Scans one or more Google Takeout `.zip` archive parts by reading all central directories first,
 * matching `.json` sidecars across parts, deduplicating album/year copies, and clustering once.
 * Throws `UnsupportedTakeoutArchiveError` if any `.tgz`/`.tar`/`.tar.gz` archive is selected.
 */
export async function scanTakeoutZipsForTrips(
  zipFiles: File | FileList | readonly File[],
  homeBases: readonly HomeBase[],
  knownTripPlaces: readonly LatLng[] = [],
  onProgress?: (progress: ScanProgress) => void,
): Promise<TakeoutScanReport> {
  const startedAt = performance.now();
  const archiveList = normalizeZipFiles(zipFiles);

  for (const file of archiveList) {
    if (UNSUPPORTED_ARCHIVE_EXTENSIONS.test(file.name)) {
      throw new UnsupportedTakeoutArchiveError(file.name);
    }
  }

  const mediaByPath = new Map<string, ZipEntryRef>();
  const sidecarByPath = new Map<string, ZipEntryRef>();

  for (const [index, zipFile] of archiveList.entries()) {
    onProgress?.({
      phase: 'Reading ZIP central directories',
      done: index,
      total: archiveList.length,
    });
    const entries = await readZipDirectory(zipFile);
    for (const entry of entries) {
      if (entry.name.toLowerCase().endsWith('.json')) {
        if (!sidecarByPath.has(entry.name)) {
          sidecarByPath.set(entry.name, { zipFile, entry });
        }
      } else if (IMAGE_EXTENSIONS.test(entry.name)) {
        if (!mediaByPath.has(entry.name)) {
          mediaByPath.set(entry.name, { zipFile, entry });
        }
      }
    }
    onProgress?.({
      phase: 'Reading ZIP central directories',
      done: index + 1,
      total: archiveList.length,
    });
  }

  const mediaEntries = [...mediaByPath.entries()];
  const sidecarMatches = matchTakeoutMediaToSidecars(
    mediaEntries.map(([path]) => path),
    [...sidecarByPath.keys()],
  );
  const decoder = new TextDecoder('utf-8');
  const collector = createCollector();
  let exifFallbackCount = 0;

  for (const [index, [mediaPath, mediaRef]] of mediaEntries.entries()) {
    const sidecarPath = sidecarMatches.get(mediaPath);

    let takenAtMs: number | null = null;
    let lat: number | null = null;
    let lng: number | null = null;
    let people: string[] = [];

    if (sidecarPath) {
      const sidecarRef = sidecarByPath.get(sidecarPath);
      if (sidecarRef) {
        const bytes = await extractZipEntryBytes(sidecarRef.zipFile, sidecarRef.entry);
        const parsed = parseTakeoutSidecarJson(decoder.decode(bytes));
        if (parsed) {
          takenAtMs = parsed.takenAtMs;
          lat = parsed.lat;
          lng = parsed.lng;
          people = parsed.people;
        }
      }
    }

    const fileName = mediaPath.split('/').pop() ?? mediaPath;
    if (
      (lat === null || takenAtMs === null) &&
      EXIF_FALLBACK_EXTENSIONS.test(fileName) &&
      mediaRef.entry.uncompressedSize <= MAX_ZIP_EXIF_BYTES
    ) {
      const exif = await readZipEntryExif(fileName, mediaRef);
      if (exif) {
        if (exif.lat !== null && exif.lng !== null && lat === null) {
          lat = exif.lat;
          lng = exif.lng;
          exifFallbackCount += 1;
        }
        if (exif.takenAtMs !== null && takenAtMs === null) {
          takenAtMs = exif.takenAtMs;
        }
      }
    }

    recordPhotoCandidate(collector, {
      fileName,
      takenAtMs,
      lat,
      lng,
      people,
      readBlob: async () => {
        const bytes = await extractZipEntryBytes(mediaRef.zipFile, mediaRef.entry);
        return new Blob([Uint8Array.from(bytes)]);
      },
    });

    if (
      onProgress &&
      (index % PROGRESS_REPORT_INTERVAL === 0 || index === mediaEntries.length - 1)
    ) {
      onProgress({ phase: 'Scanning ZIP sidecars', done: index + 1, total: mediaEntries.length });
    }
  }

  return buildScanReport({
    mode: 'zip',
    totalImageFiles: mediaEntries.length,
    sidecarsMatched: sidecarMatches.size,
    exifFallbackCount,
    startedAt,
    collector,
    homeBases,
    knownTripPlaces,
  });
}
