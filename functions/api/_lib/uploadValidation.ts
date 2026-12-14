export const MAX_COMPRESSED_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB cap
/** Stay safely under Cloudflare D1's 1 MB bound-parameter limit when storing photo blobs in D1. */
export const MAX_D1_PHOTO_BYTES = 900 * 1024;
const DEFAULT_MAX_DIMENSION = 1600;
const FALLBACK_DIMENSIONS = [1000, 720] as const;
const MAX_REDIRECTS = 3;

export type VerifiedImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

/**
 * Verifies actual image magic bytes instead of trusting client extensions or MIME headers.
 */
export function detectVerifiedImageMime(bytes: Uint8Array): VerifiedImageMime | null {
  if (bytes.byteLength < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

const ALLOWED_GOOGLE_MEDIA_HOSTS = new Set([
  'lh3.googleusercontent.com',
  'lh4.googleusercontent.com',
  'lh5.googleusercontent.com',
  'lh6.googleusercontent.com',
]);

/**
 * SSRF guard: strictly allowlists Google Photos media CDN hosts before server-side fetch.
 */
export function isAllowedGooglePhotosMediaUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_GOOGLE_MEDIA_HOSTS.has(host)) return true;
  if (host.endsWith('.googleusercontent.com') && !host.startsWith('.')) return true;
  return false;
}

/**
 * Fetches a Google Photos Picker media item using an SSRF-safe host allowlist and manual redirect checks.
 */
export async function fetchGooglePhotosMediaBytes(
  baseUrl: string,
  accessToken: string,
  maxDimension = DEFAULT_MAX_DIMENSION,
): Promise<{ bytes: Uint8Array; mimeType: VerifiedImageMime }> {
  // Append Google Photos resize parameters so we pull web-sized bytes directly instead of 10MB originals.
  const targetUrl = `${baseUrl}=w${maxDimension}-h${maxDimension}`;
  if (!isAllowedGooglePhotosMediaUrl(targetUrl)) {
    throw new Error('Disallowed media URL host');
  }

  let currentUrl = targetUrl;
  let redirects = 0;

  while (redirects <= MAX_REDIRECTS) {
    const res = await fetch(currentUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('Location');
      if (!location || !isAllowedGooglePhotosMediaUrl(location)) {
        throw new Error('Blocked redirect to non-allowlisted host');
      }
      currentUrl = location;
      redirects += 1;
      continue;
    }

    if (!res.ok) {
      throw new Error(`Google Photos media fetch failed (${res.status})`);
    }

    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) {
      throw new Error('Fetched photo is empty');
    }
    if (buf.byteLength > MAX_D1_PHOTO_BYTES) {
      const nextDimension = FALLBACK_DIMENSIONS.find((dim) => dim < maxDimension);
      if (nextDimension !== undefined) {
        return fetchGooglePhotosMediaBytes(baseUrl, accessToken, nextDimension);
      }
      throw new Error(`Fetched photo exceeded D1 size limit (${MAX_D1_PHOTO_BYTES} bytes)`);
    }
    const bytes = new Uint8Array(buf);
    const mimeType = detectVerifiedImageMime(bytes);
    if (!mimeType) {
      throw new Error('Fetched media is not a supported JPEG/PNG/WebP image');
    }
    return { bytes, mimeType };
  }

  throw new Error('Too many redirects fetching Google Photos media');
}
