export interface ZipEntryInfo {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;

/**
 * Reads only the ZIP central directory from a File/Blob without loading the full archive into RAM.
 * Supports both standard ZIP and ZIP64 (required for Google Takeout exports > 4 GB).
 */
export async function readZipDirectory(file: Blob): Promise<ZipEntryInfo[]> {
  const tailSize = Math.min(file.size, 65557);
  const tailStart = file.size - tailSize;
  const tailBuf = await file.slice(tailStart, file.size).arrayBuffer();
  const tailView = new DataView(tailBuf);

  let eocdOffset = -1;
  for (let i = tailBuf.byteLength - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory not found');
  }

  let cdSize = tailView.getUint32(eocdOffset + 12, true);
  let cdOffset = tailView.getUint32(eocdOffset + 16, true);
  let entryCount = tailView.getUint16(eocdOffset + 10, true);

  // Check for ZIP64 locator immediately before EOCD.
  if (
    (cdOffset === 0xffffffff || cdSize === 0xffffffff || entryCount === 0xffff) &&
    eocdOffset >= 20 &&
    tailView.getUint32(eocdOffset - 20, true) === ZIP64_EOCD_LOCATOR_SIG
  ) {
    const zip64EocdOffset = Number(tailView.getBigUint64(eocdOffset - 12, true));
    const z64Buf = await file.slice(zip64EocdOffset, zip64EocdOffset + 56).arrayBuffer();
    const z64View = new DataView(z64Buf);
    if (z64View.getUint32(0, true) !== ZIP64_EOCD_SIG) {
      throw new Error('Invalid ZIP64 archive header');
    }
    entryCount = Number(z64View.getBigUint64(32, true));
    cdSize = Number(z64View.getBigUint64(40, true));
    cdOffset = Number(z64View.getBigUint64(48, true));
  }

  const cdBuf = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdView = new DataView(cdBuf);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntryInfo[] = [];

  let cursor = 0;
  while (cursor + 46 <= cdBuf.byteLength && entries.length < entryCount) {
    if (cdView.getUint32(cursor, true) !== CD_SIGNATURE) break;
    const compressionMethod = cdView.getUint16(cursor + 10, true);
    let compressedSize = cdView.getUint32(cursor + 20, true);
    let uncompressedSize = cdView.getUint32(cursor + 24, true);
    const nameLen = cdView.getUint16(cursor + 28, true);
    const extraLen = cdView.getUint16(cursor + 30, true);
    const commentLen = cdView.getUint16(cursor + 32, true);
    let localHeaderOffset = cdView.getUint32(cursor + 42, true);

    const nameBytes = new Uint8Array(cdBuf, cursor + 46, nameLen);
    const name = decoder.decode(nameBytes);

    // Parse ZIP64 extra field if any 32-bit fields overflowed.
    if (
      extraLen > 0 &&
      (compressedSize === 0xffffffff ||
        uncompressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff)
    ) {
      let exPos = cursor + 46 + nameLen;
      const exEnd = exPos + extraLen;
      while (exPos + 4 <= exEnd) {
        const headerId = cdView.getUint16(exPos, true);
        const dataSize = cdView.getUint16(exPos + 2, true);
        exPos += 4;
        if (headerId === 0x0001) {
          let fieldPos = exPos;
          if (uncompressedSize === 0xffffffff && fieldPos + 8 <= exPos + dataSize) {
            uncompressedSize = Number(cdView.getBigUint64(fieldPos, true));
            fieldPos += 8;
          }
          if (compressedSize === 0xffffffff && fieldPos + 8 <= exPos + dataSize) {
            compressedSize = Number(cdView.getBigUint64(fieldPos, true));
            fieldPos += 8;
          }
          if (localHeaderOffset === 0xffffffff && fieldPos + 8 <= exPos + dataSize) {
            localHeaderOffset = Number(cdView.getBigUint64(fieldPos, true));
          }
          break;
        }
        exPos += dataSize;
      }
    }

    if (!name.endsWith('/')) {
      entries.push({
        name,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }

    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

/**
 * Extracts a single entry from a ZIP Blob on demand (supports Store=0 and Deflate=8).
 */
export async function extractZipEntryBytes(
  file: Blob,
  entry: ZipEntryInfo,
): Promise<Uint8Array> {
  const headerBuf = await file
    .slice(entry.localHeaderOffset, entry.localHeaderOffset + 30)
    .arrayBuffer();
  const headerView = new DataView(headerBuf);
  if (headerView.getUint32(0, true) !== LOCAL_HEADER_SIGNATURE) {
    throw new Error(`Invalid local ZIP header for ${entry.name}`);
  }
  const nameLen = headerView.getUint16(26, true);
  const extraLen = headerView.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const compressedSlice = file.slice(dataStart, dataStart + entry.compressedSize);

  if (entry.compressionMethod === 0) {
    return new Uint8Array(await compressedSlice.arrayBuffer());
  }
  if (entry.compressionMethod === 8) {
    const stream = compressedSlice
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }
  throw new Error(
    `Unsupported ZIP compression method ${entry.compressionMethod} for ${entry.name}`,
  );
}
