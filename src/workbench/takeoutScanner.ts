import type { HomeBase, LatLng } from '../core/geo.ts';
import {
  matchTakeoutMediaToSidecars,
  parseJpegExif,
  parseTakeoutSidecarJson,
} from '../core/takeoutParser.ts';
import {
  clusterPhotosIntoTrips,
  type PhotoCandidateInput,
  type TripClusteringResult,
} from '../core/tripClusterer.ts';
import {
  extractZipEntryBytes,
  readZipDirectory,
  type ZipEntryInfo,
} from '../core/zipReader.ts';

const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|heic)$/i;
const PROGRESS_REPORT_INTERVAL = 25;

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
  scanDurationMs: number;
  clustering: TripClusteringResult;
  sourcesById: Map<string, ScannedPhotoSource>;
}

export interface ScanProgress {
  phase: string;
  done: number;
  total: number;
}

function makeExternalId(path: string, takenAtMs: number): string {
  return `${path.toLowerCase()}::${takenAtMs}`;
}

/**
 * Scans a selected folder (e.g. extracted Google Takeout or local photos folder) entirely in the browser.
 * Reads `.json` sidecars first, falls back to JPEG EXIF headers (first 128 KB only) if no sidecar exists,
 * and filters out all home photos before anything ever touches the backend.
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

  const mediaPaths = [...mediaByPath.keys()];
  const sidecarMatches = matchTakeoutMediaToSidecars(mediaPaths, [...sidecarByPath.keys()]);

  const candidates: PhotoCandidateInput[] = [];
  const sourcesById = new Map<string, ScannedPhotoSource>();
  let exifFallbackCount = 0;

  for (const [index, [mediaPath, mediaFile]] of [...mediaByPath].entries()) {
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

    if ((lat === null || takenAtMs === null) && /\.jpe?g$/i.test(mediaFile.name)) {
      const headBuf = await mediaFile.slice(0, 131072).arrayBuffer();
      const exif = parseJpegExif(headBuf);
      if (exif.lat !== null && exif.lng !== null && lat === null) {
        lat = exif.lat;
        lng = exif.lng;
        exifFallbackCount += 1;
      }
      if (exif.takenAtMs !== null && takenAtMs === null) {
        takenAtMs = exif.takenAtMs;
      }
    }

    const finalTakenAt = takenAtMs ?? mediaFile.lastModified;
    const id = makeExternalId(mediaPath, finalTakenAt);
    candidates.push({
      id,
      fileName: mediaFile.name,
      takenAtMs: finalTakenAt,
      lat,
      lng,
      people,
    });
    sourcesById.set(id, {
      id,
      fileName: mediaFile.name,
      readBlob: async () => mediaFile,
    });

    if (
      onProgress &&
      (index % PROGRESS_REPORT_INTERVAL === 0 || index === mediaPaths.length - 1)
    ) {
      onProgress({ phase: 'Scanning metadata', done: index + 1, total: mediaPaths.length });
    }
  }

  const clustering = clusterPhotosIntoTrips(candidates, homeBases, { knownTripPlaces });

  return {
    mode: 'folder',
    totalImageFiles: mediaPaths.length,
    sidecarsMatched: sidecarMatches.size,
    exifFallbackCount,
    scanDurationMs: Math.round(performance.now() - startedAt),
    clustering,
    sourcesById,
  };
}

/**
 * Scans a Google Takeout `.zip` archive by reading only the central directory and decompressing
 * only the tiny `.json` sidecar files. Image bytes are never decompressed unless they belong to a trip.
 */
export async function scanTakeoutZipForTrips(
  zipFile: File,
  homeBases: readonly HomeBase[],
  knownTripPlaces: readonly LatLng[] = [],
  onProgress?: (progress: ScanProgress) => void,
): Promise<TakeoutScanReport> {
  const startedAt = performance.now();
  onProgress?.({ phase: 'Reading ZIP central directory', done: 0, total: 1 });
  const entries = await readZipDirectory(zipFile);

  const mediaByPath = new Map<string, ZipEntryInfo>();
  const sidecarByPath = new Map<string, ZipEntryInfo>();

  for (const entry of entries) {
    if (entry.name.toLowerCase().endsWith('.json')) {
      sidecarByPath.set(entry.name, entry);
    } else if (IMAGE_EXTENSIONS.test(entry.name)) {
      mediaByPath.set(entry.name, entry);
    }
  }

  const mediaPaths = [...mediaByPath.keys()];
  const sidecarMatches = matchTakeoutMediaToSidecars(mediaPaths, [...sidecarByPath.keys()]);
  const decoder = new TextDecoder('utf-8');

  const candidates: PhotoCandidateInput[] = [];
  const sourcesById = new Map<string, ScannedPhotoSource>();

  for (const [index, [mediaPath, mediaEntry]] of [...mediaByPath].entries()) {
    const sidecarPath = sidecarMatches.get(mediaPath);

    let takenAtMs: number | null = null;
    let lat: number | null = null;
    let lng: number | null = null;
    let people: string[] = [];

    if (sidecarPath) {
      const sidecarEntry = sidecarByPath.get(sidecarPath);
      if (sidecarEntry) {
        const bytes = await extractZipEntryBytes(zipFile, sidecarEntry);
        const parsed = parseTakeoutSidecarJson(decoder.decode(bytes));
        if (parsed) {
          takenAtMs = parsed.takenAtMs;
          lat = parsed.lat;
          lng = parsed.lng;
          people = parsed.people;
        }
      }
    }

    const finalTakenAt = takenAtMs ?? Date.now();
    const id = makeExternalId(mediaPath, finalTakenAt);
    const fileName = mediaPath.split('/').pop() ?? mediaPath;
    candidates.push({
      id,
      fileName,
      takenAtMs: finalTakenAt,
      lat,
      lng,
      people,
    });
    sourcesById.set(id, {
      id,
      fileName,
      readBlob: async () => {
        const bytes = await extractZipEntryBytes(zipFile, mediaEntry);
        return new Blob([Uint8Array.from(bytes)]);
      },
    });

    if (
      onProgress &&
      (index % PROGRESS_REPORT_INTERVAL === 0 || index === mediaPaths.length - 1)
    ) {
      onProgress({ phase: 'Scanning ZIP sidecars', done: index + 1, total: mediaPaths.length });
    }
  }

  const clustering = clusterPhotosIntoTrips(candidates, homeBases, { knownTripPlaces });

  return {
    mode: 'zip',
    totalImageFiles: mediaPaths.length,
    sidecarsMatched: sidecarMatches.size,
    exifFallbackCount: 0,
    scanDurationMs: Math.round(performance.now() - startedAt),
    clustering,
    sourcesById,
  };
}
