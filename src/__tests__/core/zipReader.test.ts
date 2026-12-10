import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractZipEntryBytes, readZipDirectory } from '../../core/zipReader.ts';

function createTestZip(entries: Array<{ name: string; content: string; deflate?: boolean }>): Blob {
  const localParts: Uint8Array<ArrayBuffer>[] = [];
  const cdParts: Uint8Array<ArrayBuffer>[] = [];
  const encoder = new TextEncoder();
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const rawBytes = encoder.encode(entry.content);
    const dataBytes = entry.deflate
      ? Uint8Array.from(deflateRawSync(rawBytes))
      : rawBytes;
    const method = entry.deflate ? 8 : 0;

    // Local file header (30 bytes + name)
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, rawBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);

    // Central directory header (46 bytes + name)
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

  return new Blob([...localParts, ...cdParts, eocd]);
}

describe('zipReader', () => {
  it('reads central directory and extracts both stored and deflated entries on demand', async () => {
    const zip = createTestZip([
      { name: 'Takeout/Photos/a.json', content: '{"title":"a.jpg"}', deflate: false },
      {
        name: 'Takeout/Photos/b.json',
        content: '{"title":"b.jpg","people":[{"name":"Alex"}]}',
        deflate: true,
      },
    ]);

    const entries = await readZipDirectory(zip);
    expect(entries.map((e) => e.name)).toEqual([
      'Takeout/Photos/a.json',
      'Takeout/Photos/b.json',
    ]);

    const decoder = new TextDecoder();
    const aBytes = await extractZipEntryBytes(zip, entries[0]!);
    const bBytes = await extractZipEntryBytes(zip, entries[1]!);

    expect(decoder.decode(aBytes)).toBe('{"title":"a.jpg"}');
    expect(decoder.decode(bBytes)).toBe('{"title":"b.jpg","people":[{"name":"Alex"}]}');
  });
});
