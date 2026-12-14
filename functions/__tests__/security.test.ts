import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCookie } from '../api/_lib/auth.ts';
import type { Env } from '../api/_lib/env.ts';
import { verifySameOrigin } from '../api/_lib/http.ts';
import {
  MAX_D1_PHOTO_BYTES,
  detectVerifiedImageMime,
  fetchGooglePhotosMediaBytes,
  isAllowedGooglePhotosMediaUrl,
} from '../api/_lib/uploadValidation.ts';

describe('uploadValidation magic-byte verification', () => {
  it('accepts valid JPEG, PNG, and WebP magic bytes', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);

    expect(detectVerifiedImageMime(jpeg)).toBe('image/jpeg');
    expect(detectVerifiedImageMime(png)).toBe('image/png');
    expect(detectVerifiedImageMime(webp)).toBe('image/webp');
  });

  it('rejects disguised HTML/SVG or truncated payloads', () => {
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(detectVerifiedImageMime(html)).toBeNull();
    expect(detectVerifiedImageMime(svg)).toBeNull();
    expect(detectVerifiedImageMime(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });
});

describe('SSRF allowlist for Google Photos media URLs', () => {
  it('allows https googleusercontent.com URLs only', () => {
    expect(
      isAllowedGooglePhotosMediaUrl('https://lh3.googleusercontent.com/lr/abc123=w1600-h1600'),
    ).toBe(true);
    expect(
      isAllowedGooglePhotosMediaUrl('https://lh6.googleusercontent.com/photo'),
    ).toBe(true);
  });

  it('blocks http, metadata IPs, localhost, and lookalike domains', () => {
    expect(isAllowedGooglePhotosMediaUrl('http://lh3.googleusercontent.com/a')).toBe(false);
    expect(isAllowedGooglePhotosMediaUrl('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedGooglePhotosMediaUrl('https://localhost:8788/api/auth/me')).toBe(false);
    expect(
      isAllowedGooglePhotosMediaUrl('https://lh3.googleusercontent.com.evil.com/img'),
    ).toBe(false);
    expect(
      isAllowedGooglePhotosMediaUrl('https://user:pass@lh3.googleusercontent.com/img'),
    ).toBe(false);
  });
});

describe('CSRF same-origin enforcement and cookie parsing', () => {
  const fakeEnv = { APP_ORIGIN: 'http://localhost:8788' } as Env;

  it('allows GET requests and same-origin POSTs, rejects cross-origin POSTs', () => {
    const getReq = new Request('http://localhost:8788/api/trips', { method: 'GET' });
    expect(verifySameOrigin(getReq, fakeEnv)).toBeNull();

    const sameOriginPost = new Request('http://localhost:8788/api/trips', {
      method: 'POST',
      headers: { Origin: 'http://localhost:8788' },
    });
    expect(verifySameOrigin(sameOriginPost, fakeEnv)).toBeNull();

    const evilPost = new Request('http://localhost:8788/api/trips', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    });
    expect(verifySameOrigin(evilPost, fakeEnv)?.status).toBe(403);
  });

  it('extracts named cookie accurately', () => {
    expect(parseCookie('a=1; roambook_session=tok%2F123; b=2', 'roambook_session')).toBe('tok/123');
    expect(parseCookie('a=1', 'roambook_session')).toBeNull();
  });
});

describe('fetchGooglePhotosMediaBytes D1 size fallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function makeJpegPayload(byteLength: number): Uint8Array {
    const buf = new Uint8Array(byteLength);
    buf[0] = 0xff;
    buf[1] = 0xd8;
    buf[2] = 0xff;
    buf[3] = 0xe0;
    return buf;
  }

  it('falls back to smaller dimensions when fetched bytes exceed MAX_D1_PHOTO_BYTES', async () => {
    const requestedUrls: string[] = [];
    const oversizedFirst = makeJpegPayload(MAX_D1_PHOTO_BYTES + 100);
    const fitsFallback = makeJpegPayload(2048);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        const body = url.includes('=w1600-h1600') ? oversizedFirst : fitsFallback;
        return new Response(body, { status: 200 });
      }),
    );

    const result = await fetchGooglePhotosMediaBytes(
      'https://lh3.googleusercontent.com/lr/photo',
      'token',
    );
    expect(requestedUrls).toEqual([
      'https://lh3.googleusercontent.com/lr/photo=w1600-h1600',
      'https://lh3.googleusercontent.com/lr/photo=w1000-h1000',
    ]);
    expect(result.mimeType).toBe('image/jpeg');
    expect(result.bytes.byteLength).toBe(2048);
  });

  it('throws a clear error when even the smallest fallback still exceeds MAX_D1_PHOTO_BYTES', async () => {
    const oversized = makeJpegPayload(MAX_D1_PHOTO_BYTES + 512);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(oversized, { status: 200 })),
    );

    await expect(
      fetchGooglePhotosMediaBytes('https://lh3.googleusercontent.com/lr/photo', 'token'),
    ).rejects.toThrow(/D1 size limit/i);
  });
});
