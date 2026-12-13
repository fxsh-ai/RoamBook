import { describe, expect, it } from 'vitest';
import type { Env } from '../api/_lib/env.ts';
import { onRequestGet as getPhotoImage } from '../api/photos/[id]/image.ts';
import { onRequestPost as uploadTripPhoto } from '../api/trips/[id]/photos.ts';

interface CapturedStatement {
  sql: string;
  args: unknown[];
}

function createFakeDb(options: {
  tripExists?: boolean;
  existingPhotoId?: string | null;
  imageRow?: {
    id: string;
    user_id: string;
    mime_type: string;
    data: ArrayBuffer | number[] | Uint8Array | null;
  } | null;
}) {
  const batches: CapturedStatement[][] = [];

  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        sql,
        args,
        bind(...values: unknown[]) {
          args = values;
          stmt.args = values;
          return stmt;
        },
        async first() {
          if (sql.includes('FROM sessions s')) {
            return {
              token_hash: 'hash',
              user_id: 'user-1',
              google_access_token: null,
              google_refresh_token: null,
              google_token_expires_at: null,
              email: 'test@example.com',
              name: 'Test User',
              avatar_url: null,
              home_bases_json: '[]',
              person_aliases_json: '[]',
            };
          }
          if (sql.includes('FROM trips WHERE id = ?')) {
            return options.tripExists ? { id: 'trip-1' } : null;
          }
          if (sql.includes('FROM photos WHERE user_id = ?')) {
            return options.existingPhotoId ? { id: options.existingPhotoId } : null;
          }
          if (sql.includes('FROM photos p')) {
            return options.imageRow ?? null;
          }
          return null;
        },
        async run() {
          return { success: true };
        },
      };
      return stmt;
    },
    async batch(statements: CapturedStatement[]) {
      batches.push(statements.map((s) => ({ sql: s.sql, args: s.args })));
      return statements.map(() => ({ success: true }));
    },
  } as unknown as D1Database;

  return { db, batches };
}

function createContext(request: Request, env: Env, params: Record<string, string>) {
  return {
    request,
    env,
    params,
  } as unknown as Parameters<typeof uploadTripPhoto>[0];
}

describe('D1 photo blob storage', () => {
  it('stores uploaded photo metadata and bytes atomically in D1 without R2', async () => {
    const { db, batches } = createFakeDb({ tripExists: true });
    const env = { DB: db, APP_ORIGIN: 'http://localhost:8788' } as Env;
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);

    const form = new FormData();
    form.set('file', new File([jpegBytes], 'trip.jpg', { type: 'image/jpeg' }));
    form.set(
      'metadata',
      JSON.stringify({
        externalId: 'ext-1',
        fileName: 'trip.jpg',
        source: 'takeout',
        takenAtMs: 1700000000000,
      }),
    );

    const request = new Request('http://localhost:8788/api/trips/trip-1/photos', {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:8788',
        Cookie: 'roambook_session=valid-token',
      },
      body: form,
    });

    const response = await uploadTripPhoto(createContext(request, env, { id: 'trip-1' }));
    expect(response.status).toBe(201);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(2);
    expect(batches[0]?.[0]?.sql).toContain('INSERT INTO photos');
    expect(batches[0]?.[1]?.sql).toContain('INSERT INTO photo_blobs');
    expect(batches[0]?.[1]?.args[1]).toBe('image/jpeg');
    expect(batches[0]?.[1]?.args[2]).toEqual(jpegBytes);
  });

  it('streams photo bytes from D1 photo_blobs when returned as number[]', async () => {
    const raw = [0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6];
    const { db } = createFakeDb({
      imageRow: {
        id: 'photo-1',
        user_id: 'user-1',
        mime_type: 'image/jpeg',
        data: raw,
      },
    });
    const env = { DB: db, APP_ORIGIN: 'http://localhost:8788' } as Env;

    const request = new Request('http://localhost:8788/api/photos/photo-1/image', {
      method: 'GET',
      headers: { Cookie: 'roambook_session=valid-token' },
    });

    const response = await getPhotoImage(createContext(request, env, { id: 'photo-1' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/jpeg');
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual(raw);
  });

  it('returns 404 when photo metadata exists without a blob row', async () => {
    const { db } = createFakeDb({
      imageRow: {
        id: 'photo-2',
        user_id: 'user-1',
        mime_type: 'image/jpeg',
        data: null,
      },
    });
    const env = { DB: db, APP_ORIGIN: 'http://localhost:8788' } as Env;

    const request = new Request('http://localhost:8788/api/photos/photo-2/image', {
      method: 'GET',
      headers: { Cookie: 'roambook_session=valid-token' },
    });

    const response = await getPhotoImage(createContext(request, env, { id: 'photo-2' }));
    expect(response.status).toBe(404);
  });
});
